import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	AccountGroup,
	type AccountGroupWrite,
	type AccountStatement,
	type AccountStatementQuery,
	type AuditLog,
	type BankLine,
	type BookPart,
	type CashBox,
	type ChartOfAccounts,
	type ChartTemplateContent,
	type CompanyProfile,
	type DateStamp,
	type DocumentLock,
	GST_FIGURES_NEEDED,
	GST_RETURN_LOCKS,
	HAND_VOUCHER_KINDS,
	filingMonths,
	GstReturnFiling,
	type GstReturnFilingTakeBack,
	type GstReturnFilingWrite,
	type JournalLine,
	JournalVoucher,
	type JournalVoucherWrite,
	Ledger,
	type LedgerWrite,
	type PeriodGrid,
	type PeriodHeld,
	type PeriodLock,
	type PeriodCheck,
	type PeriodLockWrite,
	type VoucherAttachment,
	type VoucherDetail,
	VoucherDraft,
	VoucherDraftWrite,
	type VoucherEdit,
	type VoucherHistory,
	type VoucherKind,
	type VoucherTaxRate,
	type VoucherReverse,
	type VouchersBeforeBooks,
	type VouchersBeforeBooksQuery,
	type VoucherSourceType,
} from '@saha-textile/contracts';
import {
	type AdjustmentRequestRepository,
	type AdminUserRepository,
	type AdminUserRoleAssignmentRepository,
	type AuditLogRepository,
	type BankRepository,
	type BankStatementRepository,
	bankMatchKept,
	beforeBooksStart,
	bookPartOf,
	booksEve,
	booksMonthTurn,
	ledgerRoleTurn,
	chargedByRun,
	type CashRepository,
	checkEditTax,
	COMPANY_KIND_TURN,
	editRefusal,
	hsnRateOn,
	type TransferRepository,
	type FixedAssetRepository,
	type EmployeeRepository,
	type PayrollAdvanceRepository,
	type PayrollRunRepository,
	type CompanyRepository,
	type DocumentLockRepository,
	dayAfter,
	financialYearOfDay,
	type GeneralLedgerRepository,
	type GstReturnDraftRepository,
	type GstReturnRepository,
	istDay,
	ledgerStatement,
	type LocationRepository,
	netOn,
	type MediaAssetRepository,
	type PeriodLockRepository,
	reversalLines,
	type RoleRepository,
	StaleRevisionError,
	type StatementLine,
	type StockCountRepository,
	type StoragePort,
	type TransactionContext,
	type TransactionManagerPort,
	voucherProblems,
	voucherTotals,
	withoutVoucher,
	coveredMonths,
	filingHeldBy,
	markFiledProblem,
	periodStateOf,
	lateDocumentPlan,
	plannedReversalDay,
	lockChangeRefusal,
	gstFiledFor,
	yearStanding,
	type YearCloseRepository,
	ledgerClass,
	monthEnd,
	monthOf,
	monthsBetween,
	monthTakes,
	GST_INPUT_AWAITING_CLAIM,
	INPUT_TAX_HEAD_ROLES,
	voucherSourceRule,
	PROFIT_LEDGERS,
	registrationOfLocation,
	partnerRole,
	postedByDocument,
	registerFollowsReversal,
	resolveRole,
	rolesOf,
	taxRatedService,
	termsOn,
	versionDiffs,
	EVERY_PLACE,
	placeIn,
	type PlaceSet,
	placesIn,
} from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import { filedGstMonths } from './filed-gst';
import { accountsRefusal } from './accounts-refusal';
import { addChartItems } from './chart-additions';
import { EditLogService } from './edit-log';
import { nameInGroup, roleLedgerId } from './ledgers-named';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { CompanyService, type CompanyToSave } from '../company/company.service';
import { hsnRates } from '../gst/gst-law-entries';
import { GstLocations } from '../gst/gst-locations';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { othersBoxLedgers, payingChart } from '../cash/cash-books';
import { adminNames } from '../common/admin-names';
import { yearStartMonthOf } from '../common/company-year';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { savedUnlessMoved } from '../infra/saved-unless-moved';
import { changedFields } from '../infra/settings-log';
import { type LateFacts, stamped } from '../date-rules/date-stamp';
import { periodOverFacts, reversalFacts, reverseOnFacts, taxPaidFacts } from '../date-rules/records-books';
import {
	ADJUSTMENT_REQUEST_REPOSITORY,
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	BANK_REPOSITORY,
	BANK_STATEMENT_REPOSITORY,
	CASH_REPOSITORY,
	TRANSFER_REPOSITORY,
	FIXED_ASSET_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	PAYROLL_ADVANCE_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	COMPANY_REPOSITORY,
	DOCUMENT_LOCK_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	GST_RETURN_DRAFT_REPOSITORY,
	GST_RETURN_REPOSITORY,
	LOCATION_REPOSITORY,
	MEDIA_ASSET_REPOSITORY,
	PERIOD_LOCK_REPOSITORY,
	ROLE_REPOSITORY,
	STOCK_COUNT_REPOSITORY,
	STORAGE_PORT,
	TRANSACTION_MANAGER,
	YEAR_CLOSE_REPOSITORY,
} from '../infra/tokens';
import { LocationsService } from '../locations/locations.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { addingOnce } from '../common/once/adding-once';

/** A line a document posts: its ledger by system key or id; the GST registration comes from the location. */
export interface PostingLine {
	/** A role the company's books map to a ledger (accounts templates T1), or a ledger by id. */
	ledger: { role: string } | { id: string };
	locationId: string;
	debitPaise?: number;
	creditPaise?: number;
	narration?: string;
}

export interface PostingRequest {
	kind?: VoucherKind;
	date: string;
	narration: string;
	lines: readonly PostingLine[];
	/** The posting's source, from the closed list: core's `VOUCHER_SOURCES` gives it its part of the books. */
	source: { type: VoucherSourceType; id: string; number?: string | null };
	idempotencyKey: string;
	/**
	 * A-27: a year-end adjustment dated the year's last day, allowed into a month locked for ordinary entries; the
	 * caller checks the year is open and the person holds the year-close permission.
	 */
	yearEndAdjustment?: boolean;
	/**
	 * A-22: the signed-in person whose step this is may post into a month closed for staff (holds `accounts.lock`).
	 * Passed by the controller's caller from the session, never looked up from `by` (a webhook may name an order's
	 * creator); a background posting leaves it out, which is "no".
	 */
	mayPostWhenClosed?: boolean;
	/**
	 * The late-document rule (core `lateDocumentPlan`) when the document's own month is shut for its part of the
	 * books. `automatic`: a posting no person is waiting on (a gateway notice, a sweep, a lapse, a timed job) moves
	 * by itself to the first open day, the true day kept in its narration. `{ bookOn }`: the person was offered that
	 * day ("Book it on <day>") and accepted it. Left out, the posting is refused with the day to offer in the
	 * refusal's `bookOn`. `never`: the day is the posting's by rule (a year's closing entries on its last day), so it is
	 * never moved or offered another day, and is refused plainly when that day is shut.
	 */
	late?: 'automatic' | 'never' | { bookOn: string };
	/**
	 * The source of another voucher made at the same moment, which has to carry the same day (pieces found so that a
	 * paper leaf could be sold): a month shut for its part of the books is then no month for this one either.
	 */
	alongside?: VoucherSourceType;
	/** The day newly keyed and how late: the voucher's line in the edit log says it, and Accounts › Keyed late reads it there. */
	stamp?: DateStamp | null;
	/** Who the entry is with, and why it was made, for that list. */
	about?: LateAbout;
	/**
	 * The same document's second entry, on a later day: a payment made before its bill is an advance, and is set against the
	 * bill on the bill's own day. It is posted with the first and never before it, is turned round with it, and goes to the
	 * first open day by itself when its month is shut.
	 */
	then?: Pick<PostingRequest, 'date' | 'narration' | 'lines'> | null;
}

/** What only the document knows of an entry keyed late. */
export interface LateAbout {
	party?: string | null;
	reason?: string | null;
}

/** What each line moves for the period locks: cash, a bank, or (a ledger the chart no longer has too) something else. */
const classesOf = (
	lines: readonly JournalLine[],
	ledgers: ReadonlyMap<string, Ledger>,
	groups: readonly AccountGroup[],
): ReturnType<typeof ledgerClass>[] =>
	lines.map((line) => {
		const ledger = ledgers.get(line.ledgerId);
		return ledger ? ledgerClass(ledger, groups) : 'other';
	});

/** Why a document undoes its own entry and, where the person typed the day of the undo, that day's stamp and with whom. */
interface DocumentUndo {
	reason: string;
	stamp?: DateStamp | null;
	party?: string | null;
}

/** What the list of late entries calls an entry: its document, or the voucher itself when typed (or turned round) by hand. */
const lateDocumentOf = (voucher: JournalVoucher): Pick<LateFacts, 'what' | 'documentId' | 'number'> =>
	voucher.source && !voucher.reversalOfId
		? {
				what: voucher.source.type,
				documentId: voucher.source.id,
				number: voucher.source.number ?? voucher.number,
			}
		: { what: voucher.reversalOfId ? 'reversal' : voucher.kind, documentId: null, number: voucher.number };

/** The key of the voucher that claims a late bill's parked input tax, beside the bill's own voucher. */
export const claimKey = (documentKey: string): string => `${documentKey}:claim`;
/** The key of a document's second entry (`PostingRequest.then`), beside its own voucher. */
export const thenKey = (documentKey: string): string => `${documentKey}:then`;
/** The vouchers that stand beside a document's own and are turned round with it. */
const BESIDE_IT = [claimKey, thenKey] as const;

const swapSides = (line: Pick<JournalLine, 'debitPaise' | 'creditPaise'>) => ({
	debitPaise: line.creditPaise,
	creditPaise: line.debitPaise,
});

/** A moved voucher's narration: what it is, and the document's true day (the day stays on the document too). */
const lateNarration = (narration: string, trueDay: string): string =>
	`${narration} · dated ${trueDay}, booked on the first open day`.slice(0, 500);

const claimNarration = (narration: string, trueDay: string, month: string): string =>
	`Input tax claimed in the return for ${month} · ${narration} (dated ${trueDay})`.slice(0, 500);

/** A page that stops reporting in for this long lets its lock go (D10: report-ins every 20 seconds). */
const LOCK_IDLE_MS = 2 * 60_000;

/** What an entry is judged by that its step may have read already: what shuts a month, and the chart. */
interface AlreadyRead {
	/** The locks set by hand and the returns filed. */
	locks: readonly PeriodLock[];
	filings: readonly GstReturnFiling[];
	/** With every ledger the step itself has added. */
	chart: ChartOfAccounts;
}

/** Told of a voucher just posted, in its transaction; for an edit's new version, with the reversal it goes with. */
type PostedListener = (
	voucher: JournalVoucher,
	context: TransactionContext,
	undone: JournalVoucher | undefined,
) => Promise<void>;

/** What a draft says; who made it and when is the record's own. */
const DraftContent = VoucherDraftWrite.omit({ expectedUpdatedAt: true });

/**
 * The general ledger (accounts brief Q, T, D10; owner-approved 2026-11-23). Every voucher is checked by the core
 * rules, numbered from the journal series and written with its lines in one transaction; the same idempotency
 * key returns the first voucher. Each line carries its location and that location's GST registration.
 */
@Injectable()
export class LedgerService {
	private seeding: Promise<void> | null = null;
	/** Others told of every voucher, in its own transaction (cash sheets write their lines, accounts brief O3). */
	private readonly listeners: PostedListener[] = [];

	constructor(
		@Inject(GENERAL_LEDGER_REPOSITORY) private readonly books: GeneralLedgerRepository,
		@Inject(PERIOD_LOCK_REPOSITORY) private readonly periods: PeriodLockRepository,
		@Inject(DOCUMENT_LOCK_REPOSITORY) private readonly documentLocks: DocumentLockRepository,
		@Inject(COMPANY_REPOSITORY) private readonly company: CompanyRepository,
		@Inject(LOCATION_REPOSITORY) private readonly locationRepo: LocationRepository,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		@Inject(ROLE_REPOSITORY) private readonly roles: Pick<RoleRepository, 'findByKey'>,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: Pick<AdminUserRoleAssignmentRepository, 'findActive'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
		@Inject(MEDIA_ASSET_REPOSITORY) private readonly media: Pick<MediaAssetRepository, 'findManyByIds'>,
		@Inject(STORAGE_PORT) private readonly storage: Pick<StoragePort, 'getUrl'>,
		@Inject(STOCK_COUNT_REPOSITORY) private readonly counts: Pick<StockCountRepository, 'list'>,
		@Inject(ADJUSTMENT_REQUEST_REPOSITORY)
		private readonly approvals: Pick<AdjustmentRequestRepository, 'pendingCount'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly gstReturns: GstReturnRepository,
		private readonly numbers: DocumentNumbersService,
		private readonly locations: LocationsService,
		private readonly templates: AccountsTemplatesService,
		/**
		 * Cash sheets a month lock waits for (T2, accounts brief O), and whose each cash box is (R4-18); last so older
		 * callers keep working. Not optional where the app wires it: without it a box's own people could not be told.
		 */
		@Inject(CASH_REPOSITORY)
		private readonly cash: Pick<CashRepository, 'unfinishedIn' | 'boxes' | 'sheetOn' | 'lastSheetOn'> | null = null,
		/** Transfers still on the way a month lock waits for (T2, accounts brief N). */
		@Optional()
		@Inject(TRANSFER_REPOSITORY)
		private readonly transfers: Pick<TransferRepository, 'inTransitFrom'> | null = null,
		/** Assets still to depreciate and the month's payroll, which a month lock waits for (T2, A1, P1). */
		@Optional()
		@Inject(FIXED_ASSET_REPOSITORY)
		private readonly assets: Pick<FixedAssetRepository, 'list'> | null = null,
		@Optional()
		@Inject(PAYROLL_RUN_REPOSITORY)
		private readonly payroll: Pick<PayrollRunRepository, 'list'> | null = null,
		/**
		 * DT-03 (owner-approved, second pass): the books start a posting reads, never empty: the day set, else the one
		 * proposed from the books, set at once for the owner to confirm (CompanyService.booksStartFor).
		 */
		@Optional()
		@Inject(CompanyService)
		private readonly companies: Pick<CompanyService, 'booksStartFor'> | null = null,
		/** E1b: bank lines matched to an entry follow its new version, or are let go (another amount or bank). */
		@Optional()
		@Inject(BANK_STATEMENT_REPOSITORY)
		private readonly bankLines: Pick<BankStatementRepository, 'linesHolding' | 'saveLine' | 'line'> | null = null,
		@Optional()
		@Inject(BANK_REPOSITORY)
		private readonly bankAccounts: Pick<BankRepository, 'get'> | null = null,
		/** D5: a voucher's history, read from the audit log with who did each step. */
		@Optional()
		@Inject(EditLogService)
		private readonly editLog: Pick<EditLogService, 'entries'> | null = null,
		// The one answer to "is this person an Administrator" (the role on an active account); without it, as in a
		// unit test built by hand, nobody is.
		@Optional()
		@Inject(AccessService)
		private readonly access: Pick<AccessService, 'isAdministrator'> | null = null,
		/**
		 * NB-16: the home GST registration, for the one rule that says which registration a location falls under.
		 * Without it (a unit test built by hand) a location falls under its own link only.
		 */
		@Optional()
		@Inject(GstLocations)
		private readonly gstPlaces: Pick<GstLocations, 'home'> | null = null,
		/** C-10: which years are closed or finalised, for the month locks; without it every year reads as open. */
		@Optional()
		@Inject(YEAR_CLOSE_REPOSITORY)
		private readonly yearCloses: Pick<YearCloseRepository, 'list'> | null = null,
		/** Marking GSTR-1, GSTR-3B or CMP-08 filed asks for its approved return; without them none is approved. */
		@Optional()
		@Inject(GST_RETURN_DRAFT_REPOSITORY)
		private readonly gstDrafts: Pick<GstReturnDraftRepository, 'find' | 'listForRegistration'> | null = null,
		/**
		 * The staff advance an entry made, and whose it is: such an entry is not changed by itself. The app always wires
		 * them (a missing one stops the start-up instead of silently letting the entry go).
		 */
		@Inject(PAYROLL_ADVANCE_REPOSITORY)
		private readonly staffAdvances: Pick<PayrollAdvanceRepository, 'onVoucher'> | null = null,
		@Inject(EMPLOYEE_REPOSITORY)
		private readonly employees: Pick<EmployeeRepository, 'get'> | null = null,
		/** The date rules: a voucher typed by hand, and its reversal, is never dated after today. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
		/** The months' turns (`booksMonthTurn`), always wired by the app; a unit test built by hand has nobody beside it. */
		@Inject(CASH_REPOSITORY)
		private readonly turns: Pick<CashRepository, 'takeTurns' | 'turnsTaken'> | null = null,
	) {}

