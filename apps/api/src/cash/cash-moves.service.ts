import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
} from '@nestjs/common';
import type { CashMoveReceiveWrite, CashMoveRequest, WorklistRow } from '@saha-textile/contracts';
import {
	cashMovePosting,
	istDay,
	moveApprovalProblem,
	moveArrivalPosting,
	overCashLimit,
	type CashMoveRepository,
	type CashRepository,
	type LocationRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { CASH_MOVE_REPOSITORY, CASH_REPOSITORY, LOCATION_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { CashService } from './cash.service';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const conflict = (code: string) => new ConflictException(accountsRefusal(code));

/**
 * Brief 26 B4, B5: deposits and cash moves made by one person and approved by a second (never the same person, never
 * junior to the first), a move confirmed by the location it reaches, and "Deposit to bank" when a location holds more
 * cash than its limit. Their worklist rows come from here.
 */
@Injectable()
export class CashMovesService {
	constructor(
		@Inject(CASH_MOVE_REPOSITORY) private readonly store: CashMoveRepository,
		@Inject(CASH_REPOSITORY) private readonly boxes: Pick<CashRepository, 'box' | 'boxes'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(CashService) private readonly cash: CashService,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'post'>,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
	) {}

	private async request(id: string): Promise<CashMoveRequest> {
		const found = await this.store.get(id);
		if (!found) throw new NotFoundException(accountsRefusal('cash_move_not_found'));
		return found;
	}

	/** A save on a request someone answered meanwhile (two people, a double press) is refused in words. */
	private saved(saving: Promise<CashMoveRequest>): Promise<CashMoveRequest> {
		return saving.catch((error: unknown) => {
			throw (error as Error).message === 'cash_move_changed' ? conflict('cash_move_changed') : error;
		});
	}

	/** Read again where it is approved: answered a moment ago (a double press), it says so before the box is judged. */
	private async stillWaiting(request: CashMoveRequest, context: TransactionContext): Promise<void> {
		const now = await this.store.get(request.id, context);
		if (now?.version !== request.version) throw conflict('cash_move_changed');
	}

	/** ✓ or ✕ on the worklist: a deposit posts at once; a move waits for the other end to confirm what arrived. */
	async decide(
		id: string,
		approve: boolean,
		reason: string,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<CashMoveRequest> {
		const request = await this.request(id);
		const access = await this.cash.access(principal);
		const box = await this.cash.boxIn(request.boxId, access);
		const problem = moveApprovalProblem(request, {
			userId: access.userId,
			rank: access.rank,
			manager: access.manager,
		});
		if (problem) throw new ForbiddenException(accountsRefusal(problem));
		const decided = { ...request, decidedBy: access.userId, decidedAt: now.toISOString() };
		if (!approve) {
			if (!reason.trim()) throw refuse('cash_move_reason_needed');
			return this.tx.withTransaction(async (context) => {
				const rejected = await this.saved(
					this.store.save(
						{ ...decided, status: 'rejected', reason: reason.trim() },
						request.version,
						context,
					),
				);
				await this.logAnswer(access.userId, id, 'rejected', context);
				return rejected;
			});
		}
		if (request.kind === 'box_move') {
			// A-67: the box must still hold it, beside the other moves approved from it and on their way. The box's turn
			// and the approval are one transaction, so two approvals at once cannot both take the same cash.
			return this.tx.withTransaction(async (context) => {
				await this.stillWaiting(request, context);
				await this.cash.takeFromBox(box, request.amountPaise, access, context, {
					waiting: false,
					except: request.id,
				});
				const moved = await this.saved(
					this.store.save({ ...decided, status: 'approved' }, request.version, context),
				);
				await this.logAnswer(access.userId, id, 'approved', context);
				return moved;
			});
		}
		// A deposit goes only to a bank still linked to the box's location.
		if (!(await this.cash.banksHere(box)).some((b) => b.id === request.toId))
			throw refuse('cash_bank_not_linked_here');
		return this.tx.withTransaction(async (context) => {
			await this.stillWaiting(request, context);
			await this.cash.takeFromBox(box, request.amountPaise, access, context, {
				waiting: false,
				except: request.id,
			});
			const voucher = await this.cash.post(
				{
					date: istDay(now),
					lines: cashMovePosting('bank_deposit', request.amountPaise, box.ledgerId, request.toId),
				},
				box,
				{
					narration: ['Bank deposit', request.slip && `slip ${request.slip}`, request.note]
						.filter(Boolean)
						.join(' · '),
					source: { type: 'bankDeposit', id: request.id, number: request.slip || null },
					key: `cashMove:${request.id}`,
					kind: 'contra',
					by: access.userId,
					context,
				},
			);
			const deposited = await this.saved(
				this.store.save({ ...decided, status: 'approved', voucherId: voucher.id }, request.version, context),
			);
			await this.logAnswer(access.userId, id, 'approved', context);
			return deposited;
		});
	}

	/** The edit log's line of an answer, saved in its transaction: both are kept, or neither is. */
	private logAnswer(
		by: string | null,
		id: string,
		answer: 'approved' | 'rejected',
		context: TransactionContext,
	): Promise<void> {
		return this.log.append(
			by,
			answer === 'approved' ? 'cash.move.approve' : 'cash.move.reject',
			'cashMove',
			id,
			[{ field: 'status', before: 'waiting', after: answer }],
			{},
			context,
		);
	}

	/** B5: the receiving location counts what arrived; the move posts then, a shortfall to cash short and over. */
	async receive(
		id: string,
		write: CashMoveReceiveWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<CashMoveRequest> {
		const request = await this.request(id);
		if (request.kind !== 'box_move' || request.status !== 'approved') throw conflict('cash_move_not_on_its_way');
		if (request.version !== write.version) throw conflict('cash_move_changed');
		const access = await this.cash.access(principal);
		const to = await this.cash.boxIn(request.toId, access);
		const from = await this.boxes.box(request.boxId);
		if (!from) throw new NotFoundException(accountsRefusal('cash_box_not_found'));
		const lines = moveArrivalPosting(
			request.amountPaise,
			write.receivedPaise,
			{ id: from.ledgerId },
			{ id: to.ledgerId },
		);
		if (typeof lines === 'string') throw refuse(lines);
		return this.tx.withTransaction(async (context) => {
			const voucher = await this.ledger.post(
				{
					kind: 'contra',
					date: istDay(now),
					narration: [`Cash moved from ${request.boxName} to ${request.toName}`, request.note]
						.filter(Boolean)
						.join(' · '),
					lines: lines.map((line) => ({
						...line,
						locationId:
							'id' in line.ledger && line.ledger.id === to.ledgerId ? to.locationId : from.locationId,
					})),
					source: { type: 'cashMove', id: request.id, number: request.slip || null },
					idempotencyKey: `cashMove:${request.id}`,
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
				},
				context,
				access.userId,
			);
			const received = await this.saved(
				this.store.save(
					{
						...request,
						status: 'received',
						receivedBy: access.userId,
						receivedAt: now.toISOString(),
						receivedPaise: write.receivedPaise,
						voucherId: voucher.id,
					},
					request.version,
					context,
				),
			);
			await this.log.append(
				access.userId,
				'cash.move.receive',
				'cashMove',
				id,
				[{ field: 'received', before: request.amountPaise / 100, after: write.receivedPaise / 100 }],
				{},
				context,
			);
			return received;
		});
	}

	/** V-10: the bank accounts the books show below what they may hold, for the worklist. */
	bankRows(): Promise<WorklistRow[]> {
		return this.cash.bankRows();
	}

	/** The worklist rows: cash above a limit, deposits and moves this person may approve, cash arriving at theirs. */
	async rows(principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<WorklistRow[]> {
		const access = await this.cash.access(principal);
		const inScope = (locationId: string | null) =>
			!!locationId && (access.all || access.locationIds.includes(locationId));
		const rank = access.rank;
		const today = istDay(now);
		const out: WorklistRow[] = [];
		if (access.manager) {
			const [places, boxes] = await Promise.all([this.locations.list(), this.boxes.boxes()]);
			for (const place of places.filter((p) => p.active)) {
				const limit = place.cashLimitINR;
				if (typeof limit !== 'number') continue;
				const sees = access.all || (place.cashLimitTell !== 'business' && inScope(place.id));
				const here = boxes.filter((b) => b.active && b.locationId === place.id);
				const [first] = here;
				if (!sees || !first) continue;
				let held = 0;
				for (const box of here) held += await this.cash.bookOf(box);
				if (overCashLimit(held, limit))
					out.push({
						id: `cash_over_limit:${place.id}`,
						kind: 'cash_over_limit',
						needs: 'fix',
						area: 'purchases',
						params: { name: place.name, held: held / 100, limit },
						askedBy: null,
						since: today,
						open: { path: ['/cash/today'], query: { box: first.id } },
						answerable: false,
					});
			}
		}
		const open = await this.store.list({ statuses: ['waiting', 'approved'] });
		for (const r of open) {
			const mayApprove =
				r.status === 'waiting' &&
				inScope(r.locationId) &&
				!moveApprovalProblem(r, { userId: access.userId, rank, manager: access.manager });
			if (mayApprove) {
				const box = await this.boxes.box(r.boxId);
				// A-67: the person approving (a manager) sees what the box should hold beside what is asked from it.
				const holds = box ? (await this.cash.expectedNow(box)).expected / 100 : 0;
				out.push({
					id: `${r.kind === 'box_move' ? 'cash_move' : 'cash_deposit'}:${r.id}`,
					kind: r.kind === 'box_move' ? 'cash_move' : 'cash_deposit',
					needs: 'approve',
					area: 'purchases',
					params: { from: r.boxName, to: r.toName, amount: r.amountPaise / 100, slip: r.slip, holds },
					askedBy: r.madeByName,
					since: r.madeAt,
					open: { path: ['/cash/today'], query: { box: r.boxId } },
					answerable: true,
				});
			}
			if (r.kind === 'box_move' && r.status === 'approved' && inScope(r.toLocationId))
				out.push({
					id: `cash_receive:${r.id}`,
					kind: 'cash_receive',
					needs: 'check',
					area: 'purchases',
					params: { from: r.boxName, to: r.toName, amount: r.amountPaise / 100 },
					askedBy: r.madeByName,
					since: r.madeAt,
					open: { path: ['/cash/today'], query: { box: r.toId } },
					answerable: false,
				});
		}
		return out;
	}

	/** "Asked by me": the deposits and moves this person made that still wait on someone else. */
	async mine(principal: AuthenticatedPrincipal | undefined): Promise<WorklistRow[]> {
		const userId = principal?.userId;
		if (!userId) return [];
		return (await this.store.list({ statuses: ['waiting', 'approved'] }))
			.filter((r) => r.madeBy === userId && (r.status === 'waiting' || r.kind === 'box_move'))
			.map((r) => ({
				id: `${r.kind === 'box_move' ? 'cash_move' : 'cash_deposit'}:${r.id}`,
				kind: r.kind === 'box_move' ? 'cash_move' : 'cash_deposit',
				needs: 'waiting',
				area: 'purchases',
				params: { from: r.boxName, to: r.toName, amount: r.amountPaise / 100, slip: r.slip },
				askedBy: r.madeByName,
				since: r.madeAt,
				open: { path: ['/cash/today'], query: { box: r.boxId } },
				answerable: false,
			}));
	}
}
