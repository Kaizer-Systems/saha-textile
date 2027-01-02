import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
} from '@nestjs/common';
import type {
	CarrierClaimEntry,
	StockTransfer,
	TransferClaimPaidWrite,
	TransferClaimReasonWrite,
} from '@saha-textile/contracts';
import {
	carrierClaimOf,
	carrierClaimProblem,
	claimWriteOffPosting,
	istDay,
	ledgerClass,
	roundMoney,
	type AuditLogRepository,
	type TransactionContext,
	type TransactionManagerPort,
	type TransferRepository,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { addingOnce } from '../common/once/adding-once';
import { CashPayments } from '../cash/cash-payments';
import { CashReceiptLimit } from '../cash/cash-receipt-limit';
import { datePersonOf } from '../date-rules/date-person';
import { DateRulesService } from '../date-rules/date-rules.service';
import { carrierClaimFacts } from '../date-rules/records-transfers';
import { AUDIT_LOG_REPOSITORY, TRANSACTION_MANAGER, TRANSFER_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { mayPostWhenClosed } from '../ledger/may-post';
import { LocationsService } from '../locations/locations.service';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const conflict = (code: string) => new ConflictException(accountsRefusal(code));

/** The books' key of one step on a claim; its undo is keyed `<key>:undo`. */
const claimEntryKey = (transferId: string, entryId: string) => `stockTransfer:${transferId}:${entryId}`;

/**
 * The claim on the carrier for pieces a received transfer lost on the way (accounts brief N6): what the carrier paid,
 * in part or in full, each a receipt of its own into a bank or cash ledger; the rest written off to Transit loss; and
 * undoing each step. The claim stands at the receiving location, so only someone who works there acts on it. Together
 * the steps never come to more than the claim.
 *
 * One step at a time on a transfer: each reads it inside its transaction, refuses a version already gone, and names
 * its entry by that version, so a second press (or a second copy of the server) posts nothing.
 */
@Injectable()
export class TransferClaimsService {
	constructor(
		@Inject(TRANSFER_REPOSITORY) private readonly repo: Pick<TransferRepository, 'get' | 'save'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'chart' | 'post' | 'undoHold' | 'undoByKeys'>,
		@Inject(LocationsService) private readonly reach: Pick<LocationsService, 'scope'>,
		@Inject(CashReceiptLimit) private readonly cash: Pick<CashReceiptLimit, 'refuseOver'>,
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'check'>,
		@Inject(CashPayments) private readonly boxes: Pick<CashPayments, 'leaves'>,
	) {}

	/** The transfer as it stands, for a step on its claim by this person. */
	private async claimed(
		id: string,
		version: number,
		principal: AuthenticatedPrincipal | undefined,
		context: TransactionContext,
	): Promise<StockTransfer> {
		const transfer = await this.repo.get(id, context);
		if (!transfer) throw new NotFoundException(accountsRefusal('transfer_not_found'));
		const scope = await this.reach.scope(principal);
		if (!scope.all && !scope.ids.includes(transfer.toLocationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		if (transfer.version !== version) throw conflict('transfer_changed');
		return transfer;
	}

	/**
	 * Which of these ledgers are cash; the ledger the money lands in must be cash or a bank, and a cash box only one of a
	 * location the person works at (R4-18).
	 */
	private async landing(
		ledgerId: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{ cash: (id: string | null) => boolean }> {
		const chart = await this.ledger.chart();
		const classOf = (id: string | null) => {
			const ledger = chart.ledgers.find((row) => row.id === id);
			return ledger ? ledgerClass(ledger, chart.groups) : 'other';
		};
		if (classOf(ledgerId) === 'other') throw refuse('transfer_claim_needs_cash_or_bank');
		if (classOf(ledgerId) === 'cash') await this.boxes.leaves(ledgerId, principal);
		return { cash: (id) => classOf(id) === 'cash' };
	}

	/**
	 * "Carrier paid": part or all of what is still open, on the day the money came in. Money that came in a shut month
	 * goes into the books on the first open day, once the person accepts it, as other money does.
	 */
	async paid(
		id: string,
		write: TransferClaimPaidWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StockTransfer> {
		const amountINR = roundMoney(write.amountINR);
		if (amountINR <= 0) throw refuse('transfer_claim_amount');
		const { cash } = await this.landing(write.ledgerId, principal);
		const pay = async (context: TransactionContext): Promise<StockTransfer> => {
			const transfer = await this.claimed(id, write.version, principal, context);
			const problem = carrierClaimProblem(carrierClaimOf(transfer), amountINR);
			if (problem) throw refuse(problem);
			const stamp = await this.dates.check('transfer.claimReceivedOn', write.receivedOn, {
				person: datePersonOf(principal),
				record: carrierClaimFacts(transfer),
				now,
				path: 'receivedOn',
			});
			// The limit on cash from one person, over all this carrier has paid in cash for this one claim (A-65).
			if (cash(write.ledgerId))
				await this.cash.refuseOver(
					{
						day: write.receivedOn,
						buyer: { customerId: null, businessId: null, gstin: null, mobile: null },
						cashINR: transfer.claimEntries
							.filter((entry) => !entry.undone && cash(entry.ledgerId))
							.reduce((sum, entry) => roundMoney(sum + entry.amountINR), amountINR),
					},
					context,
				);
			const entryId = `claim_${transfer.version}`;
			const amountPaise = Math.round(amountINR * 100);
			const voucher = await this.ledger.post(
				{
					kind: 'receipt',
					date: write.receivedOn,
					narration: `Stock transfer ${transfer.number} · the carrier paid for pieces lost on the way · ${write.reference}`,
					lines: [
						{
							ledger: { id: write.ledgerId },
							locationId: transfer.toLocationId,
							debitPaise: amountPaise,
						},
						{
							ledger: { role: 'carrier_claims_receivable' },
							locationId: transfer.toLocationId,
							creditPaise: amountPaise,
						},
					],
					source: { type: 'stockTransfer', id: transfer.id, number: transfer.number },
					idempotencyKey: claimEntryKey(transfer.id, entryId),
					mayPostWhenClosed: mayPostWhenClosed(principal),
					stamp,
					...(write.bookOn ? { late: { bookOn: write.bookOn } } : {}),
				},
				context,
				principal?.userId ?? null,
			);
			return this.add(
				transfer,
				{
					id: entryId,
					kind: 'paid',
					amountINR,
					on: write.receivedOn,
					ledgerId: write.ledgerId,
					note: write.reference,
					voucherId: voucher.id,
					voucherNumber: voucher.number,
					at: now.toISOString(),
					by: principal?.userId ?? null,
					undone: null,
				},
				context,
			);
		};
		return addingOnce(this.tx, 'transferClaimPayment', pay, (transfer) => ({ id: transfer.id }));
	}

	/** "Write off the rest": what is still open leaves the claim for Transit loss, today. */
	async writeOff(
		id: string,
		write: TransferClaimReasonWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StockTransfer> {
		return this.tx.withTransaction(async (context) => {
			const transfer = await this.claimed(id, write.version, principal, context);
			const claim = carrierClaimOf(transfer);
			const amountINR = claim?.openINR ?? 0;
			const problem = carrierClaimProblem(claim, amountINR);
			if (problem) throw refuse(problem);
			const entryId = `claim_${transfer.version}`;
			const on = istDay(now);
			const voucher = await this.ledger.post(
				{
					date: on,
					narration: `Stock transfer ${transfer.number} · claim on the carrier written off · ${write.reason}`,
					lines: claimWriteOffPosting(amountINR).map((row) => ({
						ledger: { role: row.role },
						locationId: transfer.toLocationId,
						debitPaise: row.debitPaise ?? 0,
						creditPaise: row.creditPaise ?? 0,
					})),
					source: { type: 'stockTransfer', id: transfer.id, number: transfer.number },
					idempotencyKey: claimEntryKey(transfer.id, entryId),
					mayPostWhenClosed: mayPostWhenClosed(principal),
				},
				context,
				principal?.userId ?? null,
			);
			return this.add(
				transfer,
				{
					id: entryId,
					kind: 'written_off',
					amountINR,
					on,
					ledgerId: null,
					note: write.reason,
					voucherId: voucher.id,
					voucherNumber: voucher.number,
					at: now.toISOString(),
					by: principal?.userId ?? null,
					undone: null,
				},
				context,
			);
		});
	}

	/** Undoes one step, dated today: its entry is turned round and what it settled is open again. */
	async undo(
		id: string,
		entryId: string,
		write: TransferClaimReasonWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StockTransfer> {
		const on = istDay(now);
		const key = claimEntryKey(id, entryId);
		return this.tx.withTransaction(async (context) => {
			const transfer = await this.claimed(id, write.version, principal, context);
			const entry = transfer.claimEntries.find((row) => row.id === entryId);
			if (!entry) throw refuse('transfer_claim_entry_unknown');
			if (entry.undone) throw conflict('transfer_claim_entry_undone');
			const held = await this.ledger.undoHold([key], on);
			if (held) throw refuse(held);
			const reversal = await this.ledger.undoByKeys(
				[key],
				{ on, reason: write.reason },
				context,
				principal?.userId ?? null,
				mayPostWhenClosed(principal),
			);
			const undone: NonNullable<CarrierClaimEntry['undone']> = {
				on,
				reason: write.reason,
				voucherId: reversal?.id ?? null,
				voucherNumber: reversal?.number ?? null,
				at: now.toISOString(),
				by: principal?.userId ?? null,
			};
			return this.save(
				{
					...transfer,
					claimEntries: transfer.claimEntries.map((row) => (row.id === entryId ? { ...row, undone } : row)),
					voucherIds: reversal ? [...transfer.voucherIds, reversal.id] : transfer.voucherIds,
				},
				`transfer.claim_${entry.kind}_undone`,
				{ ...entry, undone },
				context,
			);
		});
	}

	private add(
		transfer: StockTransfer,
		entry: CarrierClaimEntry,
		context: TransactionContext,
	): Promise<StockTransfer> {
		return this.save(
			{
				...transfer,
				claimEntries: [...transfer.claimEntries, entry],
				voucherIds: [...transfer.voucherIds, entry.voucherId],
			},
			`transfer.claim_${entry.kind}`,
			entry,
			context,
		);
	}

	private async save(
		transfer: StockTransfer,
		action: string,
		entry: CarrierClaimEntry,
		context: TransactionContext,
	): Promise<StockTransfer> {
		const at = entry.undone?.at ?? entry.at;
		const by = entry.undone ? entry.undone.by : entry.by;
		const saved = await this.repo.save({ ...transfer, updatedAt: at }, transfer.version, context);
		await this.audit.append(
			{
				id: `aud_${randomUUID()}`,
				actorUserId: by,
				targetUserId: null,
				audience: 'admin',
				action,
				entityType: 'stockTransfer',
				entityId: transfer.id,
				severity: 'info',
				retentionTier: 'books',
				diffs: [],
				metadata: {
					number: transfer.number,
					amountINR: entry.amountINR,
					voucher: entry.undone ? entry.undone.voucherNumber : entry.voucherNumber,
					reason: entry.undone ? entry.undone.reason : entry.note,
				},
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: at,
			},
			context,
		);
		return saved;
	}
}