	/**
	 * Takes the turn of each of these months, the oldest first, in the step that writes an entry in them or shuts them.
	 * Whatever else does either then starts again on what this step saved.
	 */
	private async takeMonths(months: readonly string[], context: TransactionContext): Promise<void> {
		await this.turns?.takeTurns(months.map(booksMonthTurn), null, context);
	}

	/** Takes the turn of each of these roles (`ledgerRoleTurn`) in the step that gives it to a ledger. */
	async takeRoles(roles: readonly string[], context: TransactionContext): Promise<void> {
		if (roles.length) await this.turns?.takeTurns(roles.map(ledgerRoleTurn), null, context);
	}

	/**
	 * Saves what rests on the entries of these months, such as a year's close: `work` judges it and gives the save, which
	 * is written only while no entry came into the months since; else `work` judges again. Null when one came in every
	 * time (`savedUnlessMoved`). With the books' first month goes the month of their eve, where the
	 * opening balances and the opening stock stand. `when`: whether entries wait for the whole save or only for its end.
	 */
	async savedUnlessPosted<T>(
		months: readonly string[],
		work: () => Promise<(context: TransactionContext) => Promise<T>>,
		when: 'first' | 'last' = 'first',
	): Promise<{ saved: T } | null> {
		const start = (await this.company.getProfile())?.booksStartOn;
		const resting = start && months.includes(monthOf(start)) ? [monthOf(booksEve(start)), ...months] : months;
		return this.savedUnlessTaken(resting.map(booksMonthTurn), work, when);
	}

	/** `savedUnlessMoved` in these turns; without them (a unit test built by hand) nobody is beside it. */
	private savedUnlessTaken<T>(
		names: readonly string[],
		work: () => Promise<(context: TransactionContext) => Promise<T>>,
		when?: 'first' | 'last',
	): Promise<{ saved: T } | null> {
		const turns = this.turns ?? { takeTurns: async () => undefined, turnsTaken: async () => 0 };
		return savedUnlessMoved(turns, this.tx, names, work, when);
	}

	/** The name others see on a lock: display name, else e-mail, else username. */
	async nameOf(userId: string): Promise<string> {
		const user = await this.admins.findById(userId).catch(() => null);
		return user?.displayName || user?.email || user?.username || userId;
	}

	/** A super admin holds the active Administrator role (never the coarse session role). */
	async isSuperAdmin(principal: AuthenticatedPrincipal | undefined): Promise<boolean> {
		if (!principal) return false;
		// The session guard works it out for every admin request; a caller that holds only an id asks the one resolver.
		if (principal.administrator !== undefined) return principal.administrator;
		return this.access ? this.access.isAdministrator(principal.userId) : false;
	}

	/**
	 * First read: the chart is seeded from the accounts templates the company's kind unlocks (the shared chart and its
	 * own, accounts templates T2), so documents can post. The books count as set up only once a person sets them up
	 * (AT1, T3): a chart read on a fresh database never chooses the kind for the company.
	 */
	private ensureChart(): Promise<void> {
		this.seeding ??= (async () => {
			const { chart } = await this.templates.startingChart();
			const now = new Date().toISOString();
			const groupId = (key: string) => `grp_${key}`;
			// mergeCharts has checked every ledger's group is in the chart; a broken one fails Ledger.parse loudly.
			const natureOf = new Map(chart.groups.map((group) => [group.key, group.nature]));
			await this.books.seedChart({
				groups: chart.groups.map((group, index) =>
					AccountGroup.parse({
						id: groupId(group.key),
						systemKey: group.key,
						name: group.name,
						parentId: group.parentKey ? groupId(group.parentKey) : null,
						nature: group.nature,
						tradingAccount: group.tradingAccount,
						roles: group.roles,
						order: index,
						createdAt: now,
						updatedAt: now,
					}),
				),
				ledgers: chart.ledgers.map((ledger) =>
					Ledger.parse({
						id: `led_${ledger.key}`,
						systemKey: ledger.key,
						name: ledger.name,
						groupId: groupId(ledger.groupKey),
						nature: natureOf.get(ledger.groupKey),
						handPosting: ledger.handPosting,
						roles: ledger.roles,
						createdAt: now,
						updatedAt: now,
					}),
				),
			});
		})().catch((error: unknown) => {
			this.seeding = null;
			throw error;
		});
		return this.seeding;
	}

	/**
	 * AT1 "Save and set up the books": installed from the templates the kind unlocks, once. From then on the kind stays, so
	 * the two take one turn (`COMPANY_KIND_TURN`): another kind saved while the chart was put together has it put together
	 * again for that kind, and one saved later is refused. Set up by somebody else meanwhile, it is not set up twice.
	 */
	async setUpBooks(by: string | null) {
		const done = await this.savedUnlessTaken([COMPANY_KIND_TURN], async () => {
			if (await this.templates.booksSetUp()) throw new ConflictException(accountsRefusal('books_already_set_up'));
			return this.booksOf(await this.company.getProfile(), by);
		});
		if (!done) throw new ConflictException(accountsRefusal('company_profile_changed'));
		return this.templates.library();
	}

	/**
	 * The first save of Settings › Company and the books it sets up, in one step and in the same turn: the company, its
	 * chart, what was installed and the partners' ledgers, or none of them. Books that are set up by then stay as they
	 * are, and the company is saved by itself, by its own rules (its kind stays).
	 */
	async saveWithBooks(company: () => Promise<CompanyToSave>, by: string | null): Promise<CompanyProfile> {
		const done = await this.savedUnlessTaken([COMPANY_KIND_TURN], async () => {
			const { profile, save } = await company();
			const setUp = (await this.templates.booksSetUp()) ? null : await this.booksOf(profile, by);
			return async (context) => {
				const saved = await save();
				await setUp?.(context);
				return saved;
			};
		});
		if (!done) throw new ConflictException(accountsRefusal('company_profile_changed'));
		return done.saved;
	}

	/** The books of a company with this profile, put together for the step that writes them. */
	private async booksOf(
		profile: CompanyProfile | null,
		by: string | null,
	): Promise<(context: TransactionContext) => Promise<void>> {
		const kind = profile?.kind ?? 'proprietorship';
		const { chart } = await this.templates.startingChart(kind);
		return async (context) => {
			const now = new Date();
			// Nothing read the chart yet: all of it is added. One read before the kind was chosen was seeded from another
			// kind's templates: what this kind's lack is added.
			await this.addToChart({ kind: 'chart', ...chart }, now, context);
			await this.templates.installUnlocked(by, now, context, kind);
			if (profile) await this.partnerLedgers(profile, by, context);
		};
	}

	/** A chart template's groups and ledgers the books lack, added with the step that installs it; returns their names. */
	async addToChart(content: ChartTemplateContent, now: Date, context: TransactionContext): Promise<string[]> {
		const roles = content.ledgers.flatMap(({ key, roles }) => rolesOf({ systemKey: key, roles }));
		await this.takeRoles(roles, context);
		return addChartItems(this.books, content, await this.books.chartIn(context), now.toISOString(), context);
	}

	/**
	 * AT3: a firm's or LLP's partners each get their own ledgers from Settings › Company: capital (an LLP's
	 * contribution) and, with fixed capital, a current account for their share of profit, interest and remuneration.
	 * Each plays its own role, so a role that a ledger of the books plays already gets no other. Added with the step that
	 * sets the books up, each with its line in the edit log.
	 */
	private async partnerLedgers(
		profile: CompanyProfile,
		by: string | null,
		context: TransactionContext,
	): Promise<void> {
		if (profile.kind !== 'partnership' && profile.kind !== 'llp') return;
		const chart = await this.books.chartIn(context);
		const groups = new Map(chart.groups.map((group) => [group.systemKey, group]));
		// YC3: the share of profit Year close posts, beside interest and remuneration in the appropriation group.
		const share = PROFIT_LEDGERS.partners_profit_share as { name: string; groupKey: string };
		const capital = profile.kind === 'llp' ? 'contribution' : 'capital';
		const fixed = profile.partnersCapital === 'fixed_with_current';
		const wanted = [
			...(groups.has('appropriation')
				? [{ role: 'partners_profit_share', name: share.name, groupKey: share.groupKey }]
				: []),
			...profile.partners.flatMap(({ id, name }) => [
				{ role: partnerRole('capital', id), name: `${name} ${capital}`, groupKey: 'capital_account' },
				...(fixed
					? [
							{
								role: partnerRole('current', id),
								name: `${name} current account`,
								groupKey: 'partners_current',
							},
						]
					: []),
			]),
		];
		const played = new Set(chart.ledgers.filter((ledger) => ledger.active !== false).flatMap(rolesOf));
		const ids = new Set(chart.ledgers.map(({ id }) => id));
		const made = wanted
			.filter(({ role }) => !played.has(role))
			.map(({ role, name, groupKey }) => {
				const group = groups.get(groupKey);
				if (!group) throw new BadRequestException(accountsRefusal('books_not_set_up'));
				// The role's own id may be that of a ledger somebody switched off.
				const id = ids.has(roleLedgerId(role)) ? `led_${randomUUID()}` : roleLedgerId(role);
				return this.newLedger(id, [role], name, group, by);
			});
		await this.takeRoles(
			made.flatMap(({ roles }) => roles),
			context,
		);
		await this.addAll(made, by, context);
	}

	async chart(): Promise<ChartOfAccounts> {
		await this.ensureChart();
		return this.books.chart();
	}

	/**
	 * A ledger by name, one switched off since included; null for none, or one the chart does not hold. With `context`, as
	 * that step sees it: for a paper that keeps the name as issued.
	 */
	async ledgerName(id: string | null | undefined, context?: TransactionContext): Promise<string | null> {
		if (!id) return null;
		const ledgers = context ? await this.books.ledgersOf([id], context) : (await this.chart()).ledgers;
		return ledgers.find((ledger) => ledger.id === id)?.name ?? null;
	}

	/** The chart as a pay form reads it for a person who does not see the books: the ledgers money is paid from only. */
	async payingChart(): Promise<ChartOfAccounts> {
		return payingChart(await this.chart());
	}

	/** The cash boxes' ledgers this person may not pay out of (`othersBoxLedgers`), as they stand now. */
	async othersCashBoxes(principal: AuthenticatedPrincipal | undefined): Promise<string[]> {
		return othersBoxLedgers((await this.cash?.boxes()) ?? [], await this.locations.scope(principal));
	}

	/**
	 * R4-18: a voucher typed by hand takes cash out of a cash box only at a location the person works at, as every other
	 * payment in cash does. Its lines may name a location of theirs and the box of another. An edit is judged by the cash
	 * it takes beyond the version `before`, so words can still be put right on an entry whose cash stays as it is.
	 */
	private async refuseOthersCash(
		lines: JournalVoucherWrite['lines'],
		principal: AuthenticatedPrincipal | undefined,
		before: readonly JournalLine[] = [],
	): Promise<void> {
		const taken = (from: Parameters<typeof netOn>[0], box: string) => Math.max(0, -netOn(from, box));
		if ((await this.othersCashBoxes(principal)).some((box) => taken(lines, box) > taken(before, box)))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
	}

	async addGroup(write: AccountGroupWrite, by: string | null): Promise<AccountGroup> {
		const chart = await this.chart();
		const parent = chart.groups.find((group) => group.id === write.parentId);
		if (!parent) throw new BadRequestException(accountsRefusal('group_parent_unknown'));
		const now = new Date().toISOString();
		const group = AccountGroup.parse({
			id: `grp_${randomUUID()}`,
			name: write.name,
			parentId: parent.id,
			nature: parent.nature,
			tradingAccount: parent.tradingAccount,
			order: chart.groups.length,
			createdAt: now,
			updatedAt: now,
		});
		return addingOnce(
			this.tx,
			'accountGroup',
			async (context) => {
				await this.books.saveGroup(group, context);
				const named = [{ field: 'name', after: group.name }];
				await this.log(by, 'accounts.group.create', 'accountGroup', group.id, named, {}, context);
				return group;
			},
			({ id }) => ({ id }),
		);
	}

	/** One group as the chart holds it: the second answer to a group that is saved. */
	async group(id: string): Promise<AccountGroup> {
		const group = (await this.chart()).groups.find((one) => one.id === id);
		if (!group) throw new NotFoundException(accountsRefusal('group_unknown'));
		return group;
	}

	/**
	 * A ledger a person adds, or one the system adds the first time something posts to it: with the roles it plays, if any
	 * (payroll's expense heads), and with a fixed id, so that two first uses at the same moment make one (`saveOnce`).
	 */
	async addLedger(
		write: LedgerWrite,
		by: string | null,
		roles: readonly string[] = [],
		onceId: string | null = null,
	): Promise<Ledger> {
		const group = (await this.chart()).groups.find((g) => g.id === write.groupId);
		if (!group) throw new BadRequestException(accountsRefusal('group_unknown'));
		const { name, active } = write;
		if (onceId) return this.saveOnce(this.newLedger(onceId, roles, name, group, by, active), by);
		return addingOnce(
			this.tx,
			'ledger',
			(context) =>
				this.keepNew(this.newLedger(`led_${randomUUID()}`, roles, name, group, by, active), by, context),
			({ id }) => ({ id }),
		);
	}

	/** One ledger as the chart holds it: the second answer to a ledger that is saved. */
	async one(id: string): Promise<Ledger> {
		const ledger = (await this.chart()).ledgers.find((one) => one.id === id);
		if (!ledger) throw new NotFoundException(accountsRefusal('ledger_not_found'));
		return ledger;
	}

