import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	Body,
	ConflictException,
	Controller,
	Get,
	Header,
	Inject,
	Injectable,
	ForbiddenException,
	NotFoundException,
	Optional,
	Param,
	Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	BOOK_PARTS,
	CompanyProfile,
	FinancialYear,
	Id,
	YearCloseBankConfirm,
	YearCloseConfirm,
	YearCloseCountAccept,
	YearClosePayrollOutside,
	YearCloseStockNote,
	YearFinalise,
	YearReopenAnswer,
	YearReopenAsk,
	type ChartOfAccounts,
	type YearCloseEvent,
	type YearCloseMark,
	type JournalVoucher,
	type Location,
	type ProfitChoice,
	type ProfitPlan,
	type TaxRuleEntry,
	type YearCloseView,
} from '@saha-textile/contracts';
import {
	GATEWAY_CLEARING,
	PAYMENT_METHOD_CLEARING_ROLE,
	PROFIT_CHOICES,
	PROFIT_LEDGERS,
	addDays,
	bankYearState,
	closingLines,
	coveredMonths,
	dayBefore,
	entryTestedOn,
	kindEffects,
	financialYearSpan,
	istDay,
	payrollMonths,
	yearRefusal,
	yearBeside,
	yearStanding,
	waitsForYearBefore,
	reopenRefusal,
	reopenRequestStands,
	reopenAnswerRefusal,
	finaliseRefusal,
	closingStale,
	partnerRole,
	profitByLocation,
	profitChoiceFor,
	profitPlanLines,
	PARTNER_PAY_SET,
	partnerPayOn,
	shareProfit,
	resolveRole,
	rolesOf,
	returnsFor,
	termsOn,
	yearCloseChecks,
	yearCloseDone,
	yearCloseReady,
	type BankRepository,
	type BankStatementRepository,
	type CapitalTrail,
	type CashRepository,
	type ClosingLine,
	type CompanyRepository,
	type EmployeeRepository,
	type FixedAssetRepository,
	type GeneralLedgerRepository,
	type GstReturnRepository,
	type LocationRepository,
	type PayrollRunRepository,
	type ShareResult,
	type TransactionManagerPort,
	type TransferRepository,
	type YearCloseRecord,
	type YearCloseRepository,
	type AuditLogRepository,
	EVERY_PLACE,
	StaleRevisionError,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
	AUDIT_LOG_REPOSITORY,
	BANK_REPOSITORY,
	BANK_STATEMENT_REPOSITORY,
	CASH_REPOSITORY,
	COMPANY_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	FIXED_ASSET_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	GST_RETURN_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	TRANSACTION_MANAGER,
	TRANSFER_REPOSITORY,
	YEAR_CLOSE_REPOSITORY,
} from '../infra/tokens';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { periodOverFacts } from '../date-rules/records-books';
import { API_TAGS } from '../openapi-tags';
import { accountsRefusal } from './accounts-refusal';
import { LedgerService } from './ledger.service';
import { TdsService } from './tds.service';
import { YearEndStockService } from './year-end-stock';
import { EveryPlaceOnly } from '../locations/place.decorator';

const refuse = (code: string, params?: Record<string, string | number>) =>
	new BadRequestException(accountsRefusal(code, params));
/** The financial year's first month when the company has saved none: the contract's own default (data, not code). */
const YEAR_START_DEFAULT = CompanyProfile.shape.financialYearStartMonth.parse(undefined);
/** Clearing ledgers that should be empty at the year's end, besides everything under Suspense. */
const CLEARING_ROLES: readonly string[] = [
	'gateway_clearing',
	...Object.values(GATEWAY_CLEARING).map(({ role }) => role),
	// The clearing of a UPI, card machine or courier row with a bank of its own.
	PAYMENT_METHOD_CLEARING_ROLE,
	'upi_card_clearing',
	'cod_receivable',
];
/** Why the entries of an earlier closing, and the partners' TDS with them, were taken back. */
const POSTED_AGAIN = 'The year changed after its closing entries; posted again';

const KEEP: ProfitChoice = { option: 'keep', reserveBasis: 'percent', reserveValue: 0 };
/** What a choice posts, as a key: the reserve's figures count only for the general reserve. */
const choiceKey = (choice: ProfitChoice): string =>
	JSON.stringify(
		choice.option === 'to_general_reserve'
			? [choice.option, choice.reserveBasis, choice.reserveValue]
			: [choice.option],
	);
const NO_SHARE: ShareResult = {
	rows: [],
	bookProfitPaise: null,
	remunerationLimitPaise: null,
	remunerationDisallowedPaise: 0,
	interestDisallowedPaise: 0,
	chargesApplied: false,
	problems: [],
};
type ByLocation = Record<string, { closing: Record<string, number>; opening: Record<string, number> }>;
interface Books {
	chart: ChartOfAccounts;
	pl: string;
	locations: Location[];
	byLocation: ByLocation;
}
/** Where the owners' accounts are kept: the head office, the first active location made. */
const ownersLocation = (locations: readonly Location[]): string | null =>
	[...locations].filter((l) => l.active).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]?.id ?? null;
/** A line whose both sides are known: a posted voucher's, or one planned for the year's profit. */
type FullLine = Required<ClosingLine>;
/** The balances with lines put in (1: as a profit entry not yet posted will leave them) or taken back out (-1). */
function withLines(byLocation: ByLocation, lines: readonly FullLine[], sign: 1 | -1 = 1): ByLocation {
	const out: ByLocation = {};
	for (const [location, at] of Object.entries(byLocation)) out[location] = { ...at, closing: { ...at.closing } };
	for (const line of lines) {
		const at = out[line.locationId];
		if (at)
			at.closing[line.ledgerId] = (at.closing[line.ledgerId] ?? 0) + sign * (line.debitPaise - line.creditPaise);
	}
	return out;
}
/** The balances with a posted profit voucher taken back out, so the sharing it posted reads as it did before. */
const without = (byLocation: ByLocation, voucher: JournalVoucher | null): ByLocation =>
	voucher ? withLines(byLocation, voucher.lines, -1) : byLocation;

/**
 * Closing a financial year (accounts brief T3). Ten checks across the books; then the closing entries (every income
 * and expense ledger to nothing, the year's profit to the Profit and loss account, which sits under Reserves and
 * surplus for a company and under Capital otherwise); then the whole year locked for everyone. The accountant
 * prepares; the owner or the CA (lock the books permission) closes. Next year opens with every balance carried: the
 * books are continuous, so nothing is copied.
 */
