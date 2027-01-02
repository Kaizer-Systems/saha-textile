import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
	type OnModuleInit,
} from '@nestjs/common';
import {
	CashBox,
	CashMoveRequest,
	CashSheetLine,
	DEFAULT_CASH_RULES,
	DEFAULT_DENOMINATIONS,
	type CarriedDifference,
	type CashMoveWrite,
	type CashChoices,
	type CashSettings,
	type CashSettlement,
	type CashSettlementHow,
	type CashSettingsView,
	type CashSettingsWrite,
	type CashSettleWrite,
	type CashSheet,
	type CashSheetList,
	type CashSheetListQuery,
	type ChartOfAccounts,
	type CashSheetView,
	type DateStamp,
	type CashCountWrite,
	type CloseCountResult,
	type Employee,
	type JournalVoucher,
	type OpenSheetWrite,
	type TodaysSheet,
	type VoucherSourceType,
	type WorklistRow,
} from '@saha-textile/contracts';
import {
	banksAt,
	belowSince,
	cashLeft,
	cashMovePosting,
	cashRank,
	cashTakenOut,
	closeOutcome,
	countOf,
	countingOrder,
	expectedInBox,
	expectedWithLate,
	firstCashShort,
	freeInBox,
	hasLeft,
	istDay,
	lineKindOf,
	settledAs,
	settlementAnswers,
	settlementPosting,
	settlementProblem,
	settlementsOf,
	sheetRows,
	suspenseEnded,
	suspenseRelease,
	suspenseUntil,
	type AdminUserRepository,
	type BankRepository,
	type CashMoveRepository,
	type CashPostingLine,
	type GeneralLedgerRepository,
	type CashRepository,
	type LocationRepository,
	type TransactionContext,
	type TransactionManagerPort,
	EVERY_PLACE,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { refuseOlderCopy } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { depositFacts } from '../date-rules/records-books';
import {
	ADMIN_USER_REPOSITORY,
	BANK_REPOSITORY,
	CASH_MOVE_REPOSITORY,
	CASH_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	LOCATION_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { errorText } from '../infra/cluster/cluster-config';
import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { ledgerOfItsOwn } from '../ledger/ledgers-named';
import { mayPostWhenClosed } from '../ledger/may-post';
import { LocationsService } from '../locations/locations.service';
import { everyPage } from '../common/every-page';
import { boxLedgerName, boxLedgersBehind, placeNameTurn } from './box-ledgers';
import { cashGroup, groupPlays, ledgersUnder, personName } from './cash-books';
import { CashReceiptLimit } from './cash-receipt-limit';
import { AS_KEPT, cashOn, LateCashEntries, lateKey, type CashInBox } from './late-cash-entries';
import { StaffOwed } from './staff-owed';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const conflict = (code: string) => new ConflictException(accountsRefusal(code));

/**
 * Money that can come in as cash from someone who is no buyer of ours, one receipt on one record: a fixed asset sold, a
 * courier paying for a parcel it lost, someone who left paying back salary. Each is judged by itself against the limit
 * on cash from one person (A-65). Every receipt from a buyer passes `CashReceiptLimit` in its own service, which knows
 * who paid and adds up their other cash.
 */
const RECEIVED_ALONE: ReadonlySet<string> = new Set<VoucherSourceType>([
	'fixedAsset',
	'courierClaim',
	'payrollOverpaymentSettle',
]);

/** How often an excess nobody could explain is checked for leaving suspense. */
export const CASH_SWEEP_MS = 60 * 60_000;

/** Who is asking, as cash sees it: where they may work, and whether they may see amounts and settle. */
export interface CashAccess {
	userId: string | null;
	all: boolean;
	locationIds: readonly string[];
	manager: boolean;
	superAdmin: boolean;
	/** Brief 26 B5: 0 staff, 1 manager, 2 accountant, 3 super admin, for approving deposits and moves. */
	rank: number;
	/** The person may post into a month closed for staff: a sheet closed at its count, after its month was. */
	mayPostWhenClosed: boolean;
}

/**
 * The turn of a cash ledger (`CashRepository.takeTurns`). On a box it is taken by every voucher with a line on it, by a
 * sheet being opened, counted or closed, and by a move of the box to another location; on another cash ledger by every
 * payment out of it.
 */
const ledgerTurn = (ledgerId: string) => `ledger:${ledgerId}`;

/**
 * Cash (accounts brief O1–O11, O14; owner-approved 2026-11-23): Settings › Cash boxes, each box's sheet opened by
 * counting the float, its lines written by the books themselves, the close counted blind, a difference settled by a
 * manager in one of ten ways, and an excess in suspense let go to other income once its days are up.
 */
@Injectable()
export class CashService implements OnModuleInit {
	constructor(
		@Inject(CASH_REPOSITORY) private readonly repo: CashRepository,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById' | 'list'>,
		@Inject(LOCATION_REPOSITORY) private readonly locationRepo: Pick<LocationRepository, 'list'>,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<
			GeneralLedgerRepository,
			'balanceBefore' | 'ledgersIn' | 'ledgerInUse' | 'ledgersOf'
		>,
		private readonly ledger: LedgerService,
		private readonly locations: LocationsService,
		private readonly log: EditLogService,
		/** Brief 26 B6, B7: the bank accounts linked to each location (deposits only into one linked here). */
		@Optional() @Inject(BANK_REPOSITORY) private readonly banks: Pick<BankRepository, 'list'> | null = null,
		/** Brief 26 B5: deposits and moves waiting for a second person. */
		@Optional() @Inject(CASH_MOVE_REPOSITORY) private readonly moveStore: CashMoveRepository | null = null,
		/** The hourly suspense release, one copy at a time (droplet brief round 3, A-03). */
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
		/** A-65: the limit on cash from one person. The app always wires it: a missing provider stops the start. */
		@Inject(CashReceiptLimit) private readonly cashReceipts: Pick<CashReceiptLimit, 'refuseOver'> | null = null,
		/**
		 * The payroll's side of a shortage recovered from a staff member. The app always wires it; a service built by
		 * hand without it refuses that settlement instead of leaving the money unrecovered.
		 */
		@Inject(StaffOwed) private readonly staffOwed: Pick<StaffOwed, 'employeeOf' | 'shortage'> | null = null,
		/** The date rules: cash banked for a closed sheet went between the sheet's day and today. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
		/**
		 * Cash of a day whose sheet is closed goes on that sheet. The app always wires it; a service built by hand
		 * without it writes such cash on the sheet open now.
		 */
		@Inject(LateCashEntries) private readonly late: Pick<LateCashEntries, 'take'> | null = null,
	) {}

	/** B7: the bank ledgers a box's location may deposit into; none means deposits and moves are off there. */
	async banksHere(box: CashBox): Promise<{ id: string; name: string }[]> {
		return banksAt((await this.banks?.list()) ?? [], box.locationId).map((a) => ({
			id: a.ledgerId,
			name: a.shortName,
		}));
	}

	/** B7: a bank named on a sheet must be one linked to the box's location. */
	private async bankHere(box: CashBox, ledgerId: string | null): Promise<void> {
		const here = await this.banksHere(box);
		if (!here.length) throw conflict('cash_no_bank_linked');
		if (ledgerId !== null && !here.some((b) => b.id === ledgerId)) throw refuse('cash_bank_not_linked_here');
	}

	/**
	 * Every voucher that touches a box's ledger writes its line on that box's sheet, in the voucher's transaction. And
	 * every hour, an excess held in suspense past its days goes to other income, in one copy at a time under the
	 * `cash-suspense` lease (safe to repeat all the same: one key each).
	 */
	onModuleInit(): void {
		this.ledger.onPosted((voucher, context, undone) => this.voucherPosted(voucher, context, undone));
		this.jobs?.register(
			defineJob({
				name: 'cash-suspense',
				every: CASH_SWEEP_MS,
				leaseMs: 10 * 60_000,
				run: async () => {
					const { released, failed } = await this.releaseSuspense();
					const said = `${released} released to other income`;
					// The round counts as failed, and its line names each sheet that stayed, for whoever looks at the job.
					if (failed.length) throw new Error(`${said}; not released: ${failed.join('; ')}`);
					return said;
				},
			}),
		);
	}

	/* ------------------------------------------------------------------ who and where */

	async access(principal: AuthenticatedPrincipal | undefined): Promise<CashAccess> {
		const [scope, superAdmin] = await Promise.all([
			this.locations.scope(principal),
			this.ledger.isSuperAdmin(principal),
		]);
		return {
			userId: principal?.userId ?? null,
			all: scope.all,
			locationIds: [...scope.ids],
			manager: superAdmin || !!principal?.permissions.includes('cash.manage'),
			superAdmin,
			rank: cashRank({ superAdmin, permissions: principal?.permissions }),
			mayPostWhenClosed: mayPostWhenClosed(principal),
		};
	}

	private inScope(access: CashAccess, locationId: string): boolean {
		return access.all || access.locationIds.includes(locationId);
	}

	async boxIn(id: string, access: CashAccess, context?: TransactionContext): Promise<CashBox> {
		const box = await this.repo.box(id, context);
		if (!box) throw new NotFoundException(accountsRefusal('cash_box_not_found'));
		if (!this.inScope(access, box.locationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		return box;
	}

	async settings(context?: TransactionContext): Promise<CashSettings> {
		return (
			(await this.repo.settings(context)) ?? {
				denominations: [...DEFAULT_DENOMINATIONS],
				rules: DEFAULT_CASH_RULES,
				updatedAt: null,
			}
		);
	}

	private async nameOf(id: string): Promise<string | null> {
		return personName(await this.admins.findById(id).catch(() => null));
	}

	/** People's names for a list of ids, in one go. */
	async names(ids: readonly (string | null)[]): Promise<(id: string | null) => string | null> {
		const unique = [...new Set(ids.filter((id): id is string => !!id))];
		const found = new Map(await Promise.all(unique.map(async (id) => [id, await this.nameOf(id)] as const)));
		return (id) => (id ? (found.get(id) ?? null) : null);
	}

	/** Takes the box's turn in this step: whatever else happens to the box at that moment comes before it or after it. */
	private takeBox(box: CashBox, context: TransactionContext): Promise<void> {
		return this.repo.takeTurns([ledgerTurn(box.ledgerId)], null, context);
	}

	/** The box's ledger balance: what the books say is in it. */
	async bookOf(box: CashBox, context?: TransactionContext): Promise<number> {
		return this.books.balanceBefore(box.ledgerId, '9999-12-31', EVERY_PLACE, context);
	}

	/** The differences of a box nobody has settled yet, each with what late entries left of it. */
	private async carriedFor(box: CashBox, context?: TransactionContext): Promise<CarriedDifference[]> {
		return (await this.repo.unsettled(box.id, context)).map((s) => ({
			sheetId: s.id,
			date: s.date,
			differencePaise: cashLeft(s),
		}));
	}

	/**
	 * What should physically be in the box now: the books, less every difference still carried. Both are read in the
	 * caller's step, one after the other: settling a difference moves both, and read apart it would count twice.
	 */
	async expectedNow(
		box: CashBox,
		context?: TransactionContext,
	): Promise<{ expected: number; carried: CarriedDifference[] }> {
		const book = await this.bookOf(box, context);
		const carried = await this.carriedFor(box, context);
		return { expected: expectedInBox(book, carried), carried };
	}

	/**
	 * A-67: cash may leave a box only while the box should hold it: what is expected in it now, less the deposits and
	 * moves already asked for that still wait (and, for a payment that leaves at once, those approved and on their
	 * way). Called first in the transaction that pays: it takes the box's turn, so two payments at once, from two
	 * people or two API copies, are judged one after the other. A cashier with a blind count is told only that it is
	 * too much; a manager sees the figures.
	 */
	async takeFromBox(
		box: CashBox,
		amountPaise: number,
		access: CashAccess,
		context: TransactionContext,
		moves: { waiting: boolean; except?: string } = { waiting: false },
	): Promise<void> {
		await this.takeBox(box, context);
		const { booked } = await this.repo.ledgerDays(box.ledgerId, '', context);
		const expected = expectedInBox(
			booked.days.reduce((sum, day) => sum + day.paise, booked.beforePaise),
			await this.carriedFor(box, context),
		);
		const open = (await this.moveStore?.list({ statuses: ['waiting', 'approved'], boxIds: [box.id] })) ?? [];
		// An approved deposit has left the books already; an approved move leaves them when the other box confirms it.
		const asked = open.filter(
			(r) =>
				r.boxId === box.id &&
				r.id !== moves.except &&
				(r.status === 'waiting' ? moves.waiting : r.kind === 'box_move'),
		);
		const free = freeInBox(expected, asked);
		if (amountPaise <= free) return;
		if (!access.manager) throw conflict('cash_box_short');
		throw new ConflictException(
			accountsRefusal('cash_box_short_by', { holdsINR: expected / 100, askedINR: (expected - free) / 100 }),
		);
	}

	/** Everyone who works in the admin. */
	private staff() {
		return everyPage(async (page) => {
			const { items, meta } = await this.admins.list(page);
			return { items, total: meta.total };
		});
	}

	/** What the cash screens choose from, limited to where the person works. */
	async choices(principal: AuthenticatedPrincipal | undefined): Promise<CashChoices> {
		const access = await this.access(principal);
		const [boxes, places, chart, people] = await Promise.all([
			this.boxesFor(access),
			this.locationRepo.list(),
			this.ledger.chart(),
			this.staff(),
		]);
		const placeName = new Map(places.map((p) => [p.id, p.name]));
		const pick = (rows: readonly { id: string; name: string }[]) => rows.map(({ id, name }) => ({ id, name }));
		const boxLedgers = new Set((await this.repo.boxes()).map((b) => b.ledgerId));
		return {
			boxes: boxes.map((b) => ({ ...b, locationName: placeName.get(b.locationId) ?? '' })),
			banks: pick([...ledgersUnder(chart, 'bank_accounts'), ...ledgersUnder(chart, 'bank_od')]),
			heads: pick(ledgersUnder(chart, 'petty_expenses')),
			ledgers: pick(chart.ledgers.filter((l) => l.active && !boxLedgers.has(l.id))),
			staff: people.flatMap((u) => {
				const name = personName(u);
				return name ? [{ id: u.id, name }] : [];
			}),
			locations: pick(places.filter((p) => p.active && this.inScope(access, p.id))),
			moveTo: (await this.repo.boxes())
				.filter((b) => b.active)
				.map((b) => ({ id: b.id, name: b.name, locationName: placeName.get(b.locationId) ?? '' })),
			manager: access.manager,
			superAdmin: access.superAdmin,
			userId: access.userId,
		};
	}

	/* ------------------------------------------------------------------ Settings › Cash boxes (O1) */

	async settingsView(): Promise<CashSettingsView> {
		const [settings, boxes] = await Promise.all([this.settings(), this.repo.boxes()]);
		return { settings, boxes };
	}

	/**
	 * O1 Save: boxes (a new one gets its own ledger under Cash in hand), the notes and coins, and the rules. All in one
	 * step, so a Save refused at any row leaves no box behind, and the next press makes each new box once. Every Save
	 * moves the settings' `updatedAt`, which stands for the whole page: one made from an older page is refused, first thing in
	 * the step.
	 */
	async saveSettings(write: CashSettingsWrite, by: string | null, now = new Date()): Promise<CashSettingsView> {
		if (!write.denominations.some((d) => d.on)) throw refuse('cash_no_denomination_on');
		const at = now.toISOString();
		const [chart, places] = await Promise.all([this.ledger.chart(), this.locationRepo.list()]);
		const placeName = new Map(places.map((p) => [p.id, p.name]));
		await addingOnce(
			this.tx,
			'cashBox',
			(context) => this.keepSettings(write, { chart, placeName }, by, at, context),
			(added) => added.map(({ id }) => ({ id })),
		);
		return this.settingsView();
	}

	/** The save's one step; the boxes it added. */
	private async keepSettings(
		write: CashSettingsWrite,
		{ chart, placeName }: { chart: ChartOfAccounts; placeName: ReadonlyMap<string, string> },
		by: string | null,
		at: string,
		context: TransactionContext,
	): Promise<CashBox[]> {
		const { rules, updatedAt } = await this.settings(context);
		refuseOlderCopy(write.expectedUpdatedAt, updatedAt);
		const existing = await this.repo.boxes(context);
		const rows = write.boxes.map((row) => {
			const place = placeName.get(row.locationId);
			if (!place) throw refuse('location_unknown');
			const before = row.id ? existing.find((b) => b.id === row.id) : undefined;
			if (row.id && !before) throw new NotFoundException(accountsRefusal('cash_box_not_found'));
			return { row, before, ledgerName: boxLedgerName(row.name, place) };
		});
		const group = cashGroup(chart);
		const taken = new Set(existing.map((b) => b.ledgerId));
		const saved: CashBox[] = [];
		const added: CashBox[] = [];
		// Of this save and a rename of a box's location at that moment, the second sees what the first saved.
		await this.repo.takeTurns(
			rows.map(({ row }) => placeNameTurn(row.locationId)),
			null,
			context,
		);
		for (const { row, before, ledgerName } of rows) {
			if (!before) {
				if (!group) throw refuse('voucher_problem:role_not_mapped:cash_in_hand');
				const own = { name: ledgerName, group, active: true };
				const { id: ledgerId } = await ledgerOfItsOwn(this.ledger, this.books, own, taken, by, context);
				taken.add(ledgerId);
				const box = CashBox.parse({
					...row,
					id: `box_${randomUUID()}`,
					ledgerId,
					createdAt: at,
					updatedAt: at,
				});
				await this.repo.saveBox(box, context);
				added.push(box);
				saved.push(box);
				continue;
			}
			const box = CashBox.parse({ ...before, ...row, updatedAt: at });
			if (before.locationId !== box.locationId) {
				// Of a move and a sheet being opened at that moment, the second sees what the first saved.
				await this.takeBox(box, context);
				if (await this.repo.openSheet(box.id, context)) throw conflict('cash_box_has_open_sheet');
			}
			await this.repo.saveBox(box, context);
			saved.push(box);
		}
		await this.repo.saveSettings(
			{ denominations: write.denominations, rules: write.rules, updatedAt: at },
			context,
		);
		await this.log.append(
			by,
			'cash.settings.save',
			'cashSettings',
			'cash',
			[{ field: 'rules', before: JSON.stringify(rules), after: JSON.stringify(write.rules) }],
			{},
			context,
		);
		// Copied value: a box's ledger takes its name and whether it is active in the box's own step, with the location's
		// name as it is in this step; a location renamed later renames them in its own (`LocationsService`).
		const named = await this.locationRepo.list(context);
		const ledgers = await this.books.ledgersOf(
			saved.map(({ ledgerId }) => ledgerId),
			context,
		);
		for (const { ledger, name, active } of boxLedgersBehind(saved, named, ledgers))
			await this.ledger.saveLedger(
				ledger.id,
				{ name, groupId: ledger.groupId, active, expectedUpdatedAt: null },
				by,
				context,
			);
		return added;
	}

	/* ------------------------------------------------------------------ today's sheet (O2, O3, O9, O14) */

	/** The boxes a person may count: active, at their locations. */
	private async boxesFor(access: CashAccess): Promise<CashBox[]> {
		return (await this.repo.boxes()).filter((b) => b.active && this.inScope(access, b.locationId));
	}

	async today(
		boxId: string | null,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<TodaysSheet> {
		const access = await this.access(principal);
		const boxes = await this.boxesFor(access);
		const box = boxId ? await this.boxIn(boxId, access) : (boxes.find((b) => b.kind === 'day_sheet') ?? boxes[0]);
		if (!box) throw new NotFoundException(accountsRefusal('cash_box_none_here'));
		const today = istDay(now);
		const [open, unsettled, settings] = await Promise.all([
			this.repo.openSheet(box.id),
			this.carriedFor(box),
			this.settings(),
		]);
		const stillOpen =
			open && box.kind === 'day_sheet' && open.date < today ? { sheetId: open.id, date: open.date } : null;
		return {
			box,
			boxes,
			today,
			sheet: open ? await this.viewOf(open, box, access) : null,
			stillOpen,
			unsettled,
			denominations: countingOrder(settings.denominations),
		};
	}

	/** O2: count the float; refused while an earlier sheet is open (O14), and while a difference waits unless carried (O9). */
	async open(
		write: OpenSheetWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<CashSheetView> {
		const access = await this.access(principal);
		const today = istDay(now);
		const { sheet, box } = await this.tx.withTransaction(async (context) => {
			const box = await this.boxIn(write.boxId, access, context);
			if (!box.active) throw refuse('cash_box_switched_off');
			const count = this.counted(write.count, await this.settings(context), now, access.userId);
			// `locationId` is a copy kept as issued: the box stays where it is while its sheet is open, and moves only
			// with this turn taken (`saveSettings`).
			await this.takeBox(box, context);
			const open = await this.repo.openSheet(box.id, context);
			if (open) throw conflict(open.date < today ? 'cash_sheet_still_open' : 'cash_sheet_exists');
			if (await this.repo.sheetOn(box.id, today, context)) throw conflict('cash_sheet_exists');
			const { expected, carried } = await this.expectedNow(box, context);
			if (carried.length && !write.carryDifference) throw conflict('cash_difference_unsettled');
			const at = now.toISOString();
			const next: CashSheet = {
				id: `sh_${randomUUID()}`,
				boxId: box.id,
				locationId: box.locationId,
				date: today,
				status: 'open',
				openedAt: at,
				openedBy: access.userId,
				opening: count,
				openingExpectedPaise: expected,
				carried,
				counts: [],
				closedAt: null,
				closedBy: null,
				closedLate: false,
				expectedAtClosePaise: null,
				differencePaise: null,
				settlement: null,
				version: 0,
				updatedAt: at,
			};
			await this.repo.insertSheet(next, context);
			await this.repo.adoptLines(box.id, next.id, context);
			await this.log.append(
				access.userId,
				'cash.sheet.open',
				'cashSheet',
				next.id,
				[],
				{ box: box.name, date: next.date, carried: carried.length },
				context,
			);
			return { sheet: next, box };
		});
		return this.viewOf(sheet, box, access);
	}

	private counted(write: CashCountWrite, settings: CashSettings, now: Date, by: string | null) {
		try {
			return countOf(write, settings.denominations, now.toISOString(), by);
		} catch (error) {
			throw refuse((error as Error).message);
		}
	}

	/** A sheet the person may work on: at their location; a cashier closes only a sheet they opened. */
	private async sheetFor(
		id: string,
		access: CashAccess,
		context?: TransactionContext,
	): Promise<{ sheet: CashSheet; box: CashBox }> {
		const sheet = await this.repo.sheet(id, context);
		if (!sheet) throw new NotFoundException(accountsRefusal('cash_sheet_not_found'));
		const box = await this.boxIn(sheet.boxId, access, context);
		return { sheet, box };
	}

	/** O5–O7: a close count. The answer never says how much or which way. */
	async count(
		id: string,
		write: CashCountWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<CloseCountResult> {
		const access = await this.access(principal);
		const settings = await this.settings();
		const count = this.counted(write, settings, now, access.userId);
		// Once for one press: the second count of a sheet is one the person made, never the first sent twice.
		const adding = async (context: TransactionContext) => {
			const { sheet, box } = await this.sheetFor(id, access, context);
			if (sheet.status !== 'open') throw conflict('cash_sheet_not_open');
			if (sheet.openedBy !== access.userId && !access.manager)
				throw new ForbiddenException(accountsRefusal('cash_close_another'));
			await this.takeBox(box, context);
			const { expected } = await this.expectedNow(box, context);
			const counts = [...sheet.counts, count];
			const outcome = closeOutcome({
				countedPaise: count.totalPaise,
				expectedPaise: expected,
				attempt: counts.length,
				autoAcceptUpToPaise: settings.rules.autoAcceptUpToPaise,
			});
			let next: CashSheet = { ...sheet, counts, updatedAt: now.toISOString() };
			if (outcome === 'closed')
				next = await this.close(next, box, count.totalPaise, expected, access, now, context);
			await this.repo.saveSheet(next, sheet.version, context);
			const result: CloseCountResult = { result: outcome, attempt: counts.length };
			await this.log.append(access.userId, 'cash.sheet.count', 'cashSheet', id, [], result, context);
			return result;
		};
		return addingOnce(this.tx, 'cashCount', adding, ({ attempt }) => ({ id: String(attempt) }));
	}

	/** What a close count was answered, for the same count sent again: only a sheet's last count can have closed it. */
	async countAnswer(
		id: string,
		count: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<CloseCountResult> {
		const { sheet } = await this.sheetFor(id, await this.access(principal));
		const attempt = Number(count);
		if (sheet.status === 'closed' && sheet.counts.length === attempt) return { result: 'closed', attempt };
		return { result: attempt === 1 ? 'count_again' : 'still_off', attempt };
	}

	/** Closed as counted: matched, or within the auto-accept limit (that difference written off by the system). */
	private async close(
		sheet: CashSheet,
		box: CashBox,
		counted: number,
		expected: number,
		access: CashAccess,
		now: Date,
		context: TransactionContext,
	): Promise<CashSheet> {
		const difference = counted - expected;
		const closed: CashSheet = {
			...sheet,
			status: 'closed',
			closedAt: now.toISOString(),
			closedBy: access.userId,
			closedLate: sheet.date < istDay(now),
			expectedAtClosePaise: expected,
			differencePaise: difference,
		};
		if (difference === 0) return closed;
		const posting = settlementPosting({
			how: 'auto_accepted',
			differencePaise: difference,
			boxLedgerId: box.ledgerId,
			sheetDate: sheet.date,
			today: istDay(now),
			ledgerId: null,
			bankLedgerId: null,
			depositDate: null,
			staffUserId: null,
			repayBy: null,
			consent: false,
			policeReport: null,
			insured: false,
			recountPaise: null,
			expectedPaise: expected,
		});
		const voucher = await this.post(posting as { date: string; lines: CashPostingLine[] }, box, {
			narration: `Cash ${difference < 0 ? 'short' : 'over'} accepted · ${box.name} · ${sheet.date}`,
			source: { type: 'cashSettlement', id: sheet.id, number: null },
			key: `cashSettlement:${sheet.id}`,
			kind: 'journal',
			by: access.userId,
			context,
			mayPostWhenClosed: access.mayPostWhenClosed,
		});
		return {
			...closed,
			status: 'settled',
			settlement: this.settlement({ how: 'auto_accepted' }, access, now, voucher.id),
		};
	}

	/** O7: the second count (or a later one) still doesn't match; closed with the difference, for a manager. */
	async submitDifference(
		id: string,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<CashSheetView> {
		const access = await this.access(principal);
		const { sheet, box } = await this.tx.withTransaction(async (context) => {
			const found = await this.sheetFor(id, access, context);
			const { sheet } = found;
			if (sheet.status !== 'open') throw conflict('cash_sheet_not_open');
			if (sheet.openedBy !== access.userId && !access.manager)
				throw new ForbiddenException(accountsRefusal('cash_close_another'));
			if (sheet.counts.length < 2) throw conflict('cash_count_twice_first');
			await this.takeBox(found.box, context);
			const { expected } = await this.expectedNow(found.box, context);
			const counted = (sheet.counts.at(-1) as { totalPaise: number }).totalPaise;
			if (counted === expected) throw conflict('cash_count_matches');
			const next: CashSheet = {
				...sheet,
				status: 'difference',
				closedAt: now.toISOString(),
				closedBy: access.userId,
				closedLate: sheet.date < istDay(now),
				expectedAtClosePaise: expected,
				differencePaise: counted - expected,
				updatedAt: now.toISOString(),
			};
			const closed = await this.repo.saveSheet(next, sheet.version, context);
			await this.log.append(
				access.userId,
				'cash.sheet.difference',
				'cashSheet',
				id,
				[],
				{ box: found.box.name, date: sheet.date },
				context,
			);
			return { sheet: closed, box: found.box };
		});
		return this.viewOf(sheet, box, access);
	}

	/* ------------------------------------------------------------------ typed on the sheet (O3) */

	/** A bank deposit, cash from the bank, or a move to another box: a contra, which writes its own lines. */
	async move(
		id: string,
		write: CashMoveWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<CashSheetView> {
		const access = await this.access(principal);
		const { sheet, box } = await this.sheetFor(id, access);
		if (sheet.status !== 'open') throw conflict('cash_sheet_not_open');
		// B7: deposits and moves are off until the location has a bank account linked.
		await this.bankHere(box, write.kind === 'box_move' ? null : write.toId);
		let other = write.toId;
		let target: CashBox | null = null;
		if (write.kind === 'box_move') {
			// B5: to any active box, at this location or another.
			target = await this.repo.box(write.toId);
			if (!target) throw new NotFoundException(accountsRefusal('cash_box_not_found'));
			if (target.id === box.id || !target.active) throw refuse('cash_move_same_box');
			other = target.ledgerId;
		}
		// B5: a deposit or a move waits for a second person; cash from the bank still comes in at once.
		if (write.kind !== 'bank_withdrawal') {
			await this.requestMove(write, box, target, access, principal, now);
			return this.view(id, principal);
		}
		const words = { bank_deposit: 'Bank deposit', bank_withdrawal: 'Cash from the bank', box_move: 'Cash moved' };
		const source = {
			bank_deposit: 'bankDeposit',
			bank_withdrawal: 'bankWithdrawal',
			box_move: 'cashMove',
		} as const;
		await addingOnce(
			this.tx,
			'cashSheetMove',
			(context) =>
				this.post(
					{ date: istDay(now), lines: cashMovePosting(write.kind, write.amountPaise, box.ledgerId, other) },
					box,
					{
						narration: [words[write.kind], write.slip && `slip ${write.slip}`, write.note]
							.filter(Boolean)
							.join(' · '),
						source: { type: source[write.kind], id: `mv_${randomUUID()}`, number: write.slip || null },
						key: `cashMove:${randomUUID()}`,
						kind: 'contra',
						by: access.userId,
						context,
					},
				),
			({ id: voucherId }) => ({ id: voucherId }),
		);
		return this.view(id, principal);
	}

	/** B5: a deposit or move made by this person, waiting for a second; nothing posts yet. */
	private async requestMove(
		write: CashMoveWrite,
		box: CashBox,
		target: CashBox | null,
		access: CashAccess,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<void> {
		if (!this.moveStore) throw conflict('cash_move_needs_approval');
		const placeName = new Map((await this.locationRepo.list()).map((p) => [p.id, p.name]));
		const bankName = (await this.banksHere(box))
			.filter((b) => b.id === write.toId)
			.map((b) => b.name)
			.join('');
		// Signed in to reach here: the controller's guard sees to it.
		const madeBy = String(access.userId);
		const request = CashMoveRequest.parse({
			id: `cmv_${randomUUID()}`,
			kind: write.kind,
			boxId: box.id,
			boxName: box.name,
			locationId: box.locationId,
			toId: write.toId,
			toName: target ? `${target.name} · ${String(placeName.get(target.locationId))}` : bankName,
			toLocationId: target?.locationId ?? null,
			amountPaise: write.amountPaise,
			slip: write.slip,
			note: write.note,
			status: 'waiting',
			madeBy,
			madeByName: (await this.nameOf(madeBy)) ?? madeBy,
			makerRank: access.rank,
			madeAt: now.toISOString(),
		});
		const store = this.moveStore;
		const requested = async (context: TransactionContext) => {
			await this.takeFromBox(box, request.amountPaise, access, context, { waiting: true });
			await store.insert(request, context);
			await this.log.append(
				access.userId,
				'cash.move.request',
				'cashMove',
				request.id,
				[
					{ field: 'amount', before: null, after: request.amountPaise / 100 },
					{ field: 'to', before: null, after: request.toName },
				],
				{},
				context,
			);
		};
		await addingOnce(this.tx, 'cashSheetMove', requested, () => ({ id: request.id }));
	}

	/** B5: the requests from this box not yet done, and the cash approved to come into it. */
	private async movesOf(box: CashBox): Promise<{ waiting: CashMoveRequest[]; arriving: CashMoveRequest[] }> {
		const open = (await this.moveStore?.list({ statuses: ['waiting', 'approved'], boxIds: [box.id] })) ?? [];
		return {
			waiting: open.filter((r) => r.boxId === box.id && (r.status === 'waiting' || r.kind === 'box_move')),
			arriving: open.filter((r) => r.toId === box.id && r.kind === 'box_move' && r.status === 'approved'),
		};
	}

	/** Posts a cash voucher at the box's location (lines of other ledgers too). */
	async post(
		posting: { date: string; lines: readonly CashPostingLine[] },
		box: CashBox,
		meta: {
			narration: string;
			source: { type: VoucherSourceType; id: string; number: string | null };
			key: string;
			kind: 'journal' | 'payment' | 'receipt' | 'contra';
			by: string | null;
			context: TransactionContext;
			/** A-22: the signed-in person may post into a month closed for staff (a sheet settled after its day). */
			mayPostWhenClosed?: boolean;
			/** The day typed and how late, with who it is with, for Accounts › Keyed late. */
			stamp?: DateStamp | null;
			party?: string;
			/** The first open day the person accepted, when the posting's own month is shut. */
			bookOn?: string | null;
		},
	): Promise<JournalVoucher> {
		return this.ledger.post(
			{
				kind: meta.kind,
				date: posting.date,
				narration: meta.narration,
				lines: posting.lines.map((line) => ({ ...line, locationId: box.locationId })),
				source: meta.source,
				idempotencyKey: meta.key,
				mayPostWhenClosed: !!meta.mayPostWhenClosed,
				stamp: meta.stamp ?? null,
				about: { party: meta.party ?? null },
				...(meta.bookOn ? { late: { bookOn: meta.bookOn } } : {}),
			},
			meta.context,
			meta.by,
		);
	}

	/* ------------------------------------------------------------------ the books write the sheet */

	/**
	 * Each box a voucher touches gets one line: on the sheet settled (a settlement), the closed sheet that counted its
	 * day (`LateCashEntries`), the open sheet, or none yet. And a voucher that would leave less than no cash in a box or on another cash ledger on any day is refused, whatever
	 * posted it, as is one that brings in cash from one person at the income-tax limit or above.
	 */
	async voucherPosted(voucher: JournalVoucher, context: TransactionContext, undone?: JournalVoucher): Promise<void> {
		// An edit's reversal of the version it replaces: written with the new version, which comes next.
		if (voucher.replaced && voucher.reversalOfId) return;
		const entries = undone ? [undone, voucher] : [voucher];
		const boxes = new Map((await this.repo.boxes()).map((b) => [b.ledgerId, b]));
		const touched = [...boxes.values()].filter((box) => entries.some((entry) => cashOn(entry, box.ledgerId)));
		// Whichever way the cash goes: the line of an entry made while a sheet is opened or closed is on the sheet that
		// counted it, and on no other.
		await this.repo.takeTurns(
			touched.map(({ ledgerId }) => ledgerTurn(ledgerId)),
			null,
			context,
		);
		// First of all: what a late entry turns back is in the box again before the entry takes it out.
		const late = await this.late?.take(entries, touched, context);
		await this.keepCashAboveZero(voucher, undone, boxes, context);
		await this.refuseCashAtTheLimit(voucher, context);
		for (const entry of entries)
			for (const box of touched) {
				const moved = cashOn(entry, box.ledgerId);
				if (moved)
					await this.writeLine(entry, box, moved, late?.get(lateKey(entry.id, box.id)) ?? null, context);
			}
	}

	/** A voucher's line in one box, on the sheet it belongs on. */
	private async writeLine(
		voucher: JournalVoucher,
		box: CashBox,
		moved: CashInBox,
		lateOn: string | null,
		context: TransactionContext,
	): Promise<void> {
		const settled = voucher.source?.type === 'cashSettlement' ? voucher.source.id : null;
		await this.repo.insertLine(
			CashSheetLine.parse({
				id: `ln_${randomUUID()}`,
				sheetId: settled ?? lateOn ?? (await this.repo.openSheet(box.id, context))?.id ?? null,
				boxId: box.id,
				at: voucher.createdAt,
				date: voucher.date,
				kind: lineKindOf(voucher.source?.type ?? '', voucher.kind),
				what: voucher.narration.slice(0, 200),
				ref: (voucher.source?.number ?? voucher.number).slice(0, 60),
				by: voucher.createdBy,
				...moved,
				voucherId: voucher.id,
				addedOnReview: !!settled,
				...(lateOn && { enteredOn: istDay(new Date(voucher.createdAt)) }),
			}),
			context,
		);
	}

	/**
	 * A-67, V-10 (owner, 24 Dec 2026): cash cannot be less than nothing, in a box or on any other ledger of cash in
	 * hand. This is the one rule every voucher passes, so each way cash can leave is covered: petty cash, claims,
	 * deposits, moves, refunds, salaries, a bill, a voucher typed by hand, and the undoing of cash that came in. A box's
	 * turn is taken already (`voucherPosted`); it takes that of any other cash ledger, then reads the day-end balances in
	 * the voucher's own transaction from the voucher's day on.
	 *
	 * It is judged twice: by the day the books take each entry, and by the day each document has. An entry whose month
	 * was shut is booked on the first open day; judged by that day alone, a payment typed late would hide the day it
	 * really left the cash short.
	 *
	 * The refusal names the cash, the first day it falls short and by how much. A box whose sheet is open is still to be
	 * counted, blind, so for it the amount is left out. An edited voucher is judged with the reversal of the version it
	 * replaces, by what the edit itself changes. Opening balances and imported books are taken as they were kept.
	 */
	private async keepCashAboveZero(
		voucher: JournalVoucher,
		undone: JournalVoucher | undefined,
		boxes: ReadonlyMap<string, CashBox>,
		context: TransactionContext,
	): Promise<void> {
		if (voucher.kind === 'opening' || AS_KEPT.has(voucher.source?.type ?? '')) return;
		const chart = await this.ledger.chart();
		const names = new Map(
			chart.ledgers
				.filter((ledger) => groupPlays(chart.groups, ledger.groupId, 'cash_in_hand'))
				.map((ledger) => [ledger.id, ledger.name]),
		);
		for (const box of boxes.values()) names.set(box.ledgerId, box.name);
		const cash = new Set(names.keys());
		const entries = undone ? [undone, voucher] : [voucher];
		const byDayBooked = new Map(cashTakenOut(entries, cash));
		const byOwnDay = new Map(
			cashTakenOut(
				entries.map((entry) => ({ date: entry.ownDate ?? entry.date, lines: entry.lines })),
				cash,
			),
		);
		const ledgers = [...new Set([...byDayBooked.keys(), ...byOwnDay.keys()])].sort();
		if (!ledgers.length) return;
		const from = entries
			.map((entry) => entry.ownDate ?? entry.date)
			.reduce((first, day) => (day < first ? day : first));
		await this.repo.takeTurns(ledgers.filter((id) => !boxes.has(id)).map(ledgerTurn), null, context);
		for (const ledgerId of ledgers) {
			const { booked, own } = await this.repo.ledgerDays(ledgerId, from, context);
			const short =
				firstCashShort(own, byOwnDay.get(ledgerId) ?? []) ??
				firstCashShort(booked, byDayBooked.get(ledgerId) ?? []);
			if (!short) continue;
			const box = boxes.get(ledgerId);
			const counting = box ? await this.repo.openSheet(box.id, context) : null;
			throw new ConflictException(
				accountsRefusal('cash_box_below_zero', {
					box: names.get(ledgerId) as string,
					day: short.date,
					...(counting ? {} : { shortINR: short.shortPaise / 100 }),
				}),
			);
		}
	}

	/**
	 * V-10: a bank account the books show below what it may hold only warns (a transfer may be on its way, or a receipt
	 * not entered yet): one worklist row for each, with since when and by how much. An overdraft or a cash credit may go
	 * down to its sanctioned limit, and so may a company card; one with no limit kept is not judged.
	 */
	async bankRows(): Promise<WorklistRow[]> {
		const rows: WorklistRow[] = [];
		for (const account of (await this.banks?.list()) ?? []) {
			const mayOwe =
				account.kind === 'overdraft' || account.kind === 'cash_credit' || account.kind === 'credit_card';
			if (!account.active || (mayOwe && account.limitINR === null)) continue;
			const limitINR = mayOwe ? Number(account.limitINR) : 0;
			const { booked } = await this.repo.ledgerDays(account.ledgerId, '');
			const below = belowSince(booked.days, limitINR ? -Math.round(limitINR * 100) : 0);
			if (!below) continue;
			rows.push({
				id: `bank_below_zero:${account.id}`,
				kind: 'bank_below_zero',
				needs: 'check',
				area: 'accounts',
				params: { bank: account.shortName, day: below.since, short: below.shortPaise / 100, limit: limitINR },
				askedBy: null,
				since: below.since,
				open: { path: ['/accounts/banks', account.id], query: {} },
				answerable: false,
			});
		}
		return rows;
	}

	/** A-65: a receipt from someone who is no buyer of ours, judged by itself (`RECEIVED_ALONE`), undoing it whole. */
	private async refuseCashAtTheLimit(voucher: JournalVoucher, context: TransactionContext): Promise<void> {
		if (!RECEIVED_ALONE.has(voucher.source?.type ?? '') || voucher.reversalOfId) return;
		const chart = await this.ledger.chart();
		const isCash = (ledgerId: string) => {
			const ledger = chart.ledgers.find((row) => row.id === ledgerId);
			return !!ledger && groupPlays(chart.groups, ledger.groupId, 'cash_in_hand');
		};
		const cameInPaise = voucher.lines
			.filter((line) => isCash(line.ledgerId))
			.reduce((sum, line) => sum + line.debitPaise - line.creditPaise, 0);
		await this.cashReceipts?.refuseOver(
			{
				day: voucher.date,
				buyer: { customerId: null, businessId: null, gstin: null, mobile: null },
				cashINR: cameInPaise / 100,
			},
			context,
		);
	}

	/* ------------------------------------------------------------------ seeing a sheet (O3, O8, O10) */

	async view(id: string, principal: AuthenticatedPrincipal | undefined): Promise<CashSheetView> {
		const access = await this.access(principal);
		const { sheet, box } = await this.sheetFor(id, access);
		return this.viewOf(sheet, box, access);
	}

	private async viewOf(sheet: CashSheet, box: CashBox, access: CashAccess): Promise<CashSheetView> {
		const amounts = access.manager || sheet.status !== 'open';
		const [lines, settings, places, unsettled, banksHere, moves] = await Promise.all([
			this.repo.linesOf(sheet.id),
			this.settings(),
			this.locationRepo.list(),
			this.carriedFor(box),
			this.banksHere(box),
			this.movesOf(box),
		]);
		// What is carried is what late entries left of it by now, not what it was when this sheet was opened.
		const carried = sheet.carried.flatMap(
			(row) => unsettled.find((one) => one.sheetId === row.sheetId && one.differencePaise) ?? [],
		);
		const explained = sheet.explained ?? [];
		const expectedNow =
			sheet.status === 'open' ? (await this.expectedNow(box)).expected : (sheet.expectedAtClosePaise as number);
		const nameOf = await this.names([
			sheet.openedBy,
			sheet.closedBy,
			sheet.opening.by,
			...lines.map((l) => l.by),
			...explained.map((row) => row.by),
		]);
		return {
			sheet,
			box,
			locationName: places.find((p) => p.id === box.locationId)?.name ?? '',
			openedByName: nameOf(sheet.openedBy),
			closedByName: nameOf(sheet.closedBy),
			rows: sheetRows({
				sheet: { ...sheet, carried },
				lines,
				expectedNowPaise: expectedNow,
				amounts,
				nameOf,
				labels: { opening: 'opening', carried: (date) => date },
			}),
			amounts,
			expectedPaise: access.manager ? expectedNow : null,
			leftPaise: access.manager && sheet.differencePaise !== null ? cashLeft(sheet) : null,
			explained: explained.map(({ by, ...row }) => ({ ...row, byName: nameOf(by) })),
			denominations: countingOrder(settings.denominations),
			banksHere,
			...moves,
		};
	}

	/* ------------------------------------------------------------------ the list (O11) and differences */

	async list(query: CashSheetListQuery, principal: AuthenticatedPrincipal | undefined): Promise<CashSheetList> {
		const access = await this.access(principal);
		const [boxes, places] = await Promise.all([this.repo.boxes(), this.locationRepo.list()]);
		const placeName = new Map(places.map((p) => [p.id, p.name]));
		const locationIds = query.locationId
			? [query.locationId].filter((id) => this.inScope(access, id))
			: access.all
				? null
				: access.locationIds;
		let match = null;
		if (query.search) {
			const words = query.search.toLowerCase();
			const people = (await this.staff())
				.filter((u) => (personName(u) ?? '').toLowerCase().includes(words))
				.map((u) => u.id);
			match = {
				boxIds: boxes
					.filter((b) => `${b.name} ${placeName.get(b.locationId) ?? ''}`.toLowerCase().includes(words))
					.map((b) => b.id),
				people,
			};
		}
		const page = await this.repo.listSheets({
			from: query.from,
			to: query.to,
			chip: query.chip,
			locationIds,
			match,
			page: query.page,
			pageSize: query.pageSize,
		});
		const totals = await this.repo.sheetTotals(page.items.map((s) => s.id));
		const nameOf = await this.names(page.items.map((s) => s.openedBy));
		const boxOf = new Map(boxes.map((b) => [b.id, b]));
		const shown = <T>(value: T) => (access.manager ? value : null);
		return {
			items: page.items.map((s) => ({
				id: s.id,
				date: s.date,
				boxName: boxOf.get(s.boxId)?.name ?? '',
				locationName: placeName.get(s.locationId) ?? '',
				status: s.status,
				openingPaise: shown(s.opening.totalPaise),
				inPaise: shown(totals[s.id]?.inPaise ?? 0),
				outPaise: shown(totals[s.id]?.outPaise ?? 0),
				countedPaise: shown(s.counts.at(-1)?.totalPaise ?? null),
				// While it waits for a manager: what is left to settle.
				differencePaise: shown(s.status === 'difference' ? cashLeft(s) : s.differencePaise),
				openedBy: nameOf(s.openedBy),
			})),
			total: page.total,
			counts: page.counts,
			amounts: access.manager,
		};
	}

	/* ------------------------------------------------------------------ settling a difference (O8) */

	private settlement(
		write: Partial<Omit<CashSettleWrite, 'how'>> & { how: CashSettlementHow },
		access: CashAccess,
		now: Date,
		voucherId: string | null,
		extra: { recount?: CashSheet['opening'] | null; staffName?: string | null; suspenseUntil?: string | null } = {},
	): NonNullable<CashSheet['settlement']> {
		return {
			how: write.how,
			note: write.note ?? '',
			at: now.toISOString(),
			by: access.userId,
			voucherId,
			recount: extra.recount ?? null,
			ledgerId: write.ledgerId ?? null,
			bankLedgerId: write.bankLedgerId ?? null,
			depositSlip: write.depositSlip ?? null,
			depositDate: write.depositDate ?? null,
			staffUserId: write.staffUserId ?? null,
			staffName: extra.staffName ?? null,
			repayBy: write.repayBy ?? null,
			policeReport: write.policeReport ?? null,
			insured: write.insured ?? false,
			noteDetails: write.noteDetails ?? null,
			suspenseUntil: extra.suspenseUntil ?? null,
			releaseVoucherId: null,
		};
	}

	/**
	 * The employee a shortage is recovered from. Through the payroll only from someone who is still paid: nothing is
	 * taken from the pay of someone who has left, who repays in cash.
	 */
	private async whoOwes(write: CashSettleWrite, today: string): Promise<Employee> {
		const employee = (await this.staffOwed?.employeeOf(write.staffUserId as string)) ?? null;
		if (!employee) throw refuse('staff_has_no_employee');
		if (write.repayBy === 'payroll' && hasLeft(employee, today)) throw refuse('staff_has_left');
		return employee;
	}

	async settle(
		id: string,
		write: CashSettleWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<CashSheetView> {
		const access = await this.access(principal);
		const settings = await this.settings();
		const recount = write.recount ? this.counted(write.recount, settings, now, access.userId) : null;
		const staffName = write.staffUserId ? await this.nameOf(write.staffUserId) : null;
		if (write.staffUserId && !staffName) throw refuse('staff_unknown');
		const { sheet, box } = await this.sheetFor(id, access);
		if (box.reviewedBy === 'owner' && !access.superAdmin)
			throw new ForbiddenException(accountsRefusal('cash_owner_settles'));
		if (sheet.status !== 'difference') throw conflict('cash_nothing_to_settle');
		if (write.bankLedgerId) await this.bankHere(box, write.bankLedgerId);
		const stamp = write.depositDate
			? await checkDay(this.dates, 'cashSheet.depositDate', write.depositDate, principal, {
					record: depositFacts(sheet),
					now,
				})
			: null;
		const today = istDay(now);
		// What late entries of the sheet's day explained needs no settling: only the rest does.
		const leftPaise = cashLeft(sheet);
		const input = {
			how: write.how,
			differencePaise: leftPaise,
			boxLedgerId: box.ledgerId,
			sheetDate: sheet.date,
			today,
			ledgerId: write.ledgerId,
			bankLedgerId: write.bankLedgerId,
			depositDate: write.depositDate,
			staffUserId: write.staffUserId,
			repayBy: write.repayBy,
			consent: write.consent,
			policeReport: write.policeReport,
			insured: write.insured,
			recountPaise: recount?.totalPaise ?? null,
			expectedPaise: expectedWithLate(sheet),
		};
		const problem = settlementProblem(input);
		if (problem) throw refuse(problem);
		// Recovered from a staff member: it is kept with their advances, so the login must be an employee's.
		const owedBy = write.how === 'recover_from_staff' ? await this.whoOwes(write, today) : null;
		const settled = await this.tx.withTransaction(async (context) => {
			const posting = settlementPosting(input);
			const voucher = posting
				? await this.post(posting, box, {
						narration: `Cash ${leftPaise < 0 ? 'short' : 'over'} settled · ${box.name} · ${sheet.date}${write.note ? ` · ${write.note}` : ''}`,
						source: { type: 'cashSettlement', id: sheet.id, number: null },
						key: `cashSettlement:${settledAs(sheet)}`,
						stamp,
						kind: 'journal',
						by: access.userId,
						context,
						mayPostWhenClosed: mayPostWhenClosed(principal),
						bookOn: write.bookOn,
					})
				: null;
			if (owedBy && voucher)
				await this.staffOwed
					?.shortage(
						{
							employeeId: owedBy.id,
							sheet,
							box,
							amountPaise: Math.abs(leftPaise),
							repayBy: write.repayBy as 'cash' | 'payroll',
							voucherId: voucher.id,
							on: today,
							by: access.userId,
							now,
						},
						context,
					)
					.catch((error: unknown) => {
						if ((error as Error).message === 'employee_changed') throw conflict('employee_changed');
						throw error;
					});
			const next: CashSheet = {
				...sheet,
				status: 'settled',
				settlement: {
					...this.settlement(write, access, now, voucher?.id ?? null, {
						recount,
						staffName,
						suspenseUntil:
							write.how === 'excess_suspense' ? suspenseUntil(today, settings.rules.suspenseDays) : null,
					}),
					...(leftPaise !== sheet.differencePaise && { answersPaise: leftPaise }),
				},
				// Settled before, and opened again by a late entry: that settlement stands beside this one.
				...(sheet.settlement && { earlierSettlements: settlementsOf(sheet) }),
				updatedAt: now.toISOString(),
			};
			const saved = await this.repo.saveSheet(next, write.version, context).catch((error: unknown) => {
				if ((error as Error).message === 'cash_sheet_changed') throw conflict('cash_sheet_changed');
				throw error;
			});
			await this.log.append(
				access.userId,
				'cash.sheet.settle',
				'cashSheet',
				id,
				[],
				{ how: write.how, differencePaise: leftPaise, box: box.name, date: sheet.date },
				context,
			);
			return saved;
		});
		return this.viewOf(settled, box, access);
	}

	/**
	 * An excess held in suspense becomes other income once its days are up; safe to run again. Each sheet is its own step:
	 * one that can't go (a locked month, a ledger that is missing) is named in the answer and waits for the next round,
	 * and the others go.
	 */
	async releaseSuspense(now = new Date()): Promise<{ released: number; failed: string[] }> {
		const today = istDay(now);
		const answer = { released: 0, failed: [] as string[] };
		for (const { id, boxId, date } of await this.repo.suspenseDue(today)) {
			const box = await this.repo.box(boxId);
			if (!box) continue;
			try {
				if (await this.release(id, box, today, now)) answer.released += 1;
			} catch (error) {
				answer.failed.push(`${box.name}, ${date}: ${errorText(error)}`);
			}
		}
		return answer;
	}

	/**
	 * One sheet's excesses whose days are up go to other income, and the sheet keeps the entry of each. The sheet is read in
	 * the step: false when another run has let them go meanwhile.
	 */
	private async release(id: string, box: CashBox, today: string, now: Date): Promise<boolean> {
		return this.tx.withTransaction(async (context) => {
			const sheet = await this.repo.sheet(id, context);
			if (!sheet || !settlementsOf(sheet).some((settlement) => suspenseEnded(settlement, today))) return false;
			/** The sheet's settlements again, the last one apart, as the sheet keeps them. */
			let kept: Pick<CashSheet, 'settlement' | 'earlierSettlements'> = { settlement: null };
			const keep = (settlement: CashSettlement) =>
				(kept = { settlement, earlierSettlements: settlementsOf(kept) });
			for (const settlement of settlementsOf(sheet)) {
				if (!suspenseEnded(settlement, today)) {
					keep(settlement);
					continue;
				}
				const voucher = await this.post(
					{ date: today, lines: suspenseRelease(settlementAnswers(sheet, settlement)) },
					box,
					{
						narration: `Unexplained cash over · ${box.name} · ${sheet.date} · to other income`,
						source: { type: 'cashSuspenseRelease', id: sheet.id, number: null },
						// A sheet that late entries changed can have been settled twice: each has its own.
						key: `cashSuspenseRelease:${sheet.id}${sheet.explained ? `:${settlement.voucherId}` : ''}`,
						kind: 'journal',
						by: null,
						context,
					},
				);
				keep({ ...settlement, releaseVoucherId: voucher.id });
			}
			await this.repo.saveSheet(
				{
					...sheet,
					settlement: kept.settlement,
					...(sheet.earlierSettlements && { earlierSettlements: kept.earlierSettlements }),
					updatedAt: now.toISOString(),
				},
				sheet.version,
				context,
			);
			return true;
		});
	}
}
