import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import {
	gstStateName,
	panFromGstin,
	type CapitalAccount,
	type CashFlow,
	type ChartOfAccounts,
	type CompanyProfile,
	type FinancialStatement,
	type FinancialYearSpan,
	type Location,
	type PeriodQuery,
	type PlByLocation,
	type PlByLocationQuery,
	type Ratios,
	type ReportTemplateContent,
	type ShopDetails,
	type StatementCompany,
	type StatementKind,
	type StatementPerson,
	type StatementQuery,
} from '@saha-textile/contracts';
import {
	capitalAccountColumns,
	capitalAccountPlan,
	cashFlowStatement,
	financialYearOfDay,
	istDay,
	ratios,
	reportRows,
	statementView,
	type CapitalEntry,
	type CompanyRepository,
	type ReportColumn,
	type ShopDetailsRepository,
	type YearCloseRepository,
	type GiftCardRepository,
	giftCardsStatementCheck,
	contingentRows,
	type GovCorrectionRepository,
	payrollOutsideNote,
	priorPeriodRows,
	yearEndStockNote,
	type StatementTextNote,
	type YearCloseRecord,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { yearStartMonthOf } from '../common/company-year';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import {
	COMPANY_REPOSITORY,
	GIFT_CARD_REPOSITORY,
	GOV_CORRECTION_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
	YEAR_CLOSE_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { YearEndStockService } from '../ledger/year-end-stock';
import { LocationsService } from '../locations/locations.service';
import { wholeYear } from './statement-documents';

const dayBefore = (day: string): string =>
	new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const dayAfter = (day: string): string =>
	new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** The same day a year before (29 February reads 28 February). */
export const yearBefore = (day: string): string => {
	const [y, m, d] = day.split('-').map(Number) as [number, number, number];
	const back = new Date(Date.UTC(y - 1, m - 1, d));
	if (back.getUTCMonth() !== m - 1) back.setUTCDate(0);
	return back.toISOString().slice(0, 10);
};

/** Who signs for the business: the proprietor, the partners (an LLP's designated ones), or the directors. */
function signers(profile: CompanyProfile | null, legalName: string): StatementPerson[] {
	const kind = profile?.kind ?? 'proprietorship';
	if (kind === 'proprietorship') {
		const name = profile?.proprietor?.name || legalName;
		return name ? [{ name, role: 'proprietor' }] : [];
	}
	if (kind === 'partnership') return (profile?.partners ?? []).map((p) => ({ name: p.name, role: 'partner' }));
	if (kind === 'llp') {
		const partners = profile?.partners ?? [];
		const designated = partners.filter((p) => p.designated);
		return designated.length
			? designated.map((p) => ({ name: p.name, role: 'designatedPartner' }))
			: partners.map((p) => ({ name: p.name, role: 'partner' }));
	}
	return (profile?.directors ?? []).map((d) => ({ name: d.name, role: 'director' }));
}

/** The principal place's address on one line: its lines, the city unless already in them, the State and PIN. */
function addressLine(shop: ShopDetails | null): string {
	if (!shop) return '';
	const lines = shop.address
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.join(', ');
	const city = shop.city && !lines.toLowerCase().includes(shop.city.toLowerCase()) ? shop.city : '';
	const state = shop.gstin ? gstStateName(shop.gstin.slice(0, 2)) : null;
	return [lines, city, [state, shop.pin].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

/**
 * Locations brief §9b (9.2, approved 7 Dec 2026): a location's statement prints that location's own details: its
 * address on one line with its State and PIN, and the GSTIN it bills under with its State.
 */
function hereOf(
	location: Location,
	registrations: ReadonlyArray<{ id: string; gstin: string; stateCode: string }>,
): NonNullable<StatementCompany['here']> {
	const state = gstStateName(location.stateCode) ?? location.stateCode;
	const lines = location.address
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.join(', ');
	const city = location.city && !lines.toLowerCase().includes(location.city.toLowerCase()) ? location.city : '';
	const registration = registrations.find((r) => r.id === location.gstRegistrationId) ?? null;
	return {
		address: [lines, city, [state, location.pin].filter(Boolean).join(' ')].filter(Boolean).join(', '),
		gstin: registration?.gstin ?? null,
		state: registration ? (gstStateName(registration.stateCode) ?? registration.stateCode) : state,
		place: location.city,
	};
}

/** Which installed layout a statement uses: balance sheets end in -BS (or -BS-<kind>), statements of profit in -PL. */
export function isLayoutFor(kind: StatementKind, code: string): boolean {
	return kind === 'balanceSheet' ? /-BS(-|$)/.test(code) : /-PL$/.test(code);
}

/**
 * The financial statements (accounts brief U2, U3): the installed layout for the kind of business worked out on the
 * books as at a day, with last year-end beside it, at one location or every one the person may see; and profit and
 * loss for a period with a column per location.
 */
@Injectable()
export class StatementsService {
	constructor(
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'chart' | 'balancesAtLocations' | 'entries'>,
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<
			AccountsTemplatesService,
			'installedReports' | 'installUnlockedReports' | 'kind'
		>,
		@Inject(LocationsService) private readonly locations: Pick<LocationsService, 'list'>,
		@Inject(YEAR_CLOSE_REPOSITORY) private readonly years: Pick<YearCloseRepository, 'get'>,
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getProfile' | 'listRegistrations'>,
		@Inject(SHOP_DETAILS_REPOSITORY) private readonly shop: Pick<ShopDetailsRepository, 'get'>,
		/** Gift cards (7 Dec 2026): the open lots a balance sheet checks Gift cards outstanding against. */
		@Optional()
		@Inject(GIFT_CARD_REPOSITORY)
		private readonly giftCards: Pick<GiftCardRepository, 'outstandingPaiseBefore'> | null = null,
		/** Government corrections (E9, E10): the prior-period note by period, and the contingent liabilities note. */
		@Optional()
		@Inject(GOV_CORRECTION_REPOSITORY)
		private readonly corrections: Pick<GovCorrectionRepository, 'forStatements'> | null = null,
		/** A-27: how each warehouse's year-end stock stands while its year is open (a closed year keeps it). */
		@Optional()
		@Inject(YearEndStockService)
		private readonly yearEndStock: Pick<YearEndStockService, 'evaluate'> | null = null,
	) {}

	/**
	 * A-27: a balance sheet as at a year's last day notes the warehouses not physically counted and the far-off counts
	 * accepted. A closed year reads what its close kept (`stockBasis`); an open one is worked out now, from the marks on
	 * its record, and only when it has any (every stock count is read).
	 */
	private async stockNote(year: FinancialYearSpan, covered: readonly Location[]): Promise<StatementTextNote | null> {
		const record = await this.years.get(year.label);
		if (!record) return null;
		const ids = new Set(covered.map((l) => l.id));
		if (record.closedAt && record.stockBasis) return yearEndStockNote(record.stockBasis, ids);
		const marked = Object.keys({ ...record.stockNotCounted, ...record.stockCountsAccepted }).length > 0;
		const warehouses = covered.filter((l) => l.active && l.warehouse).map((l) => ({ id: l.id, name: l.name }));
		if (!marked || !warehouses.length || !this.yearEndStock) return null;
		const { stock } = await this.yearEndStock.evaluate(year, warehouses, record);
		return yearEndStockNote(stock.locations, ids);
	}

	/** C-19: a profit and loss account notes its period's months whose payroll was paid outside the app. */
	private async payrollNote(
		period: { from: string; to: string },
		yearOf: (day: string) => FinancialYearSpan,
	): Promise<StatementTextNote> {
		const marks: NonNullable<YearCloseRecord['payrollOutside']> = {};
		for (let year = yearOf(period.from); year.from <= period.to; year = yearOf(dayAfter(year.to)))
			Object.assign(marks, (await this.years.get(year.label))?.payrollOutside);
		return payrollOutsideNote(marks, period);
	}

	/**
	 * E9, E10: from the government corrections register, what each prior-period line's note lists by period, and a
	 * balance sheet's contingent liabilities (when its layout has the note), at the locations the statement covers.
	 */
	private async registerNotes(
		content: ReportTemplateContent,
		rows: readonly { key: string; ledgers: readonly { id: string }[] }[],
		period: { from: string; to: string },
		locationIds: ReadonlySet<string>,
	) {
		const byPeriod = content.lines.filter((l) => l.noteRows === 'periods');
		const title = content.contingentNote;
		if (!this.corrections || (!byPeriod.length && !title)) return { periodRows: undefined, contingent: null };
		const list = await this.corrections.forStatements();
		const periodRows = Object.fromEntries(
			byPeriod.map((line) => {
				// Every placed line has its row (`reportRows`); a line in a loop is never placed, so reads nothing.
				const row = rows.find((r) => r.key === line.key) ?? { ledgers: [] };
				const ledgerIds = new Set(row.ledgers.map((l) => l.id));
				return [line.key, priorPeriodRows(list, ledgerIds, period, locationIds)];
			}),
		);
		return {
			periodRows,
			contingent: title ? { title, rows: contingentRows(list, period.to, locationIds) } : null,
		};
	}

	/**
	 * Statements brief v2: the business as a statement's header prints it. The names, PAN, CIN or LLPIN and who signs
	 * from Settings › Company (Shop details until it is saved); the address and place from Shop details; every active
	 * GSTIN with its State, the principal place's first.
	 */
	async header(profile: CompanyProfile | null, location: Location | null = null): Promise<StatementCompany> {
		const [shop, registrations] = await Promise.all([this.shop.get(), this.company.listRegistrations()]);
		const legalName = profile?.legalName || shop?.legalName || '';
		const principalGstin = shop?.gstin ?? null;
		const active = registrations
			.filter((r) => r.active)
			.sort((a, b) => Number(b.gstin === principalGstin) - Number(a.gstin === principalGstin));
		const gstins = active.length
			? active.map((r) => ({ gstin: r.gstin, state: gstStateName(r.stateCode) ?? r.stateCode }))
			: principalGstin
				? [{ gstin: principalGstin, state: gstStateName(principalGstin.slice(0, 2)) ?? '' }]
				: [];
		return {
			tradeName: profile?.tradeName || shop?.tradeName || legalName,
			legalName,
			kind: profile?.kind ?? 'proprietorship',
			pan: profile?.pan ?? profile?.proprietor?.pan ?? (principalGstin ? panFromGstin(principalGstin) : null),
			cin: profile?.cin ?? null,
			llpin: profile?.llpin ?? null,
			people: signers(profile, legalName),
			address: addressLine(shop),
			place: shop?.city ?? '',
			gstins,
			phone: shop?.phone ?? '',
			email: shop?.email ?? '',
			here: location ? hereOf(location, registrations) : null,
		};
	}

	/**
	 * Revision 6, C3: a balance sheet's owners' funds as a capital account, for a proprietor (rows under the owner's
	 * funds line, in place of the year's profit lines beneath it, which capital already holds) or a firm or LLP (a column
	 * per partner's account). None for a company, or a layout with no line for the owners' capital group.
	 */
	private async capitalAccount(
		content: ReportTemplateContent,
		chart: ChartOfAccounts,
		day: { at: string; start: string },
		balances: ReportColumn,
		read: (ledgerId: string) => Promise<CapitalEntry[]>,
	): Promise<CapitalAccount | null> {
		const plan = capitalAccountPlan(await this.templates.kind(), chart);
		const line = content.lines.find((l) =>
			l.sources.some((source) => source.kind === 'group' && source.key === 'capital_account'),
		);
		if (!plan || !line || !plan.columns.length) return null;
		const ids = plan.columns.flatMap((column) => column.ledgerIds);
		const entries = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await read(id)] as const)));
		// The books year the day falls in, by the company's own setting (Settings › Company).
		const record = await this.years.get(
			financialYearOfDay(day.at, yearStartMonthOf(await this.company.getProfile())).label,
		);
		const nominal = chart.ledgers.filter((l) => l.nature === 'income' || l.nature === 'expense');
		const movement = (column: Readonly<Record<string, number>>) =>
			nominal.reduce((sum, l) => sum + (column[l.id] ?? 0), 0);
		// A proprietor's profit lines under the owner's funds: lines reading only income and expense groups.
		const nominalGroups = new Set(
			chart.groups.filter((g) => g.nature === 'income' || g.nature === 'expense').map((g) => g.systemKey),
		);
		const replaces =
			plan.style === 'rows'
				? content.lines
						.filter(
							(l) =>
								l.parentKey === line.key &&
								l.sources.length > 0 &&
								l.sources.every((source) => source.kind === 'group' && nominalGroups.has(source.key)),
						)
						.map((l) => l.key)
				: [];
		return {
			style: plan.style,
			underKey: line.key,
			replaces,
			openingOn: day.start,
			columns: capitalAccountColumns(plan, {
				opening: balances.opening,
				closing: balances.closing,
				entries,
				profitVoucherId: record?.profitVoucherId ?? null,
				closingVoucherId: record?.closingVoucherId ?? null,
				yearProfitPaise: movement(balances.opening) - movement(balances.closing),
				carriedPaise: 0 - movement(balances.opening),
			}),
		};
	}

	/** The installed layout for a statement; when none is, the layouts the kind unlocks are recorded first (V-13). */
	private async layout(kind: StatementKind, by: string | null) {
		const fits = async () => (await this.templates.installedReports()).find((r) => isLayoutFor(kind, r.code));
		let found = await fits();
		if (!found) {
			await this.templates.installUnlockedReports(by);
			found = await fits();
		}
		if (!found) throw new BadRequestException(accountsRefusal('statement_not_installed'));
		return found;
	}

	/**
	 * U2, statements brief v2 (owner, 7 Dec 2026): a balance sheet as at a day, or profit and loss for a period, from the
	 * installed layout, compared with the year before (a balance sheet with last year-end) or not, for the whole
	 * business or one location. The compared column is blank when it lies before the books start. The lines, notes and
	 * checks are worked out once here (`statementView`), for the screen, the PDF and the Excel file alike; a balance
	 * sheet's notes are numbered after those of the profit and loss account for its year.
	 */
	async statement(
		kind: StatementKind,
		query: StatementQuery,
		principal: AuthenticatedPrincipal | undefined,
		today = istDay(new Date()),
	): Promise<FinancialStatement> {
		const layout = await this.layout(kind, principal?.userId ?? null);
		const sheet = kind === 'balanceSheet';
		const profile = await this.company.getProfile();
		// Owner lock (12 Dec 2026): the year's boundaries are the company's own (Settings › Company), never 1 April in code.
		const startMonth = yearStartMonthOf(profile);
		const yearOf = (day: string) => financialYearOfDay(day, startMonth);
		const to = (sheet ? (query.asAt ?? query.to) : (query.to ?? query.asAt)) ?? today;
		const year = yearOf(to);
		const from = sheet ? to : (query.from ?? year.from);
		if (from > to) throw new BadRequestException(accountsRefusal('report_period_backwards'));
		const booksStartOn = profile?.booksStartOn ?? null;
		const only = query.locationId ? [query.locationId] : [];
		const reads = new Map<string, Promise<Record<string, number>>>();
		const balances = (day: string) => {
			if (!reads.has(day)) reads.set(day, this.ledger.balancesAtLocations(day, principal, only));
			return reads.get(day) as Promise<Record<string, number>>;
		};
		// A balance sheet's own column counts from its year's start (the profit carried); the compared one is last year-end.
		const start = year.from;
		const lastEnd = dayBefore(start);
		const own = sheet ? { from: start, to } : { from, to };
		const before = sheet
			? { from: yearOf(lastEnd).from, to: lastEnd }
			: { from: yearBefore(from), to: yearBefore(to) };
		const compared = (query.compare ?? 'yearBefore') === 'yearBefore' && layout.content.columns === 'thisAndLast';
		// Nothing to compare with before the books: a balance sheet's opening balances sit on the day before they start.
		const blank = Boolean(booksStartOn && before.to < (sheet ? dayBefore(booksStartOn) : booksStartOn));
		const compare = compared ? { from: sheet ? lastEnd : before.from, to: before.to, blank } : null;
		const [chart, closing, opening] = await Promise.all([
			this.ledger.chart(),
			balances(to),
			balances(dayBefore(own.from)),
		]);
		const last: ReportColumn | null =
			compare && !blank
				? { closing: await balances(before.to), opening: await balances(dayBefore(before.from)) }
				: null;
		const { rows, problems } = reportRows(layout.content, chart, { closing, opening }, last);
		const capitalAccount = sheet
			? await this.capitalAccount(layout.content, chart, { at: to, start }, { closing, opening }, (id) =>
					this.ledger.entries(id, start, to, principal, only),
				)
			: null;
		const location = query.locationId
			? ((await this.locations.list(principal)).find((l) => l.id === query.locationId) ?? null)
			: null;
		const company = await this.header(profile, location);
		// The profit and loss account's note on payroll, on its own page or counted before a balance sheet's notes.
		const payroll = await this.payrollNote(own, yearOf);
		const firstNote = sheet ? 1 + (await this.profitNotes(chart, { closing, opening }, payroll)) : 1;
		const places = (await this.locations.list(principal)).filter((l) => !only.length || only.includes(l.id));
		const covered = new Set(only.length ? only : places.map((l) => l.id));
		const register = await this.registerNotes(layout.content, rows, own, covered);
		const yearClose = !sheet ? payroll : to === year.to ? await this.stockNote(year, places) : null;
		const view = statementView({
			...register,
			yearClose,
			kind,
			rows,
			books: chart,
			compared: Boolean(compare),
			capitalAccount,
			firstNote,
			span: wholeYear(from, to) ? 'year' : 'period',
			toCapital: company.kind === 'proprietorship',
		});
		// Brief "In the books": the whole business's balance sheet says whether the open gift card lots on its day agree
		// with Gift cards outstanding (promotional cards are no money owed and stay out).
		if (sheet && !location && this.giftCards) {
			const lots = await this.giftCards.outstandingPaiseBefore(
				new Date(Date.parse(`${to}T00:00:00+05:30`) + 86_400_000).toISOString(),
			);
			const check = giftCardsStatementCheck(rows, chart, lots);
			if (check) view.checks.push(check);
		}
		return {
			asAt: to,
			lastAsAt: compare?.to ?? null,
			rows,
			problems,
			code: layout.code,
			name: layout.name,
			version: layout.version,
			capitalAccount,
			kind,
			from,
			to,
			compare,
			booksStartOn,
			financialYear: year,
			location: location && { id: location.id, name: location.name },
			company,
			...view,
		};
	}

	/** The company's financial year a day falls in, as Settings › Company's year start sets it (owner lock, 12 Dec 2026). */
	async financialYear(day: string): Promise<FinancialYearSpan> {
		return financialYearOfDay(day, yearStartMonthOf(await this.company.getProfile()));
	}

	/** How many notes the profit and loss account for the year to a balance sheet's day has (0 with no layout yet). */
	private async profitNotes(
		chart: ChartOfAccounts,
		column: ReportColumn,
		yearClose: StatementTextNote,
	): Promise<number> {
		const pl = (await this.templates.installedReports()).find((r) => isLayoutFor('profitLoss', r.code));
		if (!pl) return 0;
		const { rows } = reportRows(pl.content, chart, column, null);
		return statementView({
			kind: 'profitLoss',
			rows,
			books: chart,
			compared: false,
			capitalAccount: null,
			firstNote: 1,
			span: 'year',
			toCapital: false,
			yearClose,
		}).notes.length;
	}

	/** The balances on the day before the period and on its last day, at the locations the person may see. */
	private async period(query: PeriodQuery, principal: AuthenticatedPrincipal | undefined) {
		if (query.from > query.to) throw new BadRequestException(accountsRefusal('report_period_backwards'));
		const [chart, opening, closing] = await Promise.all([
			this.ledger.chart(),
			this.ledger.balancesAtLocations(dayBefore(query.from), principal, []),
			this.ledger.balancesAtLocations(query.to, principal, []),
		]);
		return { chart, opening, closing };
	}

	/** Cash flow for a period, indirect method (AS 3). */
	async cashFlow(query: PeriodQuery, principal: AuthenticatedPrincipal | undefined): Promise<CashFlow> {
		const { chart, opening, closing } = await this.period(query, principal);
		return { from: query.from, to: query.to, ...cashFlowStatement(chart, opening, closing) };
	}

	/** The usual ratios for a period: liquidity at its end, margins and turnover over it. */
	async ratios(query: PeriodQuery, principal: AuthenticatedPrincipal | undefined): Promise<Ratios> {
		const { chart, opening, closing } = await this.period(query, principal);
		const days = Math.round((Date.parse(query.to) - Date.parse(query.from)) / 86_400_000) + 1;
		return { from: query.from, to: query.to, values: ratios(chart, opening, closing, days) };
	}

	/** U3: each location's own profit for the period (the head office's costs fall in its own column). */
	async plByLocation(query: PlByLocationQuery, principal: AuthenticatedPrincipal | undefined): Promise<PlByLocation> {
		if (query.from > query.to) throw new BadRequestException(accountsRefusal('report_period_backwards'));
		const layout = await this.layout('profitLoss', principal?.userId ?? null);
		const chart = await this.ledger.chart();
		const locations = (await this.locations.list(principal)).filter((l) => l.active);
		const run = async (only: string[]) => {
			const [closing, opening] = await Promise.all([
				this.ledger.balancesAtLocations(query.to, principal, only),
				this.ledger.balancesAtLocations(dayBefore(query.from), principal, only),
			]);
			return reportRows(layout.content, chart, { closing, opening }, null);
		};
		const [all, ...each] = await Promise.all([run([]), ...locations.map((l) => run([l.id]))]);
		const profile = await this.company.getProfile();
		// Every run reads the same layout, so each location's statement has every row the whole one has.
		const byKey = (statement: typeof all, key: string) =>
			(statement.rows.find((r) => r.key === key) as (typeof all.rows)[number]).thisYearPaise;
		return {
			from: query.from,
			to: query.to,
			code: layout.code,
			name: layout.name,
			// Statements brief v2: the short code heads each column, the name under it.
			locations: locations.map((l) => ({ id: l.id, name: l.name, shortCode: l.shortCode })),
			rows: all.rows.map((row) => ({
				key: row.key,
				label: row.label,
				depth: row.depth,
				side: row.side,
				byLocation: Object.fromEntries(locations.map((l, i) => [l.id, byKey(each[i] as typeof all, row.key)])),
				totalPaise: row.thisYearPaise,
			})),
			problems: all.problems,
			company: await this.header(profile),
			financialYear: financialYearOfDay(query.to, yearStartMonthOf(profile)),
		};
	}
}