@Injectable()
export class YearCloseService {
	constructor(
		@Inject(YEAR_CLOSE_REPOSITORY) private readonly store: YearCloseRepository,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<
			GeneralLedgerRepository,
			'balancesAt' | 'getVoucher' | 'balanceBefore' | 'statementLines' | 'vouchersOfSource'
		>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(CASH_REPOSITORY) private readonly cash: Pick<CashRepository, 'unfinishedIn'>,
		@Inject(BANK_REPOSITORY) private readonly banks: Pick<BankRepository, 'list'>,
		@Inject(BANK_STATEMENT_REPOSITORY)
		private readonly statements: Pick<BankStatementRepository, 'summary' | 'inPeriod'>,
		/** A-27, V-17: how each warehouse's year-end stock is settled. */
		@Inject(YearEndStockService)
		private readonly yearEndStock: Pick<YearEndStockService, 'evaluate' | 'workedBack'>,
		@Inject(TRANSFER_REPOSITORY) private readonly transfers: Pick<TransferRepository, 'inTransitFrom'>,
		@Inject(FIXED_ASSET_REPOSITORY) private readonly assets: Pick<FixedAssetRepository, 'list'>,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly payroll: Pick<PayrollRunRepository, 'list'>,
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'listRegistrations' | 'getProfile'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(LedgerService)
		private readonly ledger: Pick<
			LedgerService,
			| 'chart'
			| 'post'
			| 'reverseForDocument'
			| 'lockPeriods'
			| 'savedUnlessPosted'
			| 'ensureRoleLedger'
			| 'isSuperAdmin'
			| 'nameOf'
		>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		/** B13 note 5: who was employed in March, so a year with payroll but nobody on it then needs no March run. */
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'list'>,
		/** Owner lock: the law's figures the close reads (s.194T's rate and limit) as dated rule data. */
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		/** C-10: who else may lock months, so who may approve a reopening; without it (a test built by hand) nobody. */
		@Optional()
		@Inject(AccessService)
		private readonly access: Pick<AccessService, 'holdersOf'> | null = null,
		/** C-10: a reopening, its answer and the finalised mark are written to the books' edit log too. */
		@Optional()
		@Inject(AUDIT_LOG_REPOSITORY)
		private readonly audit: Pick<AuditLogRepository, 'append'> | null = null,
		/** The date rules: a year is signed off after its last day and by today. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
		/**
		 * R2-14: a firm's TDS on its partners' pay is kept as deductions with the sharing. Not optional to the API: a
		 * missing provider stops the start; a service built by hand without one keeps none.
		 */
		@Inject(TdsService) private readonly tds: Pick<TdsService, 'keepForPartners'> | null = null,
	) {}

	/** A year's days and months by the company's "Financial year starts in" (owner lock: no April in code). */
	private async span(year: string): Promise<{ from: string; to: string; months: string[] }> {
		const profile = await this.company.getProfile();
		return financialYearSpan(year, profile?.financialYearStartMonth ?? YEAR_START_DEFAULT);
	}

	private record(year: string, saved: YearCloseRecord | null): YearCloseRecord {
		return (
			saved ?? {
				year,
				accrualsConfirmedBy: null,
				accrualsConfirmedAt: null,
				suspenseNote: null,
				closingVoucherId: null,
				profitPaise: null,
				closedBy: null,
				closedAt: null,
				updatedAt: new Date(0).toISOString(),
			}
		);
	}

	/** Each location's balances at the year's end and on its eve (closing lines left out), with the chart. */
	private async readBooks(year: string): Promise<Books> {
		const fy = await this.span(year);
		const chart = await this.ledger.chart();
		let pl: string;
		try {
			pl = resolveRole(chart.ledgers, 'profit_and_loss').id;
		} catch {
			throw refuse('books_not_set_up');
		}
		const locations = await this.locations.list();
		const byLocation: ByLocation = {};
		for (const location of locations) {
			const [closing, opening] = await Promise.all([
				this.books.balancesAt(fy.to, { every: false, ids: [location.id] }),
				this.books.balancesAt(dayBefore(fy.from), { every: false, ids: [location.id] }),
			]);
			byLocation[location.id] = { closing, opening };
		}
		return { chart, pl, locations, byLocation };
	}

	/** The closing voucher the year needs now, from each location's balances (closing lines left out). */
	private wantedClosing(books: Books): { lines: ClosingLine[]; profitPaise: number } {
		return closingLines(books.chart, books.byLocation, books.pl);
	}

	/** A partner's capital through the year from their capital ledger. */
	private async capitalTrail(ledgerId: string, year: string): Promise<CapitalTrail> {
		const fy = await this.span(year);
		const [before, lines] = await Promise.all([
			this.books.balanceBefore(ledgerId, fy.from, EVERY_PLACE),
			this.books.statementLines(ledgerId, fy.from, fy.to, EVERY_PLACE),
		]);
		// Opening balances brought in are capital at the year's start, whatever day the opening entry carries.
		const opening = lines.filter((l) => l.kind === 'opening');
		return {
			openingPaise: opening.reduce((sum, l) => sum + l.creditPaise - l.debitPaise, -before),
			moves: lines
				.filter((l) => l.kind !== 'opening')
				.map((l) => ({ day: l.date, paise: l.creditPaise - l.debitPaise })),
		};
	}

	/**
	 * YC1, YC3: what the choice posts on these books (a posted sharing taken back out first), its lines by ledger for
	 * comparing with what was posted, and the roles it needs.
	 */
	private async profitPlan(
		year: string,
		choice: ProfitChoice,
		books: Books,
		profile: CompanyProfile | null,
	): Promise<{ plan: ProfitPlan; lines: FullLine[]; roles: string[]; tdsSection: TaxRuleEntry | null }> {
		const fy = await this.span(year);
		const profits = profitByLocation(books.chart, books.byLocation, books.pl);
		const profit = Object.values(profits).reduce((sum, p) => sum + p, 0);
		const owners = ownersLocation(books.locations);
		const byRole = (role: string) =>
			books.chart.ledgers.find((l) => l.active !== false && rolesOf(l).includes(role));
		const problems = new Set<string>();
		let share: ShareResult | null = null;
		let tdsSection: TaxRuleEntry | null = null;
		if ((choice.option === 'deed' || choice.option === 'ratio_only') && profile) {
			const capital: Record<string, CapitalTrail> = {};
			const ids = new Set(
				[...profile.partners, ...profile.earlierDeeds.flatMap((deed) => deed.partners)].map((p) => p.id),
			);
			for (const id of ids) {
				const ledger = byRole(partnerRole('capital', id));
				if (ledger) capital[id] = await this.capitalTrail(ledger.id, year);
				else problems.add('partner_ledgers_missing');
			}
			// s.194T's rate and limit as dated rule data, tested on the day the year's amounts are credited (its last).
			tdsSection = entryTestedOn(
				await this.templates.ruleSetEntries('RS-TDS', fy.to),
				'partner_payments',
				{ date: 'credit_or_payment', day: fy.to },
				{ kind: profile.kind, deductor: kindEffects(profile.kind).tdsDeductorClass },
			);
			share = shareProfit({
				method: choice.option,
				from: fy.from,
				to: fy.to,
				profitPaise: profit,
				book: profile,
				capital,
				partnerTds:
					tdsSection && tdsSection.limitINR !== null
						? { ratePercent: tdsSection.ratePercent, limitINR: tdsSection.limitINR }
						: null,
				// What the law allows the partners, for the year it closes (its last day).
				partnerPay: partnerPayOn(await this.templates.ruleSetEntries(PARTNER_PAY_SET), fy.to, profile.kind),
			});
			for (const problem of share.problems) problems.add(problem);
		}
		const drawings = byRole('drawings');
		const drawingsByLocation: Record<string, number> = {};
		if (choice.option === 'to_capital' && drawings)
			for (const [location, at] of Object.entries(books.byLocation))
				if (at.closing[drawings.id]) drawingsByLocation[location] = at.closing[drawings.id] as number;
		if (!owners && choice.option !== 'keep') problems.add('no_location');
		const planned = profitPlanLines({
			choice,
			profitByLocation: profits,
			ownersLocationId: owners ?? '',
			drawingsByLocation,
			share,
			partnersCapital: profile?.partnersCapital ?? 'fixed_with_current',
		});
		const capitalLedger = byRole('capital');
		const capitalNow = capitalLedger
			? -Object.values(books.byLocation).reduce((sum, at) => sum + (at.closing[capitalLedger.id] ?? 0), 0)
			: 0;
		const done = share ?? NO_SHARE;
		return {
			plan: {
				option: choice.option,
				profitPaise: profit,
				rows: done.rows,
				bookProfitPaise: done.bookProfitPaise,
				remunerationLimitPaise: done.remunerationLimitPaise,
				remunerationDisallowedPaise: done.remunerationDisallowedPaise,
				interestDisallowedPaise: done.interestDisallowedPaise,
				chargesApplied: done.chargesApplied,
				drawingsPaise: planned.drawingsPaise,
				capitalAfterPaise: choice.option.startsWith('to_capital')
					? capitalNow + profit - planned.drawingsPaise
					: null,
				reservePaise: planned.reservePaise,
				lines: planned.lines.map((line) => ({
					ledgerName: byRole(line.role)?.name ?? PROFIT_LEDGERS[line.role]?.name ?? line.role,
					debitPaise: line.debitPaise,
					creditPaise: line.creditPaise,
					narration: line.narration,
				})),
				problems: [...problems],
			},
			lines: planned.lines.map((line) => ({
				ledgerId: byRole(line.role)?.id ?? `role:${line.role}`,
				locationId: line.locationId,
				debitPaise: line.debitPaise,
				creditPaise: line.creditPaise,
				narration: line.narration,
			})),
			roles: [...new Set(planned.lines.map((line) => line.role))],
			tdsSection,
		};
	}