	/**
	 * A new ledger saved with the step of what it is made for (a bank account, a cash box), so a save that is refused
	 * leaves no ledger behind. The chart shows it only once the step is saved (`post`'s `made`).
	 */
	async addLedgerIn(
		context: TransactionContext,
		write: { name: string; group: Pick<AccountGroup, 'id' | 'nature'>; active: boolean },
		by: string | null,
	): Promise<Ledger> {
		const ledger = this.newLedger(`led_${randomUUID()}`, [], write.name, write.group, by, write.active);
		return this.keepNew(ledger, by, context);
	}

	/**
	 * A ledger for each name in its group (a null asks for none, and gets none): the active one that stands there, else a
	 * new one, however often the name is given. The new ones are saved in one go with the step they are made for, each with
	 * its own line in the edit log. The groups' ledgers are read with that step, so when two steps bring a name at the
	 * same moment, the one that has to run again finds the other's ledger. The chart shows the new ones only once the step
	 * is saved: an entry the step posts on them is given them (`post`'s `made`).
	 */
	async ledgersFor(
		wanted: readonly ({ name: string; group: Pick<AccountGroup, 'id' | 'nature'> } | null)[],
		by: string | null,
		context: TransactionContext,
	): Promise<{ ids: (string | null)[]; made: Ledger[] }> {
		const groupIds = [...new Set(wanted.flatMap((one) => (one ? [one.group.id] : [])))];
		if (!groupIds.length) return { ids: wanted.map(() => null), made: [] };
		const standing = (await this.books.ledgersIn(groupIds, context)).filter((ledger) => ledger.active);
		const idOf = new Map(standing.map((ledger) => [nameInGroup(ledger), ledger.id]));
		const made: Ledger[] = [];
		const ids = wanted.map((one) => {
			if (!one) return null;
			const key = nameInGroup({ groupId: one.group.id, name: one.name });
			const found = idOf.get(key);
			if (found) return found;
			const ledger = this.newLedger(`led_${randomUUID()}`, [], one.name, one.group, by);
			made.push(ledger);
			idOf.set(key, ledger.id);
			return ledger.id;
		});
		await this.addAll(made, by, context);
		return { ids, made };
	}

	/** New ledgers in one go, each with its line in the edit log, in the step of `context`. */
	private async addAll(made: readonly Ledger[], by: string | null, context: TransactionContext): Promise<void> {
		if (!made.length) return;
		await this.books.addLedgers(made, context);
		await this.audit.appendAll(
			made.map((ledger) =>
				this.logRow(by, 'accounts.ledger.create', 'ledger', ledger.id, [{ field: 'name', after: ledger.name }]),
			),
			context,
		);
	}

	/**
	 * The ledger playing a role, made (with that role) in the group with the given system key when the books have none
	 * yet: the GST cash ledger for PMT-06 deposits, composition tax and its payable (G2, QRMP).
	 */
	async ensureRoleLedger(
		role: string,
		name: string,
		groupKey: string,
		by: string | null,
		/** Brief 26 revision 9 (F7): roles it also plays from the start (every method clearing's shared role). */
		alsoRoles: readonly string[] = [],
	): Promise<string> {
		const chart = await this.chart();
		const found = chart.ledgers.find((l) => l.active !== false && rolesOf(l).includes(role));
		if (found) return found.id;
		const group = chart.groups.find((g) => g.systemKey === groupKey);
		if (!group) throw new BadRequestException(accountsRefusal('books_not_set_up'));
		const ledger = this.newLedger(roleLedgerId(role), [role, ...alsoRoles], name, group, by);
		return (await this.saveOnce(ledger, by)).id;
	}

	/**
	 * A new ledger saved under its fixed id: two first uses at the same moment make one, and the second finds it (review
	 * B8), by the role it plays (`saveNew`), or by that id where it plays none. When the id belongs to a ledger someone
	 * switched off or took the role from, a new active one is made, under an id of its own.
	 */
	private async saveOnce(ledger: Ledger, by: string | null): Promise<Ledger> {
		try {
			return await this.saveNew(ledger, by);
		} catch (error) {
			if (!(error instanceof StaleRevisionError)) throw error;
			const standing = ledger.roles.length
				? undefined
				: (await this.chart()).ledgers.find((one) => one.active !== false && one.id === ledger.id);
			return standing ?? this.saveNew({ ...ledger, id: `led_${randomUUID()}` }, by);
		}
	}

	/**
	 * A new ledger with its line in the edit log, both or neither. They are a step of their own although another one runs:
	 * a ledger made for a role stays when the entry it was made for is refused or begins again, and is used the next time,
	 * so the line that says who made it has to stay with it. The role it is found by is looked for in that step: given to
	 * another ledger since the chart was read, that ledger is the answer and none is made.
	 */
	private saveNew(ledger: Ledger, by: string | null): Promise<Ledger> {
		return this.tx.withTransaction((context) => this.keepNew(ledger, by, context), { apart: true });
	}

	/** A new ledger and its line in the edit log, in one step; or the ledger that plays its role by now, and none is made. */
	private async keepNew(ledger: Ledger, by: string | null, context: TransactionContext): Promise<Ledger> {
		const [role] = ledger.roles;
		if (role) {
			await this.takeRoles([role], context);
			const playing = (await this.books.chart()).ledgers.find(
				(one) => one.active !== false && rolesOf(one).includes(role),
			);
			if (playing) return playing;
		}
		await this.books.addLedger(ledger, context);
		const named = [{ field: 'name', after: ledger.name }];
		await this.log(by, 'accounts.ledger.create', 'ledger', ledger.id, named, {}, context);
		return ledger;
	}

	/** A new ledger playing its roles, if any (the first is the one it is found by), in the given group. */
	private newLedger(
		id: string,
		roles: readonly string[],
		name: string,
		group: Pick<AccountGroup, 'id' | 'nature'>,
		by: string | null,
		active = true,
	): Ledger {
		const now = new Date().toISOString();
		return Ledger.parse({
			id,
			name,
			groupId: group.id,
			nature: group.nature,
			roles: [...roles],
			active,
			createdAt: now,
			updatedAt: now,
			updatedBy: by,
		});
	}

	/**
	 * Rename, move or switch off a ledger; a system ledger keeps its group, and a used one is never removed. With the step
	 * of a bank account or a cash box (`context`), whose name its ledger carries, both are saved or neither. A form names
	 * the copy it was filled from (`LedgerUpdate`); null is a step of the app's own, over the ledger as it reads it.
	 */
	async saveLedger(id: string, write: LedgerWrite, by: string | null, context?: TransactionContext): Promise<Ledger> {
		const chart = await this.chart();
		const current = chart.ledgers.find((l) => l.id === id);
		if (!current) throw new NotFoundException(accountsRefusal('ledger_not_found'));
		const group = chart.groups.find((g) => g.id === write.groupId);
		if (!group) throw new BadRequestException(accountsRefusal('group_unknown'));
		if (current.systemKey && write.groupId !== current.groupId)
			throw new BadRequestException(accountsRefusal('system_ledger_group'));
		const next = Ledger.parse({
			...current,
			name: write.name,
			groupId: group.id,
			nature: group.nature,
			active: write.active,
			updatedAt: new Date().toISOString(),
			updatedBy: by,
		});
		const diffs = (['name', 'groupId', 'active'] as const)
			.filter((field) => current[field] !== next[field])
			.map((field) => ({ field, before: current[field], after: next[field] }));
		const save = async (step: TransactionContext) => {
			await this.books.changeLedger(next, write.expectedUpdatedAt ?? current.updatedAt, step);
			await this.log(by, 'accounts.ledger.update', 'ledger', id, diffs, {}, step);
		};
		try {
			await (context ? save(context) : this.tx.withTransaction(save));
		} catch (error) {
			if (error instanceof StaleRevisionError) throw new ConflictException(accountsRefusal('ledger_changed'));
			throw error;
		}
		return next;
	}

	/**
	 * Stamps each line with the GST registration its location's business falls under (never typed), by the one rule
	 * the returns use (core `registrationOfLocation`, audit V-02 and NB-16): the location's own link, else the home
	 * registration for a location in the home registration's State, else none. A filed return locks by this stamp, so
	 * a place with no link of its own is locked with the registration that reports it.
	 *
	 * Copied value: written here, in the posting's transaction, from the rule as it stands that day, and then kept as
	 * issued on purpose (a filed return keeps the registration of its day; a location linked to another registration
	 * later does not move its old lines).
	 */
	private async stampLines(
		lines: readonly {
			ledgerId: string;
			locationId: string;
			debitPaise: number;
			creditPaise: number;
			narration: string;
		}[],
	): Promise<JournalLine[]> {
		const known = new Map((await this.locationRepo.list()).map((l) => [l.id, l]));
		const home = (await this.gstPlaces?.home()) ?? null;
		return lines.map((line) => {
			const location = known.get(line.locationId);
			return { ...line, gstRegistrationId: location ? registrationOfLocation(location, home) : null };
		});
	}

	/**
	 * The month locks and the filed returns, read in the step that posts, one after the other: whatever shuts a month
	 * takes its turn, as the entry does (`takeMonths`), so when it was shut since this read the whole step runs again.
	 */
	private async shutters(context: TransactionContext): Promise<Pick<AlreadyRead, 'locks' | 'filings'>> {
		const locks = await this.periods.list(context);
		return { locks, filings: await this.gstReturns.list(context) };
	}

	private async insert(
		input: {
			kind: VoucherKind;
			date: string;
			narration: string;
			lines: JournalLine[];
			reverseOn?: string | null;
			attachments?: VoucherAttachment[];
			source?: { type: string; id: string; number?: string | null } | null;
			reversalOfId?: string | null;
			/** For a reversal, the date of the voucher it undoes: one older than the books is undone on their eve. */
			undoes?: string;
			idempotencyKey: string;
			/** E1: a version, and the reversal of the one it replaces, keep the voucher's number. */
			number?: string;
			version?: number;
			firstVersionId?: string | null;
			replaced?: boolean;
			editReason?: string | null;
			/** The document's own day, when the books take its entry on a later one. */
			ownDate?: string;
			/** An edit's new version: the reversal of the version it replaces, posted just before it. */
			undone?: JournalVoucher;
			/** The day newly keyed and how late, for the voucher's own line in the edit log. */
			stamp?: DateStamp | null;
			about?: LateAbout;
		},
		check: {
			byHand: boolean;
			mayPostWhenClosed: boolean;
			yearEndAdjustment?: boolean;
			/** B6-ED3: tax ledgers an edit's worked-out tax lines post to. */
			workedOutLedgers?: ReadonlySet<string>;
		},
		by: string | null,
		context: TransactionContext,
		read?: AlreadyRead,
	): Promise<JournalVoucher> {
		const existing = await this.books.findVoucherByKey(input.idempotencyKey, context);
		if (existing) return existing;
		const { locks, filings } = read ?? (await this.shutters(context));
		const chart = read?.chart ?? (await this.chart());
		const locationList = await this.locationRepo.list();
		const profile = await this.company.getProfile();
		const problems = voucherProblems(
			{
				kind: input.kind,
				date: input.date,
				reverseOn: input.reverseOn ?? null,
				lines: input.lines,
				reversal: !!input.reversalOfId,
				undoes: input.undoes ?? null,
			},
			{
				ledgers: new Map(chart.ledgers.map((l) => [l.id, l])),
				groups: chart.groups,
				locationIds: new Set(locationList.filter((l) => l.active).map((l) => l.id)),
				locks,
				byHand: check.byHand,
				workedOutLedgers: check.workedOutLedgers,
				mayPostWhenClosed: check.mayPostWhenClosed,
				sourceType: input.source?.type,
				// Nothing is dated before the books start but the opening on its eve; a posting is never refused for want
				// of a start day (the company's is proposed and set the first time it is read).
				booksStartOn:
					profile?.booksStartOn ?? (this.companies ? await this.companies.booksStartFor(input.date) : null),
				yearEndAdjustment: !!check.yearEndAdjustment,
				filedGst: filedGstMonths(filings),
			},
		);
		if (problems.length) throw new BadRequestException(accountsRefusal(`voucher_problem:${problems[0]}`));
		// A reversal on the books' eve is judged by its own rule (`refuseShutEve`).
		if (profile?.booksStartOn && input.date < profile.booksStartOn && !input.reversalOfId)
			await this.refuseOpeningOnceFinal(input.date, context);
		const voucherId = `jv_${randomUUID()}`;
		// A number kept from an earlier version has its line in the register of issued numbers, held by the voucher's
		// first version: written now when the register has none (a voucher numbered before the register), else left.
		if (input.number)
			await this.numbers.keepIssued(
				'journal',
				input.number,
				{ date: input.date, holder: { kind: 'journal', id: input.firstVersionId ?? voucherId }, by },
				context,
			);
		const voucher = JournalVoucher.parse({
			id: voucherId,
			// A later version keeps its voucher's number (`input.number`); a first version takes one, and the register's
			// line names the voucher and the person.
			number:
				input.number ??
				(await this.numbers.issue(
					'journal',
					{ date: input.date, holder: { kind: 'journal', id: voucherId }, by },
					context,
				)),
			kind: input.kind,
			date: input.date,
			narration: input.narration,
			lines: input.lines,
			source: input.source ? { number: null, ...input.source } : null,
			reversalOfId: input.reversalOfId ?? null,
			reverseOn: input.reverseOn ?? null,
			idempotencyKey: input.idempotencyKey,
			attachments: input.attachments ?? [],
			totalPaise: voucherTotals(input.lines).debitPaise,
			createdBy: by,
			createdAt: new Date().toISOString(),
			version: input.version ?? 1,
			firstVersionId: input.firstVersionId ?? null,
			replaced: !!input.replaced,
			editReason: input.editReason ?? null,
			...(input.ownDate ? { ownDate: input.ownDate } : {}),
		});
		// After the number: two new entries of one books year have already taken their turns on it, so none waits more here.
		await this.takeMonths([monthOf(input.date)], context);
		await this.books.insertVoucher(voucher, context);
		await this.log(
			by,
			input.reversalOfId ? 'accounts.voucher.reverse' : 'accounts.voucher.post',
			'journalVoucher',
			voucher.id,
			[],
			stamped(
				{ number: voucher.number, kind: voucher.kind, totalPaise: voucher.totalPaise },
				input.stamp ?? null,
				{
					...lateDocumentOf(voucher),
					party: input.about?.party ?? null,
					amountPaise: voucher.totalPaise,
					locationId: (voucher.lines[0] as JournalLine).locationId,
					voucherId: voucher.id,
					reason: input.about?.reason ?? null,
				},
			),
			context,
		);
		for (const listener of this.listeners) await listener(voucher, context, input.undone);
		return voucher;
	}

	/**
	 * Hears of every voucher posted, inside its transaction: a listener that fails undoes the voucher. An edit's new
	 * version comes with the reversal of the version it replaces, so what the edit itself changes can be told.
	 */
	onPosted(listener: PostedListener): void {
		this.listeners.push(listener);
	}

