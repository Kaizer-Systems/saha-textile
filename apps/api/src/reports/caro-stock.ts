import { Controller, Get, Header, Inject, Injectable, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CaroStockQuery, CompanyProfile, type CaroStockReport } from '@saha-textile/contracts';
import {
	addDays,
	caroApplies,
	caroClasses,
	entryTestedOn,
	financialYearOfDay,
	kindEffects,
	ledgersUnderGroups,
	mostOwed,
	istDay,
	type CompanyRepository,
	type GeneralLedgerRepository,
	type StockCountRepository,
	EVERY_PLACE,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { Audience, RequirePermissions } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { BooksViewDays } from '../date-rules/books-view-days';
import { COMPANY_REPOSITORY, GENERAL_LEDGER_REPOSITORY, STOCK_COUNT_REPOSITORY } from '../infra/tokens';
import { LedgerService } from '../ledger/ledger.service';
import { API_TAGS } from '../openapi-tags';
import { EveryPlaceOnly } from '../locations/place.decorator';

const PAGE = 200;
/** The financial year's first month when the company has saved none: the contract's own default (data). */
const YEAR_START_DEFAULT = CompanyProfile.shape.financialYearStartMonth.parse(undefined);
/** Borrowings for CARO para 1(2)(v)(b): the chart's loan groups and bank overdrafts (by system key, never names). */
const BORROWING_GROUPS = [
	'secured_loans',
	'unsecured_loans',
	'bank_od',
	'long_term_borrowings',
	'short_term_borrowings',
];
const INR = (paise: number) => Math.round(paise) / 100;

/**
 * CARO 2020 3(ii)(a) (accounts brief R1; audit A-27 company-type outputs): stock counts posted in a period, each class's
 * discrepancy against the line in RS-CARO, for a company CARO applies to. Whether it applies is read for the financial
 * year the period ends in, on its last day (the day the law tests): never for a kind whose effects say CARO may not
 * apply (a proprietorship, a firm, an LLP), and not for a company within RS-CARO's dated limits (one person company,
 * small company, private company within the paid-up, borrowing and revenue limits), worked out from the books.
 */
@Injectable()
export class CaroStockService {
	constructor(
		@Inject(STOCK_COUNT_REPOSITORY) private readonly counts: Pick<StockCountRepository, 'list' | 'findById'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'chart'>,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'balancesAt' | 'balanceBefore' | 'statementLines'>,
		/** The days a report on the books may cover. */
		@Inject(BooksViewDays) private readonly viewed: Pick<BooksViewDays, 'checkRange'> | null = null,
	) {}

	/**
	 * Para 1(2): the books' figures CARO's applicability reads for a year — paid-up capital, with reserves and surplus
	 * (every year's profit, as the balance sheet carries it), the most borrowed on any day, the year's revenue and the
	 * preceding year's turnover (sales) for the small-company test.
	 */
	private async facts(kind: CompanyProfile['kind'], year: { from: string; to: string }, previousFrom: string) {
		const chart = await this.ledger.chart();
		const ids = (keys: readonly string[]) => ledgersUnderGroups(chart, keys);
		const nature = (n: string) => chart.ledgers.filter((l) => l.nature === n).map((l) => l.id);
		const [closing, opening, previous] = await Promise.all([
			this.books.balancesAt(year.to, EVERY_PLACE),
			this.books.balancesAt(addDays(year.from, -1), EVERY_PLACE),
			this.books.balancesAt(addDays(previousFrom, -1), EVERY_PLACE),
		]);
		const sum = (balances: Readonly<Record<string, number>>, list: readonly string[]) =>
			list.reduce((total, id) => total + (balances[id] ?? 0), 0);
		const capital = ids(['share_capital']);
		const nominal = [...nature('income'), ...nature('expense')];
		const sales = ids(['sales_accounts']);
		// The most owed on any day of the year, from every borrowing ledger's balance before it and its lines.
		const loans = ids(BORROWING_GROUPS);
		const before = (
			await Promise.all(loans.map((id) => this.books.balanceBefore(id, year.from, EVERY_PLACE)))
		).reduce((total, paise) => total + paise, 0);
		const lines = (
			await Promise.all(loans.map((id) => this.books.statementLines(id, year.from, year.to, EVERY_PLACE)))
		).flat();
		const borrowedPaise = mostOwed(before, lines);
		return {
			kind,
			yearEnd: year.to,
			paidUpCapitalINR: INR(-sum(closing, capital)),
			paidUpAndReservesINR: INR(
				-(sum(closing, capital) + sum(closing, ids(['reserves_and_surplus'])) + sum(closing, nominal)),
			),
			borrowingsMaxINR: INR(borrowedPaise),
			revenueINR: INR(-(sum(closing, nature('income')) - sum(opening, nature('income')))),
			smallCompanyTurnoverINR: INR(-(sum(opening, sales) - sum(previous, sales))),
		};
	}

	/** Whether CARO applies to the year a day ends in, why, and the line in force (RS-CARO on the year's last day). */
	private async caro(day: string): Promise<NonNullable<CaroStockReport['caro']>> {
		const profile = await this.company.getProfile();
		const kind = profile?.kind ?? CompanyProfile.shape.kind.parse(undefined);
		const start = profile?.financialYearStartMonth ?? YEAR_START_DEFAULT;
		const year = financialYearOfDay(day, start);
		const effects = kindEffects(kind);
		if (!effects.caroMayApply)
			return { yearEnd: year.to, applies: false, basis: 'not_a_company', linePercent: null };
		const entries = await this.templates.ruleSetEntries('RS-CARO', year.to);
		const previous = financialYearOfDay(addDays(year.from, -1), start);
		const { applies, basis } = caroApplies(entries, await this.facts(kind, year, previous.from), true);
		const line = entryTestedOn(entries, 'caro_inventory_discrepancy', { date: 'year_end', day: year.to }, { kind });
		return { yearEnd: year.to, applies, basis, linePercent: line?.ratePercent ?? null };
	}

	/** SC2: one location's counts when the filter names one (every-location counts are left out then). */
	async report(query: CaroStockQuery): Promise<CaroStockReport> {
		await this.viewed?.checkRange(query);
		const caro = await this.caro(query.to);
		const base = { from: query.from, to: query.to, locationId: query.locationId, caro };
		if (!caro.applies) return { ...base, counts: [], reportable: 0 };
		const posted = [];
		for (let page = 1; ; page += 1) {
			const found = await this.counts.list({ filter: 'posted', page, pageSize: PAGE });
			posted.push(...found.items);
			if (found.items.length < PAGE) break;
		}
		const counts = [];
		for (const c of posted
			// A count reversed since found nothing: its differences were a mistake of the count, not of the stock.
			.filter((c) => !c.reversal)
			.filter((c) => c.postedAt && istDay(c.postedAt) >= query.from && istDay(c.postedAt) <= query.to)
			.filter((c) => !query.locationId || c.locationId === query.locationId)) {
			// The list leaves a count's lines out; its classes are worked out from the count read whole.
			const whole = await this.counts.findById(c.id);
			counts.push({
				id: c.id,
				number: c.number,
				label: c.label,
				locationId: c.locationId ?? null,
				postedAt: c.postedAt as string,
				classes: caroClasses(whole?.lines ?? [], caro.linePercent),
			});
		}
		return {
			...base,
			counts,
			reportable: counts.reduce((sum, c) => sum + c.classes.filter((k) => k.reportable).length, 0),
		};
	}
}

@ApiTags(API_TAGS.accounts)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/accounts/reports/caro-stock')
export class CaroStockController {
	constructor(private readonly caro: CaroStockService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'reportCaroStock',
		summary: 'Stock counts against CARO 3(ii)(a)’s line, where CARO applies',
	})
	report(@Query(new ZodValidationPipe(CaroStockQuery)) query: CaroStockQuery) {
		return this.caro.report(query);
	}
}