	/** The year's choice in force: saved, else the kind's default (a year closed before keeps the profit where it is). */
	private async choiceFor(year: string, record: YearCloseRecord, profile: CompanyProfile | null) {
		const start = Number(year.slice(0, 4));
		const before = await this.store.get(`${start - 1}-${String(start % 100).padStart(2, '0')}`);
		const kind = profile?.kind ?? 'private_limited';
		// A year whose closing entries were posted before the choice existed posted "keep".
		const saved = record.profitChoice ?? (record.closingVoucherId && !record.postedChoice ? KEEP : null);
		return { kind, choice: profitChoiceFor(kind, saved, !!before?.closedAt) };
	}

	/** The profit voucher a year posted, while it stands. */
	private async liveProfitVoucher(record: YearCloseRecord): Promise<JournalVoucher | null> {
		const voucher = record.profitVoucherId ? await this.books.getVoucher(record.profitVoucherId) : null;
		return voucher && !voucher.reversedById ? voucher : null;
	}

	private async suspensePaise(day: string): Promise<number> {
		const chart = await this.ledger.chart();
		const groups = new Map(chart.groups.map((g) => [g.id, g]));
		const underSuspense = (groupId: string): boolean => {
			const group = groups.get(groupId);
			if (!group) return false;
			return group.systemKey === 'suspense_account' || (group.parentId ? underSuspense(group.parentId) : false);
		};
		const clearing = new Set(
			chart.ledgers.filter((l) => CLEARING_ROLES.some((role) => rolesOf(l).includes(role))).map((l) => l.id),
		);
		const balances = await this.books.balancesAt(day, EVERY_PLACE);
		return chart.ledgers
			.filter((l) => underSuspense(l.groupId) || clearing.has(l.id))
			.reduce((sum, l) => sum + Math.abs(balances[l.id] ?? 0), 0);
	}