	/** The ledger playing a role; a role with no ledger, or several, refuses the posting. */
	private byRole(ledgers: readonly Ledger[], role: string): Ledger {
		try {
			return resolveRole(ledgers, role);
		} catch (error) {
			throw new BadRequestException(accountsRefusal(`voucher_problem:${(error as Error).message}`));
		}
	}

	/** A document's voucher by its idempotency key; null when it never posted (saved before the books took it). */
	voucherByKey(idempotencyKey: string, context?: TransactionContext): Promise<JournalVoucher | null> {
		return this.books.findVoucherByKey(idempotencyKey, context);
	}

	/** Every voucher one document posted, its reversals included, oldest first. */
	vouchersOfSource(type: string, id: string, context?: TransactionContext): Promise<JournalVoucher[]> {
		return this.books.vouchersOfSource(type, id, context);
	}

	/**
	 * A document's posting (tax invoices, credit notes, refund vouchers…): in the document's own transaction, to the
	 * ledgers playing its roles (or a ledger by id). A second call with the same key returns the first voucher. `made`:
	 * the ledgers the same step has just made (`ledgersFor`), which the chart doesn't show yet.
	 */
	async post(
		request: PostingRequest,
		context: TransactionContext,
		by: string | null = null,
		made: readonly Ledger[] = [],
	): Promise<JournalVoucher> {
		// The same step sent again returns its first voucher, whatever the months look like by now.
		const existing = await this.books.findVoucherByKey(request.idempotencyKey, context);
		if (existing) return existing;
		const chartNow = async (): Promise<ChartOfAccounts> => {
			const { groups, ledgers } = await this.chart();
			return { groups, ledgers: [...ledgers, ...made] };
		};
		const chart = await chartNow();
		const byId = new Map(chart.ledgers.map((l) => [l.id, l]));
		const placedLines = await this.stampLines(
			request.lines.map((line) => {
				const ledger =
					'role' in line.ledger ? this.byRole(chart.ledgers, line.ledger.role) : byId.get(line.ledger.id);
				if (!ledger) throw new BadRequestException(accountsRefusal('voucher_problem:ledger_unknown'));
				return {
					ledgerId: ledger.id,
					locationId: line.locationId,
					debitPaise: line.debitPaise ?? 0,
					creditPaise: line.creditPaise ?? 0,
					narration: line.narration ?? '',
				};
			}),
		);
		const { yearEndAdjustment, mayPostWhenClosed = false, late, then, ...voucher } = request;
		const kind = request.kind ?? 'document';
		const check = { byHand: false, mayPostWhenClosed, yearEndAdjustment: !!yearEndAdjustment };
		// Where the entry goes and whether it may stand there are judged on one read of what is shut.
		const shutters = await this.shutters(context);
		// A-27's year-end adjustment goes into its closing year's last day by its own rule.
		if (yearEndAdjustment || late === 'never')
			return this.insert({ ...voucher, kind, lines: placedLines }, check, by, context, { ...shutters, chart });
		const placed = await this.lateDocument(request, kind, placedLines, chart, mayPostWhenClosed, by, shutters);
		// Tax that waits may have made the ledger it waits on.
		const read = { ...shutters, chart: placed.claim ? await chartNow() : chart };
		const posted = await this.insert(
			{
				...voucher,
				kind,
				date: placed.postOn,
				narration: placed.narration,
				lines: placed.lines,
				...(placed.postOn === request.date ? {} : { ownDate: request.date }),
			},
			check,
			by,
			context,
			read,
		);
		if (placed.claim)
			await this.insert(
				{
					kind,
					date: placed.claim.date,
					narration: placed.claim.narration,
					lines: placed.claim.lines,
					source: voucher.source,
					idempotencyKey: claimKey(request.idempotencyKey),
				},
				check,
				by,
				context,
				read,
			);
		if (then)
			await this.post(
				{
					...then,
					kind,
					date: then.date > posted.date ? then.date : posted.date,
					source: voucher.source,
					idempotencyKey: thenKey(request.idempotencyKey),
					mayPostWhenClosed,
					late: 'automatic',
				},
				context,
				by,
				made,
			);
		return posted;
	}

	/**
	 * The one late-document rule applied to a document's posting (core `lateDocumentPlan`; owner, 23 Dec 2026). The
	 * books keep the document's true day while its month is open for its part; when it is shut the voucher goes to the
	 * first open day, by itself for an automatic posting, and for a person only once they accepted the day offered (the
	 * refusal carries it as `bookOn`). Wherever the voucher stands, input tax its month's filed return has shut waits on
	 * "GST input awaiting claim", and a second voucher (`<key>:claim`) moves it to the input ledgers on the first day of
	 * the first month whose return is not filed. With no month to go to, the lines come back as they are and the
	 * ordinary checks refuse them.
	 */
	private async lateDocument(
		request: PostingRequest,
		kind: VoucherKind,
		lines: JournalLine[],
		chart: ChartOfAccounts,
		mayPostWhenClosed: boolean,
		by: string | null,
		{ locks, filings }: Pick<AlreadyRead, 'locks' | 'filings'>,
	): Promise<{
		postOn: string;
		narration: string;
		lines: JournalLine[];
		claim: { date: string; narration: string; lines: JournalLine[] } | null;
	}> {
		const asItIs = { postOn: request.date, narration: request.narration, lines, claim: null };
		const ledgers = new Map(chart.ledgers.map((l) => [l.id, l]));
		const part = bookPartOf(kind, classesOf(lines, ledgers, chart.groups), request.source.type);
		const alongside = request.alongside ? bookPartOf('document', [], request.alongside) : part;
		const plan = lateDocumentPlan({
			day: request.date,
			today: istDay(new Date()),
			part,
			alongside,
			lines,
			ledgers,
			locks,
			filedGst: filedGstMonths(filings),
			mayPostWhenClosed,
			sourceType: request.source.type,
		});
		if (!plan) return asItIs;
		if (plan.moved) {
			const accepted =
				request.late === 'automatic' ||
				(typeof request.late === 'object' && request.late.bookOn === plan.postOn);
			if (!accepted) {
				const own = periodStateOf(locks, monthOf(request.date), part);
				const state = own === 'open' ? periodStateOf(locks, monthOf(request.date), alongside) : own;
				const why =
					state === 'locked' ? 'period_locked' : state === 'open' ? 'gst_filed' : 'period_closed_for_staff';
				throw new BadRequestException(accountsRefusal(`voucher_problem:${why}`, { bookOn: plan.postOn }));
			}
		}
		const booked = {
			postOn: plan.postOn,
			narration: plan.moved ? lateNarration(request.narration, request.date) : request.narration,
		};
		if (!plan.claimMonth) return { ...asItIs, ...booked };
		const awaiting = await this.ensureRoleLedger(
			GST_INPUT_AWAITING_CLAIM.role,
			GST_INPUT_AWAITING_CLAIM.name,
			GST_INPUT_AWAITING_CLAIM.groupKey,
			by,
		);
		const waits = (line: JournalLine) => {
			const ledger = ledgers.get(line.ledgerId);
			return !!ledger && rolesOf(ledger).some((role) => INPUT_TAX_HEAD_ROLES.includes(role));
		};
		const parked = lines.filter(waits);
		return {
			...booked,
			lines: lines.map((line) => (waits(line) ? { ...line, ledgerId: awaiting } : line)),
			claim: {
				date: `${plan.claimMonth}-01`,
				narration: claimNarration(request.narration, request.date, plan.claimMonth),
				// Each parked line goes to its own input ledger as first worked out, against the waiting ledger.
				lines: parked.flatMap((line) => [line, { ...line, ...swapSides(line), ledgerId: awaiting }]),
			},
		};
	}