	/** T3: the year's checks, how many are done, and whether the closing entries or the close may go ahead. */
	async view(year: string, now = new Date()): Promise<YearCloseView> {
		const fy = await this.span(year);
		const record = this.record(year, await this.store.get(year));
		const march = fy.months[11] as string;
		const [sheets, moving, banks, summary, assets, runs, registrations, filed, books, suspense, staff] =
			await Promise.all([
				Promise.all(fy.months.map((m) => this.cash.unfinishedIn(m))),
				Promise.all(fy.months.map((m) => this.transfers.inTransitFrom(m))),
				this.banks.list(),
				this.statements.summary(),
				this.assets.list(),
				this.payroll.list(),
				this.company.listRegistrations(),
				this.filings.list(),
				this.readBooks(year),
				this.suspensePaise(fy.to),
				this.employees.list(),
			]);
		const wanted = this.wantedClosing(books);
		const profile = await this.company.getProfile();
		const { kind, choice } = await this.choiceFor(year, record, profile);
		const liveProfit = await this.liveProfitVoucher(record);
		const planned = await this.profitPlan(
			year,
			choice,
			{ ...books, byLocation: without(books.byLocation, liveProfit) },
			profile,
		);
		// V-15, B-07: each account reconciled by its statement, or its year-end balance confirmed; one switched off with
		// nothing in it is left out.
		const bankRows: YearCloseView['banks'] = [];
		for (const bank of banks) {
			const booksPaise = Object.values(books.byLocation).reduce(
				(sum, at) => sum + (at.closing[bank.ledgerId] ?? 0),
				0,
			);
			const confirmedPaise = record.bankBalances?.[bank.id]?.paise ?? null;
			const lastStatementOn = summary[bank.id]?.lastDate ?? null;
			// The year's lines are read only where they decide it: a statement reaching the year's end, or a confirmation.
			const lines =
				(lastStatementOn ?? '') >= fy.to || confirmedPaise !== null
					? await this.statements.inPeriod(bank.id, fy.from, fy.to)
					: [];
			const state = bankYearState({
				active: bank.active !== false,
				booksPaise,
				lastStatementOn,
				lines,
				yearEnd: fy.to,
				confirmedPaise,
			});
			bankRows.push({ bankAccountId: bank.id, name: bank.shortName, state, booksPaise, confirmedPaise });
		}
		const counted = bankRows.filter((b) => b.state !== 'left_out');
		// A-27, V-17: each warehouse's year-end stock (every count read, not only the first page).
		const warehouses = books.locations.filter((l) => l.active && l.warehouse);
		const stock = warehouses.length
			? await this.yearEndStock.evaluate(
					fy,
					warehouses.map((l) => ({ id: l.id, name: l.name })),
					record,
				)
			: null;
		const needed: string[] = [];
		for (const reg of registrations.filter((r) => r.active !== false)) {
			for (const month of fy.months) {
				const terms = termsOn(reg, `${month}-01`);
				if (!terms) continue;
				// The returns each kind files (G1–G3): IFF is optional and PMT-06 a payment, so neither is counted.
				for (const type of returnsFor(terms.kind, terms.scheme)) {
					if (type === 'IFF' || type === 'PMT-06') continue;
					// A quarterly return is filed for its quarter, named by the quarter's last month (the GST module's periods).
					const period = coveredMonths(type, month, terms.scheme);
					if (period.length && period[period.length - 1] !== month) continue;
					needed.push(`${reg.id}:${type}:${month}`);
				}
			}
		}
		const filedKeys = new Set(filed.map((f) => `${f.gstRegistrationId}:${f.returnType}:${f.month}`));
		// C-19 (second-pass review): every month someone was on the rolls needs its payroll posted (B13 note 5: no one
		// on them, no run), from the books start; a month the owner paid outside the app carries their logged mark.
		const booksFrom = profile?.booksStartOn?.slice(0, 7) ?? (fy.months[0] as string);
		const outside = record.payrollOutside ?? {};
		const payroll = payrollMonths(
			fy.months.filter((month) => month >= booksFrom),
			staff,
		).map((month) => {
			const posted = runs.some((r) => r.month === month && (r.status === 'posted' || r.status === 'paid'));
			const mark = outside[month] ?? null;
			return {
				month,
				state: posted ? ('posted' as const) : mark ? ('outside' as const) : ('open' as const),
				outside: mark,
			};
		});
		let closing: 'none' | 'posted' | 'stale' = 'none';
		if (record.closingVoucherId) {
			const voucher = await this.books.getVoucher(record.closingVoucherId);
			// An open year's closing is out of date too when the choice, or what it shares, has changed since.
			const moved =
				!record.closedAt &&
				((record.postedChoice ?? choiceKey(KEEP)) !== choiceKey(choice) ||
					closingStale(liveProfit?.lines ?? [], planned.lines));
			// C-10: a reopening leaves the closing entries out of date whatever the figures say, here and in the year after.
			const reopened = !!record.closingStaleSince || !!record.openingChanged;
			closing =
				voucher && !voucher.reversedById && !closingStale(voucher.lines, wanted.lines) && !moved && !reopened
					? 'posted'
					: 'stale';
		}
		const standing = yearStanding(record);
		const request = record.reopenRequest ?? null;
		const laterYear = standing === 'closed' ? await this.laterClosed(year) : null;
		const waitsFor = record.closedAt ? null : await this.waitsFor(year, profile);
		const checks = yearCloseChecks({
			cashOpen: sheets.flat().length,
			banks: counted.length
				? { total: counted.length, reconciled: counted.filter((b) => b.state !== 'open').length }
				: null,
			// SC2, A-27: every warehouse settled; counts around the year's end still open hold it too.
			stockCount: stock && { posted: stock.posted, open: stock.open, uncounted: stock.unsettled },
			transfersOpen: moving.flat().length,
			depreciationDue: assets.filter(
				(a) =>
					a.putToUseOn <= fy.to &&
					(!a.disposedOn || a.disposedOn >= `${march}-01`) &&
					(a.depreciatedThrough ?? '') < march &&
					a.accumulatedPaise < Math.round((a.costINR - a.residualINR) * 100),
			).length,
			payrollOpen: payroll.length ? payroll.filter((p) => p.state === 'open').length : null,
			gst: needed.length ? { needed: needed.length, filed: needed.filter((k) => filedKeys.has(k)).length } : null,
			suspensePaise: suspense,
			suspenseCarried: !!record.suspenseNote,
			accrualsConfirmed: !!record.accrualsConfirmedAt,
			closing,
		});
		return {
			year,
			revision: record.revision ?? 0,
			from: fy.from,
			to: fy.to,
			kind,
			profitChoice: choice,
			profitChoices: [...PROFIT_CHOICES[kind]],
			profitPlan: planned.plan,
			profitVoucherId: liveProfit?.id ?? null,
			checks,
			done: yearCloseDone(checks),
			canPostClosing: !record.closedAt && closing !== 'posted' && yearCloseReady(checks, 'closing_entries'),
			canClose: !record.closedAt && !waitsFor && yearCloseReady(checks, 'close'),
			closingVoucherId: record.closingVoucherId,
			profitPaise: record.profitPaise,
			suspenseNote: record.suspenseNote,
			accrualsConfirmedAt: record.accrualsConfirmedAt,
			closedAt: record.closedAt,
			closedBy: record.closedBy,
			banks: bankRows,
			stock: stock?.stock ?? null,
			payroll,
			finalised: record.finalised ?? null,
			reopenRequest: reopenRequestStands(request, istDay(now)) ? request : null,
			history: await this.historyOf(record),
			reopenBlocked: reopenRefusal({ standing, laterClosed: laterYear }),
			laterYear,
			lockHolders: standing === 'closed' ? await this.lockHolders() : [],
			closingOutOfDate: !!record.closingStaleSince,
			openingChanged: record.openingChanged ?? null,
			waitsForYear: waitsFor,
		};
	}

	/** C-10: the earliest later year that is closed: it took its opening from this one, so it is reopened first. */
	private async laterClosed(year: string): Promise<string | null> {
		const later = (await this.store.list()).filter((other) => other.year > year && other.closedAt);
		return later.map((other) => other.year).sort()[0] ?? null;
	}

	/** DT-06: the year before, when this year's close must wait for it (inside the books and not closed). */
	private async waitsFor(year: string, profile: CompanyProfile | null): Promise<string | null> {
		const before = yearBeside(year, -1);
		const waits = waitsForYearBefore({
			previousYearEnd: (await this.span(before)).to,
			booksStartOn: profile?.booksStartOn ?? null,
			previousStanding: yearStanding(await this.store.get(before)),
		});
		return waits ? before : null;
	}

	/**
	 * C-10: the year's history as kept. A year closed before the history existed has its one close, read from the
	 * record's own closed day and person.
	 */
	private async historyOf(record: YearCloseRecord): Promise<YearCloseEvent[]> {
		if (record.history?.length || !record.closedAt) return record.history ?? [];
		return [
			this.event('closed', {
				by: record.closedBy,
				byName: record.closedBy ? await this.ledger.nameOf(record.closedBy) : '',
				at: record.closedAt,
			}),
		];
	}

	private event(
		kind: YearCloseEvent['kind'],
		fields: Pick<YearCloseEvent, 'by' | 'byName' | 'at'> & Partial<YearCloseEvent>,
	): YearCloseEvent {
		return { reason: null, askedByName: null, alone: false, basis: null, on: null, ...fields, kind };
	}

	/** C-10: the people who may lock months (active accounts), each with the name the books show. */
	private async lockHolders(): Promise<{ userId: string; name: string }[]> {
		const holders = (await this.access?.holdersOf('accounts.lock')) ?? [];
		const named: { userId: string; name: string }[] = [];
		for (const holder of holders)
			named.push({ userId: holder.userId, name: await this.ledger.nameOf(holder.userId) });
		return named;
	}

	/** C-10: a step on the year written to the books' edit log (kept with the books). */
	private async log(
		by: string | null,
		action: string,
		year: string,
		metadata: Record<string, unknown>,
		context?: TransactionContext,
	): Promise<void> {
		await this.audit?.append(
			{
				id: `aud_${randomUUID()}`,
				actorUserId: by,
				targetUserId: null,
				audience: 'admin',
				action,
				entityType: 'yearClose',
				entityId: year,
				severity: 'info',
				retentionTier: 'books',
				diffs: [],
				metadata,
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: new Date().toISOString(),
			},
			context,
		);
	}