	/** Q3, Q4: a voucher typed by hand, only at locations the person may see; cash only out of a box there (R4-18). */
	async postByHand(
		write: JournalVoucherWrite,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<JournalVoucher> {
		const scope = await this.locations.scope(principal);
		if (write.lines.some((line) => !scope.all && !scope.ids.includes(line.locationId)))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		await this.refuseOthersCash(write.lines, principal);
		const stamp = await checkDay(this.dates, 'voucher.date', write.date, principal);
		await this.checkReverseOn(write, principal);
		const lines = await this.stampLines(write.lines);
		const mayPostWhenClosed = !!principal?.permissions.includes('accounts.lock');
		const { draftId, ...voucher } = write;
		return this.tx.withTransaction(async (context) => {
			const posted = await this.insert(
				{ ...voucher, lines, stamp },
				{ byHand: true, mayPostWhenClosed },
				principal?.userId ?? null,
				context,
			);
			// B-21: posting uses the draft up exactly once. The draft is claimed for this voucher in the same
			// transaction, only while nobody has posted it; when someone already has (two people at once, or an old
			// screen), this posting is undone with its number and the refusal names the voucher the draft became.
			if (draftId) {
				const draft = await this.books.claimDraft(
					draftId,
					{ voucherId: posted.id, number: posted.number, at: new Date().toISOString() },
					context,
				);
				if (!draft) throw new NotFoundException(accountsRefusal('draft_not_found'));
				if (draft.postedVoucherId !== posted.id)
					throw new ConflictException(
						accountsRefusal('draft_already_posted', { number: draft.postedNumber ?? '' }),
					);
			}
			return posted;
		});
	}

	/** Q3 Save draft: kept with no number; anyone who may post can open and finish it. */
	async drafts(): Promise<VoucherDraft[]> {
		return this.madeBy(await this.books.listDrafts());
	}

	/**
	 * Drafts with the name their maker has now. Copied value: the name kept with each is the one of its last save, and
	 * stands only when the account is gone.
	 */
	private async madeBy(drafts: readonly VoucherDraft[]): Promise<VoucherDraft[]> {
		const names = await adminNames(
			this.admins,
			drafts.map((draft) => draft.createdBy),
		);
		return drafts.map((draft) => ({
			...draft,
			createdByName: names.get(draft.createdBy ?? '') ?? draft.createdByName,
		}));
	}

	async draft(id: string): Promise<VoucherDraft> {
		const draft = await this.books.getDraft(id);
		if (!draft) throw new NotFoundException(accountsRefusal('draft_not_found'));
		// B-21: a draft that was posted is no draft any more; an old link or screen is told what it became.
		if (draft.postedVoucherId)
			throw new ConflictException(accountsRefusal('draft_already_posted', { number: draft.postedNumber ?? '' }));
		const [shown] = await this.madeBy([draft]);
		return shown as VoucherDraft;
	}

	/**
	 * A new draft may carry a `key` that makes it once only (a recurring entry's day), and a transaction to join, so
	 * the draft and whatever records it are saved as one.
	 */
	async saveDraft(
		id: string | null,
		write: VoucherDraftWrite,
		principal: AuthenticatedPrincipal | undefined,
		options: { key?: string; context?: TransactionContext } = {},
	): Promise<VoucherDraft> {
		const now = new Date().toISOString();
		const current = id ? await this.draft(id) : null;
		// B-21: a change to a saved draft says which save it was made on; without it the save is refused, never taken
		// over someone else's newer work.
		if (current && !write.expectedUpdatedAt) throw new ConflictException(accountsRefusal('draft_changed'));
		const { expectedUpdatedAt, ...rest } = write;
		const draft = VoucherDraft.parse({
			...rest,
			id: current?.id ?? `vd_${randomUUID()}`,
			createdBy: current?.createdBy ?? principal?.userId ?? null,
			createdByName: current?.createdByName ?? (principal ? await this.nameOf(principal.userId) : ''),
			createdAt: current?.createdAt ?? now,
			updatedAt: now,
			updatedBy: principal?.userId ?? null,
			key: current ? current.key : (options.key ?? null),
		});
		const keep = async (context: TransactionContext): Promise<VoucherDraft> => {
			await this.books.saveDraft(draft, current ? expectedUpdatedAt : null, context);
			const diffs = changedFields(current && DraftContent.parse(current), DraftContent.parse(draft));
			if (diffs.length)
				await this.log(
					draft.updatedBy,
					current ? 'accounts.draft.change' : 'accounts.draft.add',
					'voucherDraft',
					draft.id,
					diffs,
					{ kind: draft.kind, date: draft.date, narration: draft.narration },
					context,
				);
			return draft;
		};
		// One made inside a caller's step is that step's own; any other new one is a save by itself, and is added once.
		if (!current && !options.context)
			return addingOnce(this.tx, 'voucherDraft', keep, ({ id: added }) => ({ id: added }));
		const saved = options.context ? keep(options.context) : this.tx.withTransaction(keep);
		return saved.catch((error: unknown) => {
			if (error instanceof StaleRevisionError) throw new ConflictException(accountsRefusal('draft_changed'));
			throw error;
		});
	}

	async deleteDraft(id: string, principal: AuthenticatedPrincipal | undefined): Promise<void> {
		await this.draft(id);
		await this.tx.withTransaction(async (context) => {
			await this.books.deleteDraft(id, context);
			await this.log(principal?.userId ?? null, 'accounts.draft.delete', 'voucherDraft', id, [], {}, context);
		});
	}

	/**
	 * E1, E1b, E2, E8 (owner, 19 Dec 2026): Edit makes the next version under the same number. In one transaction the
	 * version read is reversed on its own day (same number) and the new version posted, so the books keep both while
	 * every report reads the latest; the bank lines matched to it follow (kept on the same money on the same bank,
	 * otherwise let go to Not matched); cash sheets and the history are written with it. Anyone who may post vouchers
	 * edits in an open month, with a reason; in a month closed for staff only those who may post there; locked months,
	 * filed GST periods and closed years are refused by the same checks every voucher passes. A document's entry is
	 * changed through its document (E3); a save on a version someone has since replaced is refused (`voucher_changed`).
	 */
	async edit(id: string, write: VoucherEdit, principal: AuthenticatedPrincipal | undefined): Promise<JournalVoucher> {
		const previous = await this.books.getVoucher(id);
		if (!previous) throw new NotFoundException(accountsRefusal('voucher_not_found'));
		const first = previous.firstVersionId ?? previous.id;
		// The same save sent again (a double click, a retry) returns the version it made.
		const done = await this.books.findVoucherByKey(write.idempotencyKey);
		if (done && done.firstVersionId === first) return done;
		const refusal = editRefusal(previous, write.expectedVersion);
		if (refusal === 'voucher_changed') throw new ConflictException(accountsRefusal(refusal));
		if (refusal) throw new BadRequestException(accountsRefusal(refusal));
		const scope = await this.locations.scope(principal);
		if ([...previous.lines, ...write.lines].some((line) => !scope.all && !scope.ids.includes(line.locationId)))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		await this.refuseOthersCash(write.lines, principal, previous.lines);
		await this.refuseOwedByStaff(previous);
		const stamp = await checkDay(this.dates, 'voucher.date', write.date, principal, { saved: previous.date });
		await this.checkReverseOn(write, principal, previous.reverseOn);
		const workedOutLedgers = await this.editTax(previous, write);
		const lines = await this.stampLines(write.lines);
		if (await this.cashSheetClosed(previous, lines))
			throw new BadRequestException(accountsRefusal('cash_sheet_closed'));
		const by = principal?.userId ?? null;
		const mayPostWhenClosed = !!principal?.permissions.includes('accounts.lock');
		try {
			return await this.tx.withTransaction(async (context) => {
				const held = (await this.bankLines?.linesHolding(previous.id, context)) ?? [];
				// The month it leaves and the month it goes to, the oldest first, as shutting several months takes them.
				await this.takeMonths([monthOf(previous.date), monthOf(write.date)], context);
				const read = { ...(await this.shutters(context)), chart: await this.chart() };
				const reversal = await this.insert(
					{
						kind: previous.kind,
						date: previous.date,
						narration: `Version ${previous.version} replaced: ${write.reason}`,
						lines: reversalLines(previous),
						source: previous.source,
						reversalOfId: previous.id,
						idempotencyKey: `edit-reverse:${previous.id}`,
						number: previous.number,
						replaced: true,
						ownDate: previous.ownDate,
					},
					{ byHand: false, mayPostWhenClosed },
					by,
					context,
					read,
				);
				const next = await this.insert(
					{
						// A document's posting (a bank transfer, a depreciation run…) stays one; a hand kind may change.
						kind: (HAND_VOUCHER_KINDS as readonly string[]).includes(previous.kind)
							? write.kind
							: previous.kind,
						date: write.date,
						narration: write.narration,
						lines,
						reverseOn: write.reverseOn,
						attachments: write.attachments,
						source: previous.source,
						idempotencyKey: write.idempotencyKey,
						number: previous.number,
						version: previous.version + 1,
						firstVersionId: first,
						editReason: write.reason,
						undone: reversal,
						stamp,
					},
					{ byHand: true, mayPostWhenClosed, workedOutLedgers },
					by,
					context,
					read,
				);
				await this.books.replaceVersion(previous.id, next.id, reversal.id, context);
				const bank = await this.followBankLines(held, previous, next, by, context);
				await this.log(
					by,
					'voucher.edited',
					'journalVoucher',
					next.id,
					versionDiffs(previous, next),
					{
						number: next.number,
						version: next.version,
						previousId: previous.id,
						reversalId: reversal.id,
						reason: write.reason,
						bank,
					},
					context,
				);
				return next;
			});
		} catch (error) {
			// Someone else replaced or reversed this version while this save ran.
			if (error instanceof StaleRevisionError || (error as Error).message === 'duplicate_voucher_key')
				throw new ConflictException(accountsRefusal('voucher_changed'));
			throw error;
		}
	}

	/**
	 * B6-ED3 (owner, 22 Dec 2026): "Edit keeps the tax lines the entry already has and works them out again from its
	 * charge line at that day's GST rate (no tax typed by hand)". The tax lines are worked out here from the edit's
	 * charge line at the rate in force on the edit's date, and an edit carrying any other figure, or tax lines that
	 * can't be tied to one charge line, is refused. The tax ledgers they post to, for the voucher checks.
	 *
	 * B7-ED3T (owner, 22 Dec 2026): "Yes: typing the bank line's total works the charge and the tax back from it, the
	 * way Reconcile drafted it". The lines may instead carry the charge and the tax worked back from the bank (or cash)
	 * line's total with Reconcile's split; whichever of the two shapes they carry is worked out again here
	 * (`checkEditTax`), and anything else is refused (`tax_lines_differ`).
	 */
	private async editTax(previous: JournalVoucher, write: VoucherEdit): Promise<ReadonlySet<string>> {
		const chart = await this.chart();
		const { plan, refusal } = checkEditTax({
			previous: previous.lines,
			lines: write.lines,
			ledgers: chart.ledgers,
			...(await this.taxRateOn(previous, write.date)),
		});
		if (refusal) throw new BadRequestException(accountsRefusal(`voucher_problem:${refusal}`));
		return new Set(plan?.lines.map((line) => line.ledgerId));
	}

	/**
	 * B6-ED3: the GST rate an entry's tax lines are worked out at on a day: the one RS-HSN-RATES gives the service its
	 * charge is for on that day, the same look-up Reconcile drafted it with (a bank's charges, SAC heading 9971). An
	 * entry whose tax came as a figure is not rated.
	 */
	private async taxRateOn(
		voucher: Pick<JournalVoucher, 'source'>,
		day: string,
	): Promise<{ rated: boolean; ratePercent: number | null }> {
		const service = taxRatedService(voucher.source);
		if (!service) return { rated: false, ratePercent: null };
		return { rated: true, ratePercent: hsnRateOn(await hsnRates(this.templates), service, 0, day) };
	}

	/** B6-ED3: the rate the voucher form works an entry's tax lines out at, for the date typed. */
	async taxRate(id: string, date: string): Promise<VoucherTaxRate> {
		const voucher = await this.books.getVoucher(id);
		if (!voucher) throw new NotFoundException(accountsRefusal('voucher_not_found'));
		return { date, ...(await this.taxRateOn(voucher, date)) };
	}

	/**
	 * E1b: a cash line that falls on a cash sheet day already closed can't change there; the correction goes into
	 * today's cash sheet. True when the edit changes the cash a box moved on such a day.
	 */
	private async cashSheetClosed(previous: JournalVoucher, lines: readonly JournalLine[]): Promise<boolean> {
		const held = await this.boxesHolding(previous);
		return held.some((box) => netOn(previous.lines, box.ledgerId) !== netOn(lines, box.ledgerId));
	}

	/**
	 * The cash boxes whose closed cash sheet holds an entry where it stands: its day was counted with it. One made after
	 * its day's sheet was closed was not counted, it only explains what the count found (developer, 26 Dec 2026), so it
	 * can be undone or edited, and the sheet follows (`LateCashEntries`).
	 */
	private async boxesHolding(voucher: JournalVoucher): Promise<CashBox[]> {
		const { cash } = this;
		if (!cash) return [];
		const holding: CashBox[] = [];
		for (const box of await cash.boxes()) {
			if (!voucher.lines.some((line) => line.ledgerId === box.ledgerId)) continue;
			const counted = await cash.lastSheetOn(box.id, voucher.ownDate ?? voucher.date);
			if (counted?.explained?.some((row) => row.voucherId === voucher.id)) continue;
			const sheet = await cash.sheetOn(box.id, voucher.date);
			if (sheet && sheet.status !== 'open') holding.push(box);
		}
		return holding;
	}

	/**
	 * E1b: each accepted bank line matched to the version replaced stays matched, now to the new version, while the new
	 * version moves the same money on that bank's ledger. Otherwise the line stays as Reconcile's reversal listener left
	 * it when the old version's reversal posted: back to Not matched, with a note naming the entry (copy-check fix 7).
	 * In the edit's transaction.
	 */
	private async followBankLines(
		held: readonly BankLine[],
		previous: JournalVoucher,
		next: JournalVoucher,
		by: string | null,
		context: TransactionContext,
	): Promise<'none' | 'kept' | 'released'> {
		let released = false;
		for (const line of held) {
			const account = await this.bankAccounts?.get(line.bankAccountId, context);
			if (!account || !bankMatchKept(previous, next, account.ledgerId)) {
				released = true;
				continue;
			}
			// An accepted line always carries its match.
			const match = line.match as NonNullable<BankLine['match']>;
			const voucherIds = match.voucherIds.map((voucherId) => (voucherId === previous.id ? next.id : voucherId));
			await this.bankLines?.saveLine({ ...line, match: { ...match, voucherIds }, note: null }, context);
			await this.log(
				by,
				'bank.line.follows_version',
				'bankLine',
				line.id,
				[{ field: 'voucherIds', before: match.voucherIds, after: voucherIds }],
				{ previousId: previous.id, nextId: next.id },
				context,
			);
		}
		return !held.length ? 'none' : released ? 'released' : 'kept';
	}

	/**
	 * D5: the history beneath a voucher: its versions as posted, and every audit row written for any of them or for
	 * the reversals that undid them, oldest first (drafted, edited before confirming, confirmed, posted, edited into a
	 * new version, reversed). The log can't be switched off and is kept with the books (eight years).
	 */
	async history(id: string): Promise<VoucherHistory> {
		const voucher = await this.books.getVoucher(id);
		if (!voucher) throw new NotFoundException(accountsRefusal('voucher_not_found'));
		const versions = await this.books.versionsOf(voucher.firstVersionId ?? voucher.id);
		const ids = [
			...versions.map((v) => v.id),
			...versions.map((v) => v.reversedById).filter((reversal): reversal is string => !!reversal),
		];
		const read = this.editLog
			? (eid: string) => (this.editLog as Pick<EditLogService, 'entries'>).entries('journalVoucher', eid)
			: null;
		const entries = read ? (await Promise.all(ids.map(read))).flat() : [];
		return { versions, entries: entries.sort((a, b) => a.at.localeCompare(b.at)) };
	}

	/**
	 * Reverse on a voucher's own page (Accounts › Vouchers). E3 (owner, 19 Dec 2026): an entry a document posted is
	 * changed only through its document, so it is refused here; documents that undo their own entries (year close,
	 * an import undone) call `reverse` directly. V-14: one dated before the books start is reversed here when the
	 * register that posted it follows (`registerFollowsReversal`).
	 */
	async reverseEntry(
		id: string,
		write: VoucherReverse,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<JournalVoucher> {
		const original = await this.books.getVoucher(id);
		if (original && postedByDocument(original) && !(await this.olderThanBooks(original)))
			throw new BadRequestException(
				accountsRefusal('voucher_posted_by_document', {
					// An entry is a document's by its source, so it always has one.
					document: (original.source as NonNullable<JournalVoucher['source']>).type,
				}),
			);
		if (original && !original.reversedById) await this.refuseOwedByStaff(original);
		const stamp =
			original &&
			(await checkDay(this.dates, 'voucherReversal.date', write.date, principal, {
				record: reversalFacts(original),
			}));
		return this.reverse(id, write, principal, stamp);
	}

	/** The day a voucher turns itself round: later than its own, and no further ahead than the company plans. */
	private async checkReverseOn(
		write: Pick<JournalVoucherWrite, 'date' | 'reverseOn'>,
		principal: AuthenticatedPrincipal | undefined,
		saved: string | null = null,
	): Promise<void> {
		if (write.reverseOn)
			await checkDay(this.dates, 'voucher.reverseOn', write.reverseOn, principal, {
				record: reverseOnFacts(write.date),
				saved,
			});
	}

	/**
	 * A cash shortage recovered from a staff member is an advance in their name, resting on the settlement's entry. Turned
	 * round or edited by itself, the entry would take the debt off the books while the person's record keeps it and the
	 * next payroll takes it, so both are refused while that advance is there. Such an advance has no undo of its own: the
	 * refusal says how the debt is settled in the books and on the person's record together.
	 */
	private async refuseOwedByStaff(voucher: JournalVoucher): Promise<void> {
		if (voucher.source?.type !== 'cashSettlement') return;
		const advance = await this.staffAdvances?.onVoucher(voucher.firstVersionId ?? voucher.id);
		if (!advance) return;
		const owedBy = await this.employees?.get(advance.employeeId);
		throw new BadRequestException(
			accountsRefusal('voucher_is_staff_advance', {
				name: owedBy?.name ?? advance.employeeId,
				owedINR: advance.amountPaise / 100,
			}),
		);
	}

	/**
	 * V-14: the books' eve for an entry older than the books that is reversed on its own page, its register following;
	 * null for every entry dated inside the books, and for a document that would be left saying "posted".
	 */
	private async olderThanBooks(voucher: JournalVoucher): Promise<string | null> {
		const booksStartOn = (await this.company.getProfile())?.booksStartOn ?? null;
		if (!booksStartOn || !beforeBooksStart(voucher, booksStartOn, voucher.source?.type)) return null;
		return postedByDocument(voucher) && !registerFollowsReversal(voucher) ? null : booksEve(booksStartOn);
	}

	/**
	 * V-14: an entry older than the books is reversed on their eve while their first year can still take it: what came
	 * before the books then reads as if the entry was never made, and no year of theirs changes. Once that year is
	 * closed, or the eve or its first month is shut, the refusal names the first day that takes it as a prior-period
	 * entry. Asked in the step that posts the reversal and in the first month's turn, beside the eve's, which the entry
	 * takes: whoever shuts the month or closes the year is whole first, or finds the reversal posted.
	 */
	private async refuseShutEve(
		original: JournalVoucher,
		date: string,
		mayPostWhenClosed: boolean,
		context: TransactionContext,
	): Promise<void> {
		const profile = await this.company.getProfile();
		const booksStartOn = profile?.booksStartOn ?? null;
		if (!booksStartOn || original.date >= booksStartOn || date !== booksEve(booksStartOn)) return;
		const locks = await this.periods.list(context);
		const filings = await this.gstReturns.list(context);
		const { first, shut: yearShut } = await this.firstYear(booksStartOn, yearStartMonthOf(profile), context);
		const chart = await this.chart();
		const ledgers = new Map(chart.ledgers.map((l) => [l.id, l]));
		const lines = reversalLines(original);
		const part = bookPartOf(original.kind, classesOf(lines, ledgers, chart.groups), original.source?.type);
		if (!yearShut && [date, booksStartOn].every((day) => monthTakes(locks, monthOf(day), part, mayPostWhenClosed)))
			return this.takeMonths([monthOf(booksStartOn)], context);
		// The first day from the books start on (from the next year when the first is closed) whose month takes it.
		const bookOn = plannedReversalDay({
			day: yearShut ? dayAfter(first.to) : booksStartOn,
			today: istDay(new Date()),
			part,
			lines,
			ledgers,
			locks,
			filedGst: filedGstMonths(filings),
			mayPostWhenClosed,
			sourceType: original.source?.type,
		});
		throw new BadRequestException(
			accountsRefusal('books_eve_shut', bookOn ? { eve: date, bookOn } : { eve: date }),
		);
	}

	/** The first year of books that started on a day, and whether it is closed, as whoever asks sees it. */
	private async firstYear(booksStartOn: string, startMonth: number, context?: TransactionContext) {
		const first = financialYearOfDay(booksStartOn, startMonth);
		const closes = (await this.yearCloses?.list(context)) ?? [];
		return { first, shut: yearStanding(closes.find((record) => record.year === first.label)) !== 'open' };
	}

	/**
	 * What stood before the books started is final once their first year is closed: every later year carries those
	 * figures on. Refuses an opening entry on a day before the books (`on`), or, with no day, balances brought in for
	 * whatever start was typed. Asked before anything is saved, so the person hears at once, and again in the step that
	 * posts the entry (`insert`): it takes the turn of the month before the books, as closing their first year does.
	 */
	async refuseOpeningOnceFinal(on: string | null, context?: TransactionContext): Promise<void> {
		const profile = await this.company.getProfile();
		const booksStartOn = profile?.booksStartOn ?? null;
		if (!booksStartOn || (on !== null && on >= booksStartOn)) return;
		if ((await this.firstYear(booksStartOn, yearStartMonthOf(profile), context)).shut)
			throw new ConflictException(accountsRefusal('opening_year_closed'));
	}

	/** A reversal on a date undoes a posted voucher (super admin only, brief tests). The same key gives it back. */
	async reverse(
		id: string,
		write: VoucherReverse,
		principal: AuthenticatedPrincipal | undefined,
		/** The day newly keyed on the voucher's own page; a document undoing its own entry has none. */
		stamp: DateStamp | null = null,
	): Promise<JournalVoucher> {
		if (!principal || !(await this.isSuperAdmin(principal)))
			throw new ForbiddenException(accountsRefusal('reverse_super_admin_only'));
		const original = await this.books.getVoucher(id);
		if (!original) throw new NotFoundException(accountsRefusal('voucher_not_found'));
		const done = await this.books.findVoucherByKey(write.idempotencyKey);
		if (done?.reversalOfId === original.id) return done;
		if (original.reversedById) throw new BadRequestException(accountsRefusal('voucher_problem:already_reversed'));
		if (write.date < original.date)
			throw new BadRequestException(accountsRefusal('voucher_problem:reverse_on_before_date'));
		const mayPostWhenClosed = principal.permissions.includes('accounts.lock');
		try {
			return await this.tx.withTransaction(async (context) => {
				await this.refuseShutEve(original, write.date, mayPostWhenClosed, context);
				const reversal = await this.insert(
					{
						kind: original.kind,
						date: write.date,
						narration: `Reversal of ${original.number}: ${write.reason}`,
						lines: reversalLines(original),
						source: original.source,
						reversalOfId: original.id,
						undoes: original.date,
						idempotencyKey: write.idempotencyKey,
						stamp,
						about: { reason: write.reason },
					},
					{ byHand: false, mayPostWhenClosed },
					principal.userId,
					context,
				);
				await this.books.markReversed(original.id, reversal.id, context);
				await this.reversedStep(principal.userId, original, reversal, { reason: write.reason }, context);
				return reversal;
			});
		} catch (error) {
			// The same reversal sent twice at once: the other one is in the books, and this one posted nothing.
			const twice =
				error instanceof Error && ['duplicate_voucher_key', 'already_reversed'].includes(error.message);
			if (!twice) throw error;
			const first = await this.books.findVoucherByKey(write.idempotencyKey);
			if (first?.reversalOfId === original.id) return first;
			throw new BadRequestException(accountsRefusal('voucher_problem:already_reversed'));
		}
	}

	/**
	 * B7-ED5 (owner, 22 Dec 2026): a document turning round an entry it posted (a credit note's refund reversed, a purchase
	 * return cancelled, a transfer in transit cancelled), in the document's own transaction and under the document's own
	 * permission. The opposite lines, dated `date`, keep the original's source, so the reversal also changes only
	 * through its document (E3); the original is marked reversed and its History says why. The same key returns the
	 * first reversal, so a second run changes nothing. An entry already dated after today goes back on its own day,
	 * whatever day was asked; every other entry goes back today at the latest, so none is dated ahead by an undo.
	 */
	async reverseForDocument(
		id: string,
		write: DocumentUndo & { date: string; idempotencyKey: string },
		context: TransactionContext,
		by: string | null,
		/** A-22: the signed-in person undoing it may post into a month closed for staff. */
		mayPostWhenClosed = false,
		/**
		 * C-10: a year's own closing step turning round its earlier closing entries on the year's last day; like the
		 * entries themselves it is not held by that month's lock (the caller has checked the year is open).
		 */
		options: { yearEndStep?: boolean } = {},
	): Promise<JournalVoucher> {
		const done = await this.books.findVoucherByKey(write.idempotencyKey, context);
		if (done) return done;
		const original = await this.books.getVoucher(id);
		if (!original) throw new NotFoundException(accountsRefusal('voucher_not_found'));
		if (original.reversedById) throw new BadRequestException(accountsRefusal('voucher_problem:already_reversed'));
		const today = istDay(new Date());
		const date = original.date > today ? original.date : write.date > today ? today : write.date;
		if (date < original.date)
			throw new BadRequestException(accountsRefusal('voucher_problem:reverse_on_before_date'));
		const reversal = await this.insert(
			{
				kind: original.kind,
				date,
				narration: `Reversal of ${original.number}: ${write.reason}`,
				lines: reversalLines(original),
				source: original.source,
				reversalOfId: original.id,
				idempotencyKey: write.idempotencyKey,
				stamp: write.stamp ?? null,
				about: { party: write.party ?? null, reason: write.reason },
			},
			{ byHand: false, mayPostWhenClosed, yearEndAdjustment: !!options.yearEndStep },
			by,
			context,
		);
		await this.books.markReversed(original.id, reversal.id, context);
		await this.reversedStep(by, original, reversal, { reason: write.reason }, context);
		return reversal;
	}

	/**
	 * The version in force of an entry someone edited on its voucher page while entries of its kind could be: the
	 * document's key stays on the first version, which the edit turned round.
	 */
	private async standing(voucher: JournalVoucher | null): Promise<JournalVoucher | null | undefined> {
		if (!voucher?.supersededById) return voucher;
		return (await this.books.versionsOf(voucher.id)).find((version) => !version.supersededById);
	}

	/**
	 * C5-1 (audit, 23 Dec 2026): the one way a document undoes the voucher it posted under a key. Nothing when it never
	 * posted (saved before the books took it). The voucher is turned round line for line by `reverseForDocument`, so the
	 * pair is linked, the original is marked reversed in the same transaction and an exchange or TDS line goes back
	 * with the rest (MC-08: nothing is worked out again). A voucher already reversed (this undo run before, or a
	 * reversal made on the voucher page before such entries were locked there) is not reversed again: its reversal is
	 * returned. Of a voucher edited there, the version in force is the one turned round. A late bill's claim voucher
	 * (`<key>:claim`, the late-document rule) and a document's second entry (`<key>:then`) are turned round with it, each
	 * on the later of the day asked and its own day.
	 */
	async reverseByKey(
		documentKey: string,
		write: DocumentUndo & { date: string; idempotencyKey: string },
		context: TransactionContext,
		by: string | null,
		/** A-22: the signed-in person undoing the document may post into a month closed for staff. */
		mayPostWhenClosed = false,
	): Promise<JournalVoucher | null> {
		const original = await this.standing(await this.books.findVoucherByKey(documentKey, context));
		if (!original) return null;
		const reversal = original.reversedById
			? await this.books.getVoucher(original.reversedById)
			: await this.reverseForDocument(original.id, write, context, by, mayPostWhenClosed);
		for (const beside of BESIDE_IT) {
			const voucher = await this.books.findVoucherByKey(beside(documentKey), context);
			if (voucher && !voucher.reversedById)
				await this.reverseForDocument(
					voucher.id,
					{
						date: write.date > voucher.date ? write.date : voucher.date,
						reason: write.reason,
						idempotencyKey: beside(write.idempotencyKey),
					},
					context,
					by,
					mayPostWhenClosed,
				);
		}
		return reversal;
	}

	/**
	 * NB-01 (owner, 23 Dec 2026): what stops a document's own undo, by the entries it posted under these keys; null
	 * when nothing does. One answer for every document, so each undo refuses the same things in the same words:
	 * - `undo_in_future`: the undo is dated after today, and none of the entries lies on that very day;
	 * - `undo_bank_matched`: an accepted bank statement line is matched to one of the entries (the money did move:
	 *   unmatch the line first);
	 * - `undo_cash_sheet_closed`: an entry moved a cash box on a day whose cash sheet is closed;
	 * - `undo_gst_filed`: an entry carries GST lines of a month whose return is filed for that registration. A filed
	 *   month never reopens, so such a document is corrected by its next document (a note against it), never undone.
	 */
	async undoHold(
		keys: readonly string[],
		on: string,
		today = istDay(new Date()),
	): Promise<'undo_in_future' | 'undo_bank_matched' | 'undo_cash_sheet_closed' | 'undo_gst_filed' | null> {
		const vouchers: JournalVoucher[] = [];
		for (const key of keys) {
			const voucher = await this.standing(await this.books.findVoucherByKey(key));
			if (voucher && !voucher.reversedById) vouchers.push(voucher);
			for (const beside of BESIDE_IT) {
				const other = await this.books.findVoucherByKey(beside(key));
				if (other && !other.reversedById) vouchers.push(other);
			}
		}
		if (on > today && !vouchers.some((voucher) => voucher.date === on)) return 'undo_in_future';
		const holds = await this.entryHolds(vouchers.map((voucher) => voucher.id));
		if (holds.bankMatched) return 'undo_bank_matched';
		if (holds.cashSheetClosed) return 'undo_cash_sheet_closed';
		const ledgers = new Map((await this.chart()).ledgers.map((l) => [l.id, l]));
		const filed = filedGstMonths(await this.gstReturns.list());
		const shut = vouchers.some((voucher) =>
			gstFiledFor(voucher.lines, ledgers, monthOf(voucher.date), filed, voucher.source?.type),
		);
		return shut ? 'undo_gst_filed' : null;
	}

	/**
	 * NB-01: a document's undo turning round every entry it posted under these keys (`reverseByKey`), in the
	 * document's own transaction, each reversal keyed `<key>:undo` so a second run posts nothing. The last reversal
	 * made, or null when the document had posted nothing.
	 */
	async undoByKeys(
		keys: readonly string[],
		write: DocumentUndo & { on: string },
		context: TransactionContext,
		by: string | null,
		/** A-22: the signed-in person undoing the document may post into a month closed for staff. */
		mayPostWhenClosed = false,
	): Promise<JournalVoucher | null> {
		let last: JournalVoucher | null = null;
		for (const key of keys)
			last =
				(await this.reverseByKey(
					key,
					{
						date: write.on,
						reason: write.reason,
						stamp: write.stamp ?? null,
						party: write.party ?? null,
						idempotencyKey: `${key}:undo`,
					},
					context,
					by,
					mayPostWhenClosed,
				)) ?? last;
		return last;
	}

	/**
	 * B7-ED5: what holds a document's posted entries where they stand: an accepted bank statement line matched to one (the
	 * money did move), or a cash sheet of an entry's day already closed for a cash box it moved. With each entry's number.
	 */
	async entryHolds(
		ids: readonly string[],
	): Promise<{ numbers: string[]; bankMatched: boolean; cashSheetClosed: boolean }> {
		const numbers: string[] = [];
		let bankMatched = false;
		let cashSheetClosed = false;
		for (const id of ids) {
			const voucher = await this.books.getVoucher(id);
			if (!voucher) continue;
			numbers.push(voucher.number);
			if (((await this.bankLines?.linesHolding(id)) ?? []).length) bankMatched = true;
			if ((await this.boxesHolding(voucher)).length) cashSheetClosed = true;
		}
		return { numbers, bankMatched, cashSheetClosed };
	}

	/**
	 * B7-ED5's "Books for <day>" check: whether a document of this source may post on the day as `post` judges it: its
	 * part of the books (the one source table) takes that month from this person (A-22: a month closed for staff takes
	 * a posting from someone who may post there, `mayPostWhenClosed`), and, for a source of the sales or purchases part,
	 * no GST return filed for that month by the registration (`gstRegistrationId`) shuts that side.
	 */
	async dayOpenFor(
		day: string,
		sourceType: string,
		gstRegistrationId: string | null = null,
		mayPostWhenClosed = false,
	): Promise<boolean> {
		return !(await this.shutBy(gstRegistrationId, mayPostWhenClosed))(monthOf(day), sourceType);
	}

	/** What shuts a month for a document of a source, on one read of the locks and the filed returns; null: nothing. */
	private async shutBy(gstRegistrationId: string | null, mayPostWhenClosed: boolean) {
		// One after the other: a document may ask inside its own transaction.
		const locks = await this.periods.list();
		const filings = await this.gstReturns.list();
		const returns = filedGstMonths(filings).filter((filed) => filed.gstRegistrationId === gstRegistrationId);
		return (
			month: string,
			sourceType: string,
		): 'period_locked' | 'period_closed_for_staff' | 'gst_filed' | null => {
			const part = bookPartOf('document', [], sourceType);
			if (!monthTakes(locks, month, part, mayPostWhenClosed))
				return periodStateOf(locks, month, part) === 'locked' ? 'period_locked' : 'period_closed_for_staff';
			if (voucherSourceRule(sourceType)?.outsideGstFiling) return null;
			return returns.some((filed) => filed.month === month && filed.parts.includes(part)) ? 'gst_filed' : null;
		};
	}

	/**
	 * The day the books take documents of one moment that all carry one day (a sale from a paper leaf, and the pieces
	 * found for it): their own day while its month takes every one of them, else the first day of the first later month,
	 * up to today's, that does (core `lateDocumentPlan`, asked before the lines are known), with why the month is shut.
	 * `postOn` is null when no month up to today's takes them.
	 */
	async bookDayFor(
		day: string,
		sourceTypes: readonly VoucherSourceType[],
		gstRegistrationId: string | null,
		mayPostWhenClosed = false,
		today = istDay(new Date()),
	): Promise<{ postOn: string | null; why: 'period_locked' | 'period_closed_for_staff' | 'gst_filed' | null }> {
		const shut = await this.shutBy(gstRegistrationId, mayPostWhenClosed);
		const why = (month: string) => sourceTypes.map((type) => shut(month, type)).find((reason) => reason) ?? null;
		const [own, ...later] = monthsBetween(monthOf(day), monthOf(today)) as [string, ...string[]];
		const shutOwn = why(own);
		if (!shutOwn) return { postOn: day, why: null };
		const month = later.find((one) => !why(one));
		return { postOn: month ? `${month}-01` : null, why: shutOwn };
	}

	/**
	 * A-31: the day an entry with no GST lines of this source is dated when a person asks for `day`: that day while
	 * its month takes the posting from them; else the first day of the first later month, up to today's, that does
	 * (the late-document rule's fall-back), with why the asked month is shut. `postOn` is null when no month up to
	 * today's takes it. The caller offers `postOn` to the person ("Book it on <day>?") before using it.
	 */
	async lateDayFor(
		day: string,
		sourceType: string,
		mayPostWhenClosed = false,
		today = istDay(new Date()),
	): Promise<{ postOn: string | null; why: 'period_locked' | 'period_closed_for_staff' | null }> {
		const locks = await this.periods.list();
		const part = bookPartOf('document', [], sourceType);
		if (monthTakes(locks, monthOf(day), part, mayPostWhenClosed)) return { postOn: day, why: null };
		const why = periodStateOf(locks, monthOf(day), part) === 'locked' ? 'period_locked' : 'period_closed_for_staff';
		const later = monthsBetween(monthOf(day), monthOf(today))
			.slice(1)
			.find((month) => monthTakes(locks, month, part, mayPostWhenClosed));
		return { postOn: later ? `${later}-01` : null, why };
	}

	/**
	 * Why the books would refuse an automatic entry with no GST lines of this source for its day, or null: the month and
	 * every later one shut, or a day before the books start. Asked ahead of a step that the posting follows.
	 */
	async postingHold(
		day: string,
		sourceType: string,
		mayPostWhenClosed = false,
		today = istDay(new Date()),
	): Promise<`voucher_problem:${'period_locked' | 'period_closed_for_staff' | 'before_books_start'}` | null> {
		const { postOn, why } = await this.lateDayFor(day, sourceType, mayPostWhenClosed, today);
		if (why && !postOn) return `voucher_problem:${why}`;
		return (await this.beforeBooks(postOn as string)) ? 'voucher_problem:before_books_start' : null;
	}

	/** Whether a day lies before the books start: what is of it belongs in the opening balances, never in an entry. */
	async beforeBooks(day: string): Promise<boolean> {
		const booksStartOn = (await this.company.getProfile())?.booksStartOn;
		return !!booksStartOn && day < booksStartOn;
	}

	/** D5: the step beneath a voucher when something reverses it: why, on what day, and by which reversal. */
	private reversedStep(
		by: string | null,
		original: JournalVoucher,
		reversal: JournalVoucher,
		why: { reason: string } | { automatic: true },
		context: TransactionContext,
	): Promise<void> {
		return this.log(
			by,
			'voucher.reversed',
			'journalVoucher',
			original.id,
			[],
			{ ...why, date: reversal.date, reversalId: reversal.id, number: reversal.number },
			context,
		);
	}

	/** IB-3: where each planned reversal goes (core `plannedReversalDay`), on one read of the chart, locks and filings. */
	private async reversalDays(today: string): Promise<(voucher: JournalVoucher) => string | null> {
		const [chart, locks, filings] = await Promise.all([this.chart(), this.periods.list(), this.gstReturns.list()]);
		const ledgers = new Map(chart.ledgers.map((l) => [l.id, l]));
		const filedGst = filedGstMonths(filings);
		return (voucher) => {
			const lines = reversalLines(voucher);
			return plannedReversalDay({
				day: voucher.reverseOn ?? today,
				today,
				part: bookPartOf(voucher.kind, classesOf(lines, ledgers, chart.groups), voucher.source?.type),
				lines,
				ledgers,
				locks,
				filedGst,
				mayPostWhenClosed: true,
				sourceType: voucher.source?.type,
			});
		};
	}

	/**
	 * Q3 reversal dates, IB-3: undoes every voucher due by today (the timed job `voucher-reversals`), each in its own
	 * transaction and once by its key, on the day planned, or on the first open day when that day's month is locked or
	 * its return filed (the planned day stays in the words and on the entry). One the books refuse stays due and is
	 * answered with why; it never holds up the rest, and `reversalsWaiting` puts it on the worklist.
	 */
	async runDueReversals(
		today = istDay(new Date()),
		signal?: AbortSignal,
	): Promise<{ done: number; refused: { number: string; why: string }[] }> {
		const due = await this.books.dueReversals(today);
		const refused: { number: string; why: string }[] = [];
		if (!due.length) return { done: 0, refused };
		const dayOf = await this.reversalDays(today);
		let done = 0;
		for (const voucher of due) {
			if (signal?.aborted) break;
			const planned = voucher.reverseOn ?? today;
			// With no month to go to, the checks refuse the planned day and say why.
			const date = dayOf(voucher) ?? planned;
			const words = `Automatic reversal of ${voucher.number}`;
			try {
				await this.tx.withTransaction(async (context) => {
					const reversal = await this.insert(
						{
							kind: voucher.kind,
							date,
							narration: date === planned ? words : lateNarration(words, planned),
							lines: reversalLines(voucher),
							source: voucher.source,
							reversalOfId: voucher.id,
							undoes: voucher.date,
							idempotencyKey: `auto-reverse:${voucher.id}`,
							...(date === planned ? {} : { ownDate: planned }),
						},
						{ byHand: false, mayPostWhenClosed: true },
						null,
						context,
					);
					await this.books.markReversed(voucher.id, reversal.id, context);
					await this.reversedStep(null, voucher, reversal, { automatic: true }, context);
				});
				done += 1;
			} catch (error) {
				const why = error instanceof Error ? error.message : String(error);
				// Another copy, or a person, reversed it at the same moment: it is done, and nothing was posted here.
				if (why !== 'duplicate_voucher_key' && why !== 'already_reversed')
					refused.push({ number: voucher.number, why });
			}
		}
		return { done, refused };
	}

	/**
	 * IB-3: vouchers whose planned reversal day has gone by with no reversal, for the worklist: no month up to today's
	 * takes it, or the books refused it for something else (a ledger or location switched off, cash the box does not
	 * hold). The day itself is left to the timed job. Only those at locations the person may see.
	 */
	async reversalsWaiting(
		principal: AuthenticatedPrincipal | undefined,
		today = istDay(new Date()),
	): Promise<{ id: string; number: string; day: string; why: 'no_open_month' | 'refused' }[]> {
		const [due, scope] = await Promise.all([this.books.dueReversals(today), this.locations.scope(principal)]);
		const late = due.filter(
			(v) =>
				!!v.reverseOn &&
				v.reverseOn < today &&
				v.lines.every((line) => scope.all || scope.ids.includes(line.locationId)),
		);
		if (!late.length) return [];
		const dayOf = await this.reversalDays(today);
		return late.map((v) => ({
			id: v.id,
			number: v.number,
			// Only those whose planned day has gone by are left.
			day: v.reverseOn as string,
			why: dayOf(v) ? 'refused' : 'no_open_month',
		}));
	}

	async vouchers(query: {
		from: string;
		to: string;
		kinds: VoucherKind[];
		search: string;
		page: number;
		pageSize: number;
	}) {
		const result = await this.books.listVouchers(query);
		return { ...result, page: query.page, pageSize: query.pageSize };
	}

	/**
	 * V-14: the entries dated before the books start that still stand, newest first, whatever posted them; the opening
	 * balances on the books' eve are no such entry. Read only: each is reversed on its own page, or through its document.
	 */
	async vouchersBeforeBooks(query: VouchersBeforeBooksQuery): Promise<VouchersBeforeBooks> {
		const booksStartOn = (await this.company.getProfile())?.booksStartOn ?? null;
		if (!booksStartOn) return { items: [], total: 0, ...query, booksStartOn };
		const to = booksEve(booksStartOn);
		const result = await this.books.listVouchers({
			from: '0000-01-01',
			to,
			kinds: [],
			search: '',
			standingBefore: to,
			...query,
		});
		return { ...result, ...query, booksStartOn };
	}

	async voucher(id: string): Promise<VoucherDetail> {
		const voucher = await this.books.getVoucher(id);
		if (!voucher) throw new NotFoundException(accountsRefusal('voucher_not_found'));
		const versions = await this.books.versionsOf(voucher.firstVersionId ?? voucher.id);
		// D5 as drawn: an entry made from a bank statement line is named by that line's words.
		const fromLine =
			voucher.source?.type === 'bankLine' && !voucher.source.number
				? await this.bankLines?.line(voucher.source.id)
				: null;
		const way = postedByDocument(voucher) ? voucherSourceRule(voucher.source?.type)?.way : null;
		return {
			...voucher,
			source: fromLine && voucher.source ? { ...voucher.source, number: fromLine.description } : voucher.source,
			attachmentLinks: await this.attachmentLinks(voucher.attachments),
			postedByDocument: postedByDocument(voucher),
			undoWay: way ?? null,
			booksEve:
				voucher.reversedById || voucher.reversalOfId || voucher.replaced
					? null
					: await this.olderThanBooks(voucher),
			versionCount: Math.max(versions.length, 1),
			latestId: versions.find((v) => !v.supersededById && v.id !== voucher.id)?.id ?? null,
		};
	}

	/** Files kept with a document, each with a link to open it (revision 10, H6: bills and self-invoices too). */
	async attachmentLinks(
		attachments: readonly { assetId: string; name: string }[],
	): Promise<{ assetId: string; name: string; url: string | null }[]> {
		const assets = attachments.length ? await this.media.findManyByIds(attachments.map((a) => a.assetId)) : [];
		return attachments.map((attachment) => {
			const asset = assets.find((a) => a.id === attachment.assetId);
			return {
				...attachment,
				url: asset?.originalStorageKey ? this.storage.getUrl(asset.originalStorageKey) : null,
			};
		});
	}

	/**
	 * Q1: each ledger's balance on a day (debit positive), at the locations the person may see; V-18: with the lines of
	 * `without` (a year's profit voucher on its last day) left out at those locations.
	 */
	async balances(
		day: string,
		principal: AuthenticatedPrincipal | undefined,
		without: readonly JournalLine[] = [],
	): Promise<Record<string, number>> {
		const reads = await this.reads(principal);
		return withoutVoucher(await this.books.balancesAt(day, reads), without, reads);
	}

	/**
	 * The locations whose figures a person may read: where they may look, from the place guard (Works here and Can
	 * only look); outside a request, where they work. Always the two-way set, so a person with no location reads
	 * nothing (audit IB-1), and "every location" is never an empty list.
	 */
	private async reads(principal: AuthenticatedPrincipal | undefined): Promise<PlaceSet> {
		if (principal?.reach) return principal.reach.see;
		const scope = await this.locations.scope(principal);
		return scope.all ? EVERY_PLACE : { every: false, ids: [...scope.ids] };
	}

	/**
	 * Balances on a day at chosen locations (reports by location, R1), never beyond the ones the person may see; an
	 * empty choice means every location they may see, and a choice of none they may see gives no balances. Lines in
	 * `without` are left out where they fall within what is read.
	 */
	async balancesAtLocations(
		day: string,
		principal: AuthenticatedPrincipal | undefined,
		only: readonly string[],
		without: readonly JournalLine[] = [],
	): Promise<Record<string, number>> {
		if (!only.length) return this.balances(day, principal, without);
		const chosen: PlaceSet = { every: false, ids: placesIn(await this.reads(principal), only) };
		return chosen.ids.length ? withoutVoucher(await this.books.balancesAt(day, chosen), without, chosen) : {};
	}

	/**
	 * Revision 6, C3: a ledger's entries between two days, at chosen locations within those the person may see (every
	 * one they may see when none is chosen; none when the choice holds none of them), as the balances read them.
	 */
	async entries(
		ledgerId: string,
		from: string,
		to: string,
		principal: AuthenticatedPrincipal | undefined,
		only: readonly string[],
	): Promise<StatementLine[]> {
		const reads = await this.reads(principal);
		if (!only.length) return this.books.statementLines(ledgerId, from, to, reads);
		const ids = placesIn(reads, only);
		return ids.length ? this.books.statementLines(ledgerId, from, to, { every: false, ids }) : [];
	}

	/** Q2: opening, every entry with a running balance, closing; staff see only their locations. */
	async statement(
		ledgerId: string,
		query: AccountStatementQuery,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<AccountStatement> {
		const ledger = (await this.chart()).ledgers.find((l) => l.id === ledgerId);
		if (!ledger) throw new NotFoundException(accountsRefusal('ledger_not_found'));
		const reads = await this.reads(principal);
		const asked = query.locationIds;
		if (asked.some((id) => !placeIn(reads, id)))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		const locationIds: PlaceSet = asked.length ? { every: false, ids: asked } : reads;
		const [openingPaise, lines] = await Promise.all([
			this.books.balanceBefore(ledgerId, query.from, locationIds),
			this.books.statementLines(ledgerId, query.from, query.to, locationIds),
		]);
		return { ledger, from: query.from, to: query.to, openingPaise, ...ledgerStatement(openingPaise, lines) };
	}

	/** T1: every month of this financial year and the last, with each part's state and what holds a month shut. */
	async periodGrid(today = istDay(new Date())): Promise<PeriodGrid> {
		// The books year, by the company's own setting (Settings › Company, "Financial year starts in"): the month it
		// starts in is read, never written here.
		const profile = await this.company.getProfile();
		const startMonth = yearStartMonthOf(profile);
		const start = Number(financialYearOfDay(today, startMonth).from.slice(0, 4)) - 1;
		const months: string[] = [];
		for (let i = 0; i < 24; i += 1) {
			const at = startMonth - 1 + i;
			months.push(`${start + Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, '0')}`);
		}
		const [locks, filings, registrations] = await Promise.all([
			this.periods.list(),
			this.gstReturns.list(),
			this.company.listRegistrations(),
		]);
		const active = registrations.filter((registration) => registration.active);
		const approved = new Set(
			(await Promise.all(active.map(({ id }) => this.gstDrafts?.listForRegistration(id) ?? [])))
				.flat()
				.filter((draft) => draft.returnType === 'GSTR-3B' && draft.status === 'approved')
				.map((draft) => `${draft.gstRegistrationId}:${draft.month}`),
		);
		// The GSTR-3B column offers only what the server would accept today: an approved return, in order.
		const gstr3bToFile = active.flatMap((registration) =>
			months
				.filter((month) => {
					const own = filings.filter((f) => f.gstRegistrationId === registration.id);
					if (own.some((f) => f.returnType === 'GSTR-3B' && f.month === month)) return false;
					if (!approved.has(`${registration.id}:${month}`)) return false;
					return !markFiledProblem({
						returnType: 'GSTR-3B',
						month,
						today,
						booksStartMonth: profile?.booksStartOn?.slice(0, 7) ?? null,
						terms: registration.terms,
						termsOn: (m) => termsOn(registration, `${m}-01`),
						filings: own,
					});
				})
				.map((month) => ({ gstRegistrationId: registration.id, month })),
		);
		const gstr3bToTakeBack = filings
			.filter(
				(filing) =>
					filing.returnType === 'GSTR-3B' &&
					!filingHeldBy(
						filing,
						filings.filter((f) => f.gstRegistrationId === filing.gstRegistrationId),
					),
			)
			.map(({ gstRegistrationId, month }) => ({ gstRegistrationId, month }));
		// The rows still out of `locked` today because someone reopened them: who, and the day the reopening holds through.
		const reopened: { month: string; part: BookPart; byName: string; reopenedOn: string }[] = [];
		for (const lock of locks)
			if (lock.reopenedOn && today <= lock.reopenedOn && lock.state !== 'locked')
				reopened.push({
					month: lock.month,
					part: lock.part,
					byName: lock.by ? await this.nameOf(lock.by) : '',
					reopenedOn: lock.reopenedOn,
				});
		// A month reopened on an earlier day reads as locked again: the grid shows each row's state as it stands today.
		return {
			months,
			locks: locks.map((lock) => ({ ...lock, state: periodStateOf(locks, lock.month, lock.part, today) })),
			filings,
			gstr3bToFile,
			gstr3bToTakeBack,
			reopened,
			held: await this.heldMonths([...months, ...locks.map((lock) => lock.month)], filings, startMonth),
			booksStartMonth: profile?.booksStartOn?.slice(0, 7) ?? null,
		};
	}

	/**
	 * Q15: the months that don't come back, among these and every month a GST return was filed for: the parts their filed
	 * returns shut, and their year once it is closed. The facts are the ones `lockPeriods` judges a change by.
	 */
	private async heldMonths(
		months: readonly string[],
		filings: readonly GstReturnFiling[],
		startMonth: number,
	): Promise<PeriodHeld[]> {
		const years = new Map(((await this.yearCloses?.list()) ?? []).map((record) => [record.year, record]));
		const shut = filings.flatMap((filing) =>
			filedGstMonths([filing])
				.filter(({ parts }) => parts.length)
				.map(({ month, parts }) => ({ month, parts, returnType: filing.returnType, filedOn: filing.filedOn })),
		);
		return [...new Set([...months, ...shut.map(({ month }) => month)])].sort().flatMap((month) => {
			const year = financialYearOfDay(`${month}-01`, startMonth).label;
			const yearStands = yearStanding(years.get(year));
			const own = shut.filter((one) => one.month === month);
			if (!own.length && yearStands === 'open') return [];
			// Two GSTINs that filed the same return on the same day are named once.
			const returns = new Map(
				own.map(({ returnType, filedOn }) => [`${filedOn} ${returnType}`, { returnType, filedOn }]),
			);
			return [
				{
					month,
					parts: [...new Set(own.flatMap(({ parts }) => parts))],
					returns: [...returns].sort(([a], [b]) => a.localeCompare(b)).map(([, one]) => one),
					year,
					yearStanding: yearStands,
				},
			];
		});
	}

	/**
	 * T2's checks before locking a month (as drawn): cash sheets of the month still open or waiting for a manager,
	 * transfers that left in the month and are still on the way, assets in use whose depreciation for the month isn't
	 * posted (one depreciated once a year only in the books' year's last month), the month's payroll not yet posted
	 * (once payroll is in use), drafts dated in the month, reversals due in it, stock counts still open, and stock
	 * changes waiting for approval.
	 */
	async periodChecks(month: string): Promise<PeriodCheck[]> {
		const [drafts, due, counts, approvals, sheets, moving] = await Promise.all([
			this.books.listDrafts(),
			this.books.dueReversals(`${month}-31`),
			this.counts.list({ filter: 'all', page: 1, pageSize: 1 }),
			this.approvals.pendingCount(),
			this.cash?.unfinishedIn(month) ?? null,
			this.transfers?.inTransitFrom(month) ?? null,
		]);
		const [assets, runs] = await Promise.all([this.assets?.list() ?? null, this.payroll?.list() ?? null]);
		const end = `${month}-31`;
		const yearStart = yearStartMonthOf(await this.company.getProfile());
		const undepreciated = assets?.filter(
			(a) =>
				chargedByRun(a.run, month, yearStart) &&
				a.putToUseOn <= end &&
				(!a.disposedOn || a.disposedOn >= `${month}-01`) &&
				(a.depreciatedThrough ?? '') < month &&
				a.accumulatedPaise < Math.round((a.costINR - a.residualINR) * 100),
		);
		// Payroll counts from its first month: a month with no run, or one not yet posted, needs doing.
		const run = runs?.find((r) => r.month === month);
		const firstRun = runs?.map((r) => r.month).sort()[0];
		const runDone = run?.status === 'posted' || run?.status === 'paid';
		const payrollOpen = firstRun && month >= firstRun && !runDone ? 1 : 0;
		const attention = (key: PeriodCheck['key'], count: number): PeriodCheck => ({
			key,
			state: count ? 'attention' : 'ok',
			count,
		});
		return [
			sheets ? attention('cash_sheets', sheets.length) : { key: 'cash_sheets', state: 'not_in_use', count: 0 },
			moving ? attention('transfers', moving.length) : { key: 'transfers', state: 'not_in_use', count: 0 },
			undepreciated
				? attention('depreciation', undepreciated.length)
				: { key: 'depreciation', state: 'not_in_use', count: 0 },
			runs ? attention('payroll', payrollOpen) : { key: 'payroll', state: 'not_in_use', count: 0 },
			attention('drafts', drafts.filter((d) => d.date.startsWith(month)).length),
			attention('reversals', due.filter((v) => v.reverseOn?.startsWith(month)).length),
			attention('stock_counts', (counts.counts['counting'] ?? 0) + (counts.counts['review'] ?? 0)),
			attention('stock_approvals', approvals),
		];
	}

	/**
	 * Months closed or locked on Accounts › Periods and locks: each one over, and none before the books. A month that is
	 * shut is opened again whatever month it is.
	 */
	async lockByHand(
		write: PeriodLockWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<PeriodLock[]> {
		if (write.state !== 'open')
			for (const month of write.months)
				await checkDay(this.dates, 'bookPeriod.month', month, principal, { now, path: 'months' });
		return this.lockPeriods(write, principal);
	}

	/**
	 * T2: close or lock chosen months and parts with a reason; reopening is logged the same way.
	 *
	 * A-14 and the owner's rules of 23 Dec 2026 (core `lockChangeRefusal`): taking a month out of `locked`, to open or
	 * to closed for staff, is the Administrator's alone, as opening a closed one already was; a month whose GST return
	 * is filed never leaves `locked` for the sides that return shuts, not even for the Administrator; and a month the
	 * Administrator did reopen locks itself again at the end of that day (`reopenedOn`). Each row is written only
	 * while it still stands as it was judged, all rows or none, so two changes at once can't cross. The returns filed are
	 * read, and the rows and their line in the edit log saved, in the months' turns, in the step of `context` when the
	 * caller has one: an entry being posted in one of the months is in it before it shuts, or finds it shut.
	 */
	async lockPeriods(
		write: PeriodLockWrite,
		principal: AuthenticatedPrincipal | undefined,
		context?: TransactionContext,
	): Promise<PeriodLock[]> {
		const now = new Date();
		const today = istDay(now);
		const before = await this.periods.list(context);
		const administrator = await this.isSuperAdmin(principal);
		const keyOf = (lock: PeriodLock) => `${lock.month}:${lock.part}`;
		const stored = new Map(before.map((lock) => [keyOf(lock), lock]));
		// C-10: how each month's financial year stands (the company's own year), so a month of a closed year loosens
		// only after the year is reopened, and a month of a finalised year never.
		const startMonth = yearStartMonthOf(await this.company.getProfile());
		const years = new Map(((await this.yearCloses?.list()) ?? []).map((record) => [record.year, record]));
		try {
			// The caller's own step when it has one: `withTransaction` joins it.
			return await this.tx.withTransaction(async (step) => {
				await this.takeMonths(write.months, step);
				const filedGst = filedGstMonths(await this.gstReturns.list(step));
				const next = write.months.flatMap((month) =>
					write.parts.map((part): PeriodLock => {
						const from = periodStateOf(before, month, part, today);
						const year = financialYearOfDay(`${month}-01`, startMonth).label;
						const why = lockChangeRefusal({
							from,
							to: write.state,
							part,
							month,
							administrator,
							filedGst,
							year: yearStanding(years.get(year)),
						});
						if (why) throw new ForbiddenException(accountsRefusal(why, { month, part, year }));
						return {
							month,
							part,
							state: write.state,
							reason: write.reason,
							by: principal?.userId ?? null,
							at: now.toISOString(),
							reopenedOn: from === 'locked' && write.state !== 'locked' ? today : null,
						};
					}),
				);
				await this.periods.save(
					next,
					new Map(next.map((lock) => [keyOf(lock), stored.get(keyOf(lock))?.at ?? null])),
					step,
				);
				await this.log(
					principal?.userId ?? null,
					'accounts.period.lock',
					'periodLock',
					null,
					next.map((lock) => ({
						field: keyOf(lock),
						before: periodStateOf(before, lock.month, lock.part, today),
						after: lock.state,
					})),
					{ reason: write.reason },
					step,
				);
				return next;
			});
		} catch (error) {
			if (error instanceof StaleRevisionError)
				throw new ConflictException(accountsRefusal('period_lock_changed'));
			throw error;
		}
	}

	/**
	 * A-27: the months an input tax reversal for a GSTIN can't go into: its return locking purchases filed, or its
	 * purchases part locked or closed for staff (the first open month after them takes the reversal).
	 */
	async closedForInputTax(gstRegistrationId: string | null): Promise<Set<string>> {
		// One read after the other: this runs inside a count's posting transaction (MC-04).
		const filings = await this.gstReturns.list();
		const locks = await this.periods.list();
		const closed = new Set(
			locks.map((lock) => lock.month).filter((month) => periodStateOf(locks, month, 'purchases') !== 'open'),
		);
		for (const filing of filings)
			if (
				filing.gstRegistrationId === gstRegistrationId &&
				GST_RETURN_LOCKS[filing.returnType].includes('purchases')
			)
				for (const month of filingMonths(filing)) closed.add(month);
		return closed;
	}

	/**
	 * G8 Mark filed: a return filed on the GST portal, entered with its ARN. From then on that month locks for that
	 * GSTIN in the parts the return covers (GSTR-1: sales; GSTR-3B: sales and purchases). Logged with the ARN. Only for a
	 * period that is over, in order, with a filing day between its end and today (core `markFiledProblem`). A return
	 * others are worked out from (`GST_FIGURES_NEEDED`) needs its figures first: approved here, or recorded as filed
	 * outside; without them the next period would start from the wrong credit.
	 */
	async markFiled(
		write: GstReturnFilingWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<GstReturnFiling> {
		const registration = await this.company.getRegistration(write.gstRegistrationId);
		if (!registration) throw new BadRequestException(accountsRefusal('gst_registration_unknown'));
		const [filings, profile] = await Promise.all([this.gstReturns.list(), this.company.getProfile()]);
		const problem = markFiledProblem({
			returnType: write.returnType,
			month: write.month,
			today: istDay(now),
			booksStartMonth: profile?.booksStartOn?.slice(0, 7) ?? null,
			terms: registration.terms,
			termsOn: (month) => termsOn(registration, `${month}-01`),
			filings: filings.filter((f) => f.gstRegistrationId === registration.id),
		});
		if (problem) throw new BadRequestException(accountsRefusal(problem));
		// A PMT-06 is a payment, made while its month runs or after it.
		const stamp = await checkDay(this.dates, 'gstFiling.filedOn', write.filedOn, principal, {
			now,
			record: write.returnType === 'PMT-06' ? taxPaidFacts(write.month) : periodOverFacts(monthEnd(write.month)),
		});
		const figuresOf = GST_FIGURES_NEEDED.find((type) => type === write.returnType);
		if (figuresOf) {
			const draft = await this.gstDrafts?.find(registration.id, figuresOf, write.month);
			if (draft?.status !== 'approved') throw new BadRequestException(accountsRefusal('gst_return_not_approved'));
		}
		const filing = GstReturnFiling.parse({
			...write,
			months: coveredMonths(
				write.returnType,
				write.month,
				termsOn(registration, `${write.month}-01`)?.scheme ?? null,
			),
			gstin: registration.gstin,
			by: principal?.userId ?? null,
			at: now.toISOString(),
		});
		try {
			await this.tx.withTransaction(async (context) => {
				// The turn of every month it shuts: an entry being posted there is in before it, or finds it filed.
				await this.takeMonths(filingMonths(filing), context);
				await this.gstReturns.insert(filing, context);
				await this.log(
					principal?.userId ?? null,
					'accounts.gst.filed',
					'gstReturn',
					null,
					[],
					stamped(
						{ gstin: filing.gstin, returnType: filing.returnType, month: filing.month, arn: filing.arn },
						stamp,
					),
					context,
				);
			});
		} catch (error) {
			if (error instanceof Error && error.message === 'duplicate_gst_filing')
				throw new ConflictException(accountsRefusal('gst_already_filed'));
			throw error;
		}
		return filing;
	}

	/**
	 * A filing marked by mistake is taken back: an Administrator's alone, with a reason, the latest first (a later period
	 * of the return, or a return worked out from it, is taken back before it). The filing only ever shut its months by
	 * standing in the list, so without it each month is again what its own locks say. The edit log keeps the filing as it
	 * was, written in the same transaction; a second press finds nothing to take back.
	 */
	async takeBackFiling(
		write: GstReturnFilingTakeBack,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{ takenBack: true }> {
		if (!principal || !(await this.isSuperAdmin(principal)))
			throw new ForbiddenException(accountsRefusal('gst_filing_administrator_only'));
		const own = (await this.gstReturns.list()).filter((f) => f.gstRegistrationId === write.gstRegistrationId);
		const filing = own.find((f) => f.returnType === write.returnType && f.month === write.month);
		if (!filing) throw new NotFoundException(accountsRefusal('gst_filing_not_found'));
		const later = filingHeldBy(filing, own);
		if (later)
			throw new ConflictException(
				accountsRefusal('gst_filing_later_first', { returnType: later.returnType, month: later.month }),
			);
		await this.tx.withTransaction(async (context) => {
			if (!(await this.gstReturns.remove(filing, context)))
				throw new NotFoundException(accountsRefusal('gst_filing_not_found'));
			await this.log(
				principal.userId,
				'accounts.gst.filing_taken_back',
				'gstReturn',
				null,
				[
					{ field: 'arn', before: filing.arn, after: null },
					{ field: 'filedOn', before: filing.filedOn, after: null },
				],
				{
					gstin: filing.gstin,
					returnType: filing.returnType,
					month: filing.month,
					arn: filing.arn,
					markedBy: filing.by,
					markedAt: filing.at,
					acknowledgement: filing.acknowledgement,
					reason: write.reason,
				},
				context,
			);
		});
		return { takenBack: true };
	}

	/** D10: take the document, or learn who holds it. */
	async lockDocument(
		documentType: string,
		documentId: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<DocumentLock> {
		if (!principal) throw new ForbiddenException(accountsRefusal('document_lock_refused'));
		const holderName = await this.nameOf(principal.userId);
		const now = new Date();
		return this.documentLocks.acquire(
			{
				documentType,
				documentId,
				holderId: principal.userId,
				holderName,
				since: now.toISOString(),
				lastActiveAt: now.toISOString(),
			},
			new Date(now.getTime() - LOCK_IDLE_MS).toISOString(),
		);
	}

	async touchDocument(documentType: string, documentId: string, principal: AuthenticatedPrincipal | undefined) {
		if (!principal) return { held: false };
		return {
			held: await this.documentLocks.touch(documentType, documentId, principal.userId, new Date().toISOString()),
		};
	}

	async releaseDocument(documentType: string, documentId: string, principal: AuthenticatedPrincipal | undefined) {
		if (principal) await this.documentLocks.release(documentType, documentId, principal.userId);
	}

	/** A super admin takes a document over from someone who left it open (logged with both names). */
	async takeOverDocument(
		documentType: string,
		documentId: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<DocumentLock> {
		if (!principal || !(await this.isSuperAdmin(principal)))
			throw new ForbiddenException(accountsRefusal('take_over_super_admin_only'));
		const holderName = await this.nameOf(principal.userId);
		const before = await this.documentLocks.get(documentType, documentId);
		const now = new Date().toISOString();
		const taken = {
			documentType,
			documentId,
			holderId: principal.userId,
			holderName,
			since: now,
			lastActiveAt: now,
		};
		const holder = [{ field: 'holder', before: before?.holderName ?? null, after: holderName }];
		return this.tx.withTransaction(async (context) => {
			const lock = await this.documentLocks.takeOver(taken, context);
			await this.log(principal.userId, 'document.lock.take_over', documentType, documentId, holder, {}, context);
			return lock;
		});
	}

	private async log(
		actor: string | null,
		action: string,
		entityType: string,
		entityId: string | null,
		diffs: { field: string; before?: unknown; after?: unknown }[],
		metadata: Record<string, unknown> = {},
		context?: TransactionContext,
	): Promise<void> {
		await this.audit.append(this.logRow(actor, action, entityType, entityId, diffs, metadata), context);
	}

	private logRow(
		actor: string | null,
		action: string,
		entityType: string,
		entityId: string | null,
		diffs: { field: string; before?: unknown; after?: unknown }[],
		metadata: Record<string, unknown> = {},
	): AuditLog {
		return {
			id: `aud_${randomUUID()}`,
			actorUserId: actor,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType,
			entityId,
			severity: 'info',
			// The books' edit log is kept 8 years (owner, 2026-11-23).
			retentionTier: 'books',
			diffs,
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
	}
}