	/**
	 * C-10 (owner, 23 Dec 2026): ask to reopen the latest closed year, with a reason. The Administrator asks. When
	 * someone else who may lock months is active, the request waits for one of them (never the asker) to approve or
	 * refuse, and lapses after the days the dated rule data gives (RS-YEARS `year_reopen_request_days` in force on the
	 * day asked; with none in force it waits until answered). When nobody else may, the Administrator reopens alone,
	 * the reason kept. A finalised year, a year that is not closed, and a year with a later closed year are refused.
	 * Claimed: the record is saved only while it still stands as read, so two requests at once make one.
	 */
	async askReopen(
		year: string,
		write: YearReopenAsk,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<YearCloseView> {
		if (!principal || !(await this.ledger.isSuperAdmin(principal)))
			throw new ForbiddenException(accountsRefusal('year_reopen_administrator_only'));
		const today = istDay(now);
		const record = this.record(year, await this.store.get(year));
		const laterYear = await this.laterClosed(year);
		const why = reopenRefusal({ standing: yearStanding(record), laterClosed: laterYear });
		if (why) throw refuse(why, laterYear ? { year: laterYear } : undefined);
		const others = (await this.lockHolders()).filter((holder) => holder.userId !== principal.userId);
		const waiting = reopenRequestStands(record.reopenRequest, today);
		if (waiting && others.length) throw new ConflictException(accountsRefusal('year_reopen_already_asked'));
		const byName = await this.ledger.nameOf(principal.userId);
		const history = await this.historyOf(record);
		// A request nobody answered in time leaves its own line before the next one is asked.
		if (record.reopenRequest && !waiting)
			history.push(
				this.event('reopen_lapsed', {
					by: null,
					byName: '',
					at: now.toISOString(),
					reason: record.reopenRequest.reason,
					askedByName: record.reopenRequest.askedByName,
				}),
			);
		const asked = this.event('reopen_asked', {
			by: principal.userId,
			byName,
			at: now.toISOString(),
			reason: write.reason,
		});
		if (!others.length) {
			await this.reopen(
				{ ...record, history: [...history, asked] },
				{ by: principal.userId, byName, askedByName: byName, reason: write.reason, alone: true },
				now,
			);
			return this.view(year, now);
		}
		const days = entryTestedOn(await this.templates.ruleSetEntries('RS-YEARS', today), 'year_reopen_request_days', {
			date: 'document_date',
			day: today,
		})?.days;
		const request = {
			id: `yrr_${randomUUID()}`,
			reason: write.reason,
			askedBy: principal.userId,
			askedByName: byName,
			askedAt: now.toISOString(),
			lapsesOn: days ? addDays(today, days) : null,
		};
		const asking = {
			...record,
			reopenRequest: request,
			history: [...history, asked],
			updatedAt: now.toISOString(),
		};
		const said = { reason: write.reason, lapsesOn: request.lapsesOn };
		await this.saveWithLine(asking, principal.userId, 'accounts.year.reopen_asked', said);
		return this.view(year, now);
	}

	/**
	 * C-10: the second person's answer. Someone else who may lock months (the route asks `accounts.lock`), never the
	 * asker, answers the request they read, while it stands. Approved: the year is reopened. Refused: the request is
	 * closed with the reason. Either way the record is saved only while it still stands as read.
	 */
	async answerReopen(
		year: string,
		write: YearReopenAnswer,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<YearCloseView> {
		const record = this.record(year, await this.store.get(year));
		const why =
			reopenAnswerRefusal({
				request: record.reopenRequest,
				requestId: write.requestId,
				answeredBy: principal?.userId ?? null,
				today: istDay(now),
			}) ?? reopenRefusal({ standing: yearStanding(record), laterClosed: await this.laterClosed(year) });
		if (why === 'year_reopen_not_the_asker') throw new ForbiddenException(accountsRefusal(why));
		if (why) throw refuse(why);
		// An answer by nobody is refused above, so there is always a person here.
		const by = (principal as AuthenticatedPrincipal).userId;
		const byName = await this.ledger.nameOf(by);
		const request = record.reopenRequest as NonNullable<YearCloseRecord['reopenRequest']>;
		if (write.approve) {
			await this.reopen(
				record,
				{ by, byName, askedByName: request.askedByName, reason: request.reason, alone: false },
				now,
			);
			return this.view(year, now);
		}
		const refused = {
			...record,
			reopenRequest: null,
			history: [
				...(await this.historyOf(record)),
				this.event('reopen_refused', {
					by,
					byName,
					at: now.toISOString(),
					reason: write.reason,
					askedByName: request.askedByName,
				}),
			],
			updatedAt: now.toISOString(),
		};
		const said = { reason: write.reason, requestId: request.id };
		await this.saveWithLine(refused, by, 'accounts.year.reopen_refused', said);
		return this.view(year, now);
	}

	/**
	 * C-10: the year reopened, in one transaction. Its record is saved as open only while it still stands as read (a
	 * second approval, or a close at the same moment, is refused with `year_close_changed`); its closing entries are
	 * marked out of date, so they are posted again before it can close again; and the year after, when it has a
	 * record, is told its opening figures changed. The year's months stay locked: each follows the month rule from
	 * here (the Administrator opens the one needed, and it locks itself again at the end of that day).
	 */
	private async reopen(
		record: YearCloseRecord,
		answer: { by: string; byName: string; askedByName: string; reason: string; alone: boolean },
		now: Date,
	): Promise<void> {
		const at = now.toISOString();
		const next = yearBeside(record.year, 1);
		const history = await this.historyOf(record);
		await this.transactions.withTransaction(async (context) => {
			await this.saveRecord(
				{
					...record,
					closedAt: null,
					closedBy: null,
					reopenRequest: null,
					closingStaleSince: record.closingVoucherId ? at : null,
					history: [
						...history,
						this.event('reopened', {
							by: answer.by,
							byName: answer.byName,
							at,
							reason: answer.reason,
							askedByName: answer.askedByName,
							alone: answer.alone,
						}),
					],
					updatedAt: at,
				},
				context,
			);
			const after = await this.store.get(next, context);
			if (after)
				await this.saveRecord({ ...after, openingChanged: { year: record.year, at }, updatedAt: at }, context);
			await this.log(
				answer.by,
				'accounts.year.reopened',
				record.year,
				{ reason: answer.reason, askedBy: answer.askedByName, alone: answer.alone },
				context,
			);
		});
	}

	/**
	 * C-10 (owner, 23 Dec 2026): the Administrator marks a closed year finalised, naming which of the three it rests
	 * on (accounts approved, audited, income-tax return filed), that paper's day and its reference. From then on the
	 * year never reopens and none of its months loosens (core `lockChangeRefusal`); a correction goes only as a
	 * prior-period entry in the open year. Set once, while the record still stands as read.
	 */
	async finalise(
		year: string,
		write: YearFinalise,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<YearCloseView> {
		if (!principal || !(await this.ledger.isSuperAdmin(principal)))
			throw new ForbiddenException(accountsRefusal('year_finalise_administrator_only'));
		const record = this.record(year, await this.store.get(year));
		const why = finaliseRefusal({ standing: yearStanding(record) });
		if (why) throw refuse(why);
		await checkDay(this.dates, 'yearClose.finalisedOn', write.on, principal, {
			now,
			record: periodOverFacts((await this.span(year)).to),
			path: 'on',
		});
		const byName = await this.ledger.nameOf(principal.userId);
		const at = now.toISOString();
		const waiting = reopenRequestStands(record.reopenRequest, istDay(now)) ? record.reopenRequest : null;
		const finalised = {
			...record,
			finalised: { ...write, by: principal.userId, byName, at },
			// A request still waiting is closed by the mark: a finalised year never reopens.
			reopenRequest: null,
			history: [
				...(await this.historyOf(record)),
				...(waiting
					? [
							this.event('reopen_refused', {
								by: principal.userId,
								byName,
								at,
								reason: 'The year was marked finalised',
								askedByName: waiting.askedByName,
							}),
						]
					: []),
				this.event('finalised', {
					by: principal.userId,
					byName,
					at,
					reason: write.reference,
					basis: write.basis,
					on: write.on,
				}),
			],
			updatedAt: at,
		};
		await this.saveWithLine(finalised, principal.userId, 'accounts.year.finalised', { ...write });
		return this.view(year, now);
	}

	/** DT-06: a year is worked on only once it is over and only when it lies inside the books. */
	private async mayWork(year: string, now: Date): Promise<void> {
		const profile = await this.company.getProfile();
		const { to } = financialYearSpan(year, profile?.financialYearStartMonth ?? YEAR_START_DEFAULT);
		const why = yearRefusal(to, profile?.booksStartOn ?? null, istDay(now));
		if (why) throw refuse(why);
	}

	/** A mark kept on the year-close record: why, who (their name as the books show it) and when. */
	private async mark(
		reason: string,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<YearCloseMark> {
		const by = principal?.userId ?? null;
		return { reason, by, byName: by ? await this.ledger.nameOf(by) : '', at: now.toISOString() };
	}

	/** Saves a change to an open year's record (a closed year is reopened first, C-10). */
	private async change(
		year: string,
		now: Date,
		next: (record: YearCloseRecord) => Promise<Partial<YearCloseRecord>>,
	): Promise<YearCloseView> {
		await this.mayWork(year, now);
		const record = this.record(year, await this.store.get(year));
		if (record.closedAt) throw refuse('year_closed');
		await this.saveRecord({ ...record, ...(await next(record)), updatedAt: now.toISOString() });
		return this.view(year);
	}

	/**
	 * A-27: the owner's (or a super admin's) note that a warehouse, or every warehouse, was not physically counted, with
	 * the reason; the statements' notes carry it. Null takes it back.
	 */
	async stockNotCounted(
		year: string,
		write: YearCloseStockNote,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<YearCloseView> {
		if (!(await this.ledger.isSuperAdmin(principal)))
			throw new ForbiddenException(accountsRefusal('stock_not_counted_super_admin_only'));
		const key = write.locationId ?? '*';
		return this.change(year, now, async (record) => {
			const { [key]: _old, ...others } = record.stockNotCounted ?? {};
			return {
				stockNotCounted:
					write.reason === null
						? others
						: { ...others, [key]: await this.mark(write.reason, principal, now) },
			};
		});
	}

	/** A-27: a full count further from the year's end than the distance, accepted for the year with a reason. */
	async acceptCount(
		year: string,
		countId: string,
		write: YearCloseCountAccept,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<YearCloseView> {
		const view = await this.view(year);
		if (write.reason !== null && !view.stock?.farCounts.some((c) => c.countId === countId))
			throw refuse('year_end_count_not_far');
		return this.change(year, now, async (record) => {
			const { [countId]: _old, ...others } = record.stockCountsAccepted ?? {};
			return {
				stockCountsAccepted:
					write.reason === null
						? others
						: { ...others, [countId]: await this.mark(write.reason, principal, now) },
			};
		});
	}

	/** C-19: months the owner paid the staff outside the app, marked with the reason; null takes the marks back. */
	async payrollOutside(
		year: string,
		write: YearClosePayrollOutside,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<YearCloseView> {
		const { months } = await this.span(year);
		if (write.months.some((month) => !months.includes(month))) throw refuse('payroll_month_outside_year');
		const mark = write.reason === null ? null : await this.mark(write.reason, principal, now);
		return this.change(year, now, async (record) => {
			const marks = { ...(record.payrollOutside ?? {}) };
			for (const month of write.months)
				if (mark) marks[month] = mark;
				else delete marks[month];
			return { payrollOutside: marks };
		});
	}

	/** A-27 (SA 501): a count's lines worked to the year's last day. */
	async countLines(year: string, countId: string) {
		return this.yearEndStock.workedBack(await this.span(year), countId);
	}

	/**
	 * V-15: a bank account's balance on the year's last day as its statement or the bank's confirmation shows it, for an
	 * account with no statement lines to reconcile (idle, a fixed deposit, an unused overdraft); null takes it back.
	 */
	async confirmBank(
		year: string,
		bankAccountId: string,
		write: YearCloseBankConfirm,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<YearCloseView> {
		await this.mayWork(year, now);
		const record = this.record(year, await this.store.get(year));
		if (record.closedAt) throw refuse('year_closed');
		if (!(await this.banks.list()).some((b) => b.id === bankAccountId))
			throw new NotFoundException(accountsRefusal('bank_account_not_found'));
		const { [bankAccountId]: _old, ...others } = record.bankBalances ?? {};
		await this.saveRecord({
			...record,
			bankBalances:
				write.statementBalanceINR === null
					? others
					: {
							...others,
							[bankAccountId]: {
								paise: Math.round(write.statementBalanceINR * 100),
								by: principal?.userId ?? null,
								at: now.toISOString(),
							},
						},
			updatedAt: now.toISOString(),
		});
		return this.view(year);
	}

	/**
	 * Accruals and prepaid expenses confirmed as entered, what is left in suspense carried with a note, and where the
	 * profit goes, over the year as the page read it.
	 */
	async confirm(
		year: string,
		write: YearCloseConfirm,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<YearCloseView> {
		await this.mayWork(year, now);
		const record = this.record(year, await this.store.get(year));
		if (record.closedAt) throw refuse('year_closed');
		if ((record.revision ?? 0) !== write.revision)
			throw new ConflictException(accountsRefusal('year_close_changed'));
		if (write.profitChoice) {
			const kind = (await this.company.getProfile())?.kind ?? 'private_limited';
			if (!PROFIT_CHOICES[kind].includes(write.profitChoice.option)) throw refuse('profit_choice_not_offered');
		}
		await this.saveRecord({
			...record,
			...(write.profitChoice ? { profitChoice: write.profitChoice } : {}),
			...(write.accruals
				? { accrualsConfirmedBy: principal?.userId ?? null, accrualsConfirmedAt: now.toISOString() }
				: {}),
			...(write.suspenseNote !== null ? { suspenseNote: write.suspenseNote || null } : {}),
			updatedAt: now.toISOString(),
		});
		return this.view(year);
	}

	/**
	 * T3 Post the closing entries, dated the year's last day, with where the profit goes (YC1, YC3) posted first as a
	 * voucher of its own; out-of-date ones are reversed and both posted again.
	 *
	 * NB-30 (audit, 23 Dec 2026): one claim and one transaction, so the year's profit can never be posted twice.
	 * 1. The step is claimed: the record is saved with the next `closingRun` while its revision is still the one read.
	 *    A second person pressing at the same moment is refused (`year_close_changed`) before anything is posted.
	 * 2. Every profit or closing entry of the year that still stands is found by its source, not by the ids the record
	 *    remembers, so an entry an earlier half-finished run left behind is caught too.
	 * 3. In one transaction those are turned round (linked reversals), the profit entry and the closing entry are
	 *    posted under keys made from the year and the run, a firm's TDS on its partners' pay is kept as deductions
	 *    (R2-14), and the record is saved. A failure anywhere leaves the books, the deductions and the record exactly
	 *    as they were; the same run sent again posts nothing new.
	 */
	async postClosing(year: string, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		await this.mayWork(year, now);
		const view = await this.view(year);
		if (!view.canPostClosing) throw refuse('year_close_checks_open');
		const by = principal?.userId ?? null;
		const standing = await this.standingEntries(year);
		// Turning posted closing entries round stays the Administrator's, as a reversal on the voucher page is.
		if (standing.length && !(await this.ledger.isSuperAdmin(principal)))
			throw new ForbiddenException(accountsRefusal('reverse_super_admin_only'));
		const read = this.record(year, await this.store.get(year));
		const record = await this.saveRecord({
			...read,
			closingRun: (read.closingRun ?? 0) + 1,
			updatedAt: now.toISOString(),
		});
		const run = record.closingRun as number;
		const fy = await this.span(year);
		const priorOpen = yearStanding(await this.store.get(yearBeside(year, -1))) === 'open';
		// The books as they read with the standing profit entries taken back out (closing lines never count).
		const books = await this.readBooks(year);
		const before: Books = {
			...books,
			byLocation: standing
				.filter((voucher) => voucher.source?.type === 'profitShare')
				.reduce((at, voucher) => without(at, voucher), books.byLocation),
		};
		const profile = await this.company.getProfile();
		const planned = await this.profitPlan(year, view.profitChoice, before, profile);
		const pans = new Map(profile?.partners.map((partner) => [partner.id, partner.pan]));
		if (!planned.lines.length && !this.wantedClosing(before).lines.length) throw refuse('year_close_nothing');
		if (planned.plan.problems.length) throw refuse(`profit_plan_${planned.plan.problems[0]}`);
		const ids = new Map<string, string>();
		for (const role of planned.roles) {
			const found = before.chart.ledgers.find((l) => l.active !== false && rolesOf(l).includes(role));
			const made = PROFIT_LEDGERS[role];
			if (found) ids.set(role, found.id);
			else if (made) ids.set(role, await this.ledger.ensureRoleLedger(role, made.name, made.groupKey, by));
			else throw refuse('profit_plan_ledger_missing');
		}
		const roleOf = new Map([...ids].map(([role, id]) => [`role:${role}`, id]));
		const profitLines: FullLine[] = planned.lines.map((line) => ({
			...line,
			ledgerId: roleOf.get(line.ledgerId) ?? line.ledgerId,
		}));
		// The closing entry is worked out on the books as the profit entry will leave them.
		const wanted = this.wantedClosing({ ...before, byLocation: withLines(before.byLocation, profitLines) });
		const asPosting = (lines: readonly ClosingLine[]) =>
			lines.map(({ ledgerId, ...amounts }) => ({ ledger: { id: ledgerId }, ...amounts }));
		await this.transactions.withTransaction(async (context) => {
			for (const old of standing)
				await this.ledger.reverseForDocument(
					old.id,
					{
						date: fy.to,
						reason: POSTED_AGAIN,
						idempotencyKey: `yearCloseUndo:${old.id}`,
					},
					context,
					by,
					!!principal?.permissions.includes('accounts.lock'),
					// C-10: the year's own closing step is not held by its months' locks (the year itself is open).
					{ yearEndStep: true },
				);
			const profit = profitLines.length
				? await this.ledger.post(
						{
							kind: 'journal',
							date: fy.to,
							// Audit 2 B17.1: a year of loss says so.
							narration: `Where the ${planned.plan.profitPaise < 0 ? 'loss' : 'profit'} of ${year} goes`,
							source: { type: 'profitShare', id: year, number: null },
							idempotencyKey: `profitShare:${year}:${run}`,
							lines: asPosting(profitLines),
							late: 'never',
							yearEndAdjustment: true,
						},
						context,
						by,
					)
				: null;
			await this.tds?.keepForPartners(
				{
					year,
					run,
					day: fy.to,
					section: planned.tdsSection,
					partners: planned.plan.rows
						.filter((row) => row.tdsPaise > 0)
						.map((row) => ({
							id: row.partnerId,
							name: row.name,
							pan: pans.get(row.partnerId) ?? '',
							baseINR: (row.interestPaise + row.remunerationPaise) / 100,
							amountINR: row.tdsPaise / 100,
						})),
				},
				{ reason: POSTED_AGAIN, at: now.toISOString(), by },
				context,
			);
			const closing = await this.ledger.post(
				{
					kind: 'journal',
					date: fy.to,
					narration: `Closing entries for ${year}`,
					source: { type: 'yearClose', id: year, number: null },
					idempotencyKey: `yearClose:${year}:${run}`,
					lines: asPosting(wanted.lines),
					late: 'never',
					// C-10: dated the year's last day by rule; a month locked before the close (or left locked by a
					// reopened year) does not refuse the year's own closing entries.
					yearEndAdjustment: true,
				},
				context,
				by,
			);
			await this.saveRecord(
				{
					...record,
					closingVoucherId: closing.id,
					profitVoucherId: profit?.id ?? null,
					postedChoice: choiceKey(view.profitChoice),
					profitPaise: planned.plan.profitPaise,
					// C-10: posted again since the reopening. The year before's reopening is answered only once that
					// year is closed again (until then its figures may still move).
					closingStaleSince: null,
					openingChanged: priorOpen ? (record.openingChanged ?? null) : null,
					updatedAt: now.toISOString(),
				},
				context,
			);
		});
		return this.view(year);
	}

	/**
	 * NB-30: the profit and closing entries of a year that still stand in the books: found by their source, neither
	 * reversed nor themselves a reversal. More than one of a kind is what an unfinished earlier run left behind;
	 * "Post closing entries" turns every one of them round.
	 */
	private async standingEntries(year: string): Promise<JournalVoucher[]> {
		const posted = [
			...(await this.books.vouchersOfSource('profitShare', year)),
			...(await this.books.vouchersOfSource('yearClose', year)),
		];
		return posted.filter((voucher) => !voucher.reversedById && !voucher.reversalOfId);
	}

	/** The year's record and its line in the edit log, both or neither. */
	private async saveWithLine(
		record: YearCloseRecord,
		by: string,
		action: string,
		said: Record<string, unknown>,
	): Promise<void> {
		await this.transactions.withTransaction(async (context) => {
			await this.saveRecord(record, context);
			await this.log(by, action, record.year, said, context);
		});
	}

	/** Saves the year's record as its next revision; a record someone else saved meanwhile is refused (NB-30). */
	private async saveRecord(record: YearCloseRecord, context?: TransactionContext): Promise<YearCloseRecord> {
		try {
			return await this.store.save(record, context);
		} catch (error) {
			if (error instanceof StaleRevisionError) throw new ConflictException(accountsRefusal('year_close_changed'));
			throw error;
		}
	}

	/**
	 * T3 Close and lock the year: every month, every part, locked for everyone.
	 *
	 * DT-06: years close in order: the year before, when it lies inside the books, is closed first (this year's
	 * opening is its closing). C-10: the close is a claimed step. The record is read once; the months are locked
	 * (locking again changes nothing); and the record is saved as closed only while it is still the revision read, so
	 * of two closes at the same moment one is refused (`year_close_changed`) and the history gets one line.
	 *
	 * The ten checks are too much work for a transaction, so they are judged first, and the locks, the record and its
	 * line in the edit log are then saved in one step, only while no entry came into the year's months since: else the
	 * checks are judged again. After a few times it is refused, and the page shows the checks as they now stand.
	 */
	async close(year: string, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		await this.mayWork(year, now);
		const by = principal?.userId ?? null;
		const { months } = await this.span(year);
		const closed = await this.ledger.savedUnlessPosted(months, async () => {
			const record = this.record(year, await this.store.get(year));
			const view = await this.view(year, now);
			if (record.closedAt || view.closedAt) throw refuse('year_closed');
			if (view.waitsForYear) throw refuse('year_before_not_closed', { year: view.waitsForYear });
			if (!view.canClose) throw refuse('year_close_checks_open');
			const next: YearCloseRecord = {
				...record,
				// A-27: how each warehouse's stock was settled, as the statements' notes will say it.
				...(view.stock ? { stockBasis: view.stock.locations } : {}),
				closedBy: by,
				closedAt: now.toISOString(),
				history: [
					...(await this.historyOf(record)),
					this.event('closed', { by, byName: by ? await this.ledger.nameOf(by) : '', at: now.toISOString() }),
				],
				updatedAt: now.toISOString(),
			};
			return async (context) => {
				await this.ledger.lockPeriods(
					{ months, parts: [...BOOK_PARTS], state: 'locked', reason: `Year ${year} closed` },
					principal,
					context,
				);
				await this.saveRecord(next, context);
				await this.log(by, 'accounts.year.closed', year, {}, context);
			};
		});
		if (!closed) throw new ConflictException(accountsRefusal('year_close_changed'));
		return this.view(year);
	}
}

/** Accounts › Periods and locks › Close the year (T3). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@EveryPlaceOnly('act')
@Controller('admin/accounts/year-close')
export class YearCloseController {
	constructor(private readonly years: YearCloseService) {}

	@EveryPlaceOnly('see')
	@Get(':year')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'yearClose', summary: 'A financial year’s close: its checks and state (T3)' })
	view(@Param('year', new ZodValidationPipe(FinancialYear)) year: string) {
		return this.years.view(year);
	}

	@Post(':year/confirm')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'yearCloseConfirm', summary: 'Confirm accruals, or carry suspense with a note (T3)' })
	confirm(
		@Param('year', new ZodValidationPipe(FinancialYear)) year: string,
		@Body(new ZodValidationPipe(YearCloseConfirm)) body: YearCloseConfirm,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.years.confirm(year, body, principal);
	}

	@Post(':year/banks/:bankAccountId')
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'yearCloseBankConfirm',
		summary: 'Confirm a bank account’s statement balance on the year’s last day (T3, V-15)',
	})
	confirmBank(
		@Param('year', new ZodValidationPipe(FinancialYear)) year: string,
		@Param('bankAccountId', new ZodValidationPipe(Id)) bankAccountId: string,
		@Body(new ZodValidationPipe(YearCloseBankConfirm)) body: YearCloseBankConfirm,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.years.confirmBank(year, bankAccountId, body, principal);
	}

	@EveryPlaceOnly('see')
	@Get(':year/stock-counts/:countId')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'yearCloseCountLines',
		summary: 'A count’s lines worked to the year’s last day by the day movements happened (A-27)',
	})
	countLines(
		@Param('year', new ZodValidationPipe(FinancialYear)) year: string,
		@Param('countId', new ZodValidationPipe(Id)) countId: string,
	) {
		return this.years.countLines(year, countId);
	}

	@Post(':year/stock-counts/:countId/accept')
	@RequirePermissions('accounts.lock')
	@ApiOperation({
		operationId: 'yearCloseCountAccept',
		summary: 'Accept a full count further from the year’s end than the distance, with a reason (A-27)',
	})
	acceptCount(
		@Param('year', new ZodValidationPipe(FinancialYear)) year: string,
		@Param('countId', new ZodValidationPipe(Id)) countId: string,
		@Body(new ZodValidationPipe(YearCloseCountAccept)) body: YearCloseCountAccept,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.years.acceptCount(year, countId, body, principal);
	}

	@Post(':year/stock-not-counted')
	@RequirePermissions('accounts.lock')
	@ApiOperation({
		operationId: 'yearCloseStockNotCounted',
		summary: 'The owner’s note that a warehouse was not physically counted, with the reason (A-27)',
	})
	stockNotCounted(
		@Param('year', new ZodValidationPipe(FinancialYear)) year: string,
		@Body(new ZodValidationPipe(YearCloseStockNote)) body: YearCloseStockNote,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.years.stockNotCounted(year, body, principal);
	}

	@Post(':year/payroll-outside')
	@RequirePermissions('accounts.lock')
	@ApiOperation({
		operationId: 'yearClosePayrollOutside',
		summary: 'Mark months the staff were paid outside the app, with the reason (C-19)',
	})
	payrollOutside(
		@Param('year', new ZodValidationPipe(FinancialYear)) year: string,
		@Body(new ZodValidationPipe(YearClosePayrollOutside)) body: YearClosePayrollOutside,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.years.payrollOutside(year, body, principal);
	}

	@Post(':year/closing-entries')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'yearClosePost', summary: 'Post the year’s closing entries (T3)' })
	postClosing(
		@Param('year', new ZodValidationPipe(FinancialYear)) year: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.years.postClosing(year, principal);
	}

	@Post(':year/close')
	@RequirePermissions('accounts.lock')
	@ApiOperation({ operationId: 'yearCloseLock', summary: 'Close and lock the year (T3)' })
	close(
		@Param('year', new ZodValidationPipe(FinancialYear)) year: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.years.close(year, principal);
	}

	@Post(':year/reopen')
	@RequirePermissions('accounts.lock')
	@ApiOperation({
		operationId: 'yearCloseReopenAsk',
		summary: 'Ask to reopen the latest closed year, with a reason (the Administrator; C-10)',
	})
	askReopen(
		@Param('year', new ZodValidationPipe(FinancialYear)) year: string,
		@Body(new ZodValidationPipe(YearReopenAsk)) body: YearReopenAsk,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.years.askReopen(year, body, principal);
	}

	@Post(':year/reopen/answer')
	@RequirePermissions('accounts.lock')
	@ApiOperation({
		operationId: 'yearCloseReopenAnswer',
		summary: 'Approve or refuse a request to reopen a closed year (a second person, never the asker; C-10)',
	})
	answerReopen(
		@Param('year', new ZodValidationPipe(FinancialYear)) year: string,
		@Body(new ZodValidationPipe(YearReopenAnswer)) body: YearReopenAnswer,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.years.answerReopen(year, body, principal);
	}

	@Post(':year/finalise')
	@RequirePermissions('accounts.lock')
	@ApiOperation({
		operationId: 'yearCloseFinalise',
		summary: 'Mark a closed year finalised: nothing in it changes again (the Administrator; C-10)',
	})
	finalise(
		@Param('year', new ZodValidationPipe(FinancialYear)) year: string,
		@Body(new ZodValidationPipe(YearFinalise)) body: YearFinalise,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.years.finalise(year, body, principal);
	}
}
