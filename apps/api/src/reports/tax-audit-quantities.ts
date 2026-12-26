import { Controller, Get, Header, Inject, Injectable, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Clause35Query, CompanyProfile, type Clause35Report } from '@saha-textile/contracts';
import {
	addDays,
	clause35Rows,
	lastMomentOf,
	entryTestedOn,
	financialYearSpan,
	ledgersUnderGroups,
	taxAuditApplies,
	type CompanyRepository,
	type GeneralLedgerRepository,
	type StockEventsPort,
	type StockReadRepository,
	EVERY_PLACE,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { Audience, RequirePermissions } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { CompanyService } from '../company/company.service';
import { COMPANY_REPOSITORY, GENERAL_LEDGER_REPOSITORY, STOCK_EVENTS, STOCK_READ_REPOSITORY } from '../infra/tokens';
import { LedgerService } from '../ledger/ledger.service';
import { API_TAGS } from '../openapi-tags';
import { EveryPlaceOnly } from '../locations/place.decorator';

/** The financial year's first month when the company has saved none: the contract's own default (data). */
const YEAR_START_DEFAULT = CompanyProfile.shape.financialYearStartMonth.parse(undefined);

/**
 * Form 3CD clause 35 (audit A-27 company-type and situation outputs): the quantities of goods traded in a year — each
 * item's opening stock, purchases, sales, closing stock and shortage or excess — beside whether a tax audit applies
 * on the year's turnover and RS-LIMITS's dated limits read on its last day. Any kind of business: s.44AB reads the
 * turnover, not the kind. Movements count by the day they happened.
 */
@Injectable()
export class TaxAuditQuantitiesService {
	constructor(
		@Inject(STOCK_EVENTS) private readonly events: StockEventsPort,
		@Inject(STOCK_READ_REPOSITORY) private readonly stock: Pick<StockReadRepository, 'variantIdsInScope' | 'items'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(CompanyService) private readonly companies: Pick<CompanyService, 'turnoverFor'>,
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'chart'>,
		@Inject(GENERAL_LEDGER_REPOSITORY) private readonly books: Pick<GeneralLedgerRepository, 'balancesAt'>,
	) {}

	/** The year's turnover: the owner's confirmed one for the whole PAN (MC-01), else the books' sales for the year. */
	private async turnover(year: string, span: { from: string; to: string }) {
		const confirmed = await this.companies.turnoverFor(year);
		if (confirmed) return { turnoverINR: confirmed.businessINR, turnoverFrom: 'confirmed' as const };
		const sales = ledgersUnderGroups(await this.ledger.chart(), ['sales_accounts']);
		const [closing, opening] = await Promise.all([
			this.books.balancesAt(span.to, EVERY_PLACE),
			this.books.balancesAt(addDays(span.from, -1), EVERY_PLACE),
		]);
		const net = sales.reduce((total, id) => total + (closing[id] ?? 0) - (opening[id] ?? 0), 0);
		return { turnoverINR: Math.round(-net) / 100, turnoverFrom: 'books' as const };
	}

	async report(query: Clause35Query): Promise<Clause35Report> {
		const profile = await this.company.getProfile();
		const span = financialYearSpan(query.year, profile?.financialYearStartMonth ?? YEAR_START_DEFAULT);
		const limits = await this.templates.ruleSetEntries('RS-LIMITS', span.to);
		// Tested on the year's last day, as each entry says.
		const limit = (key: string) =>
			entryTestedOn(limits, key, { date: 'year_end', day: span.to }, profile ? { kind: profile.kind } : undefined)
				?.limitINR ?? null;
		const turnover = await this.turnover(query.year, span);
		const limitINR = limit('tax_audit_turnover');
		const lowCashLimitINR = limit('tax_audit_turnover_low_cash');
		const variantIds = await this.stock.variantIdsInScope({ kind: 'all', categoryIds: [] });
		const yearStart = lastMomentOf(addDays(span.from, -1));
		const yearEnd = lastMomentOf(span.to);
		// The company's own stock: moves between its locations change nothing (goods on the way are still its own).
		const company = { except: ['transfer'] };
		const moved = (after: string, sources: { only?: string[]; except?: string[] }) =>
			this.events.movedBetween({
				variantIds,
				after,
				until: null,
				locationId: null,
				excludeReferenceId: null,
				sources,
			});
		const [facts, movements, afterStart, afterEnd, onTheWay] = await Promise.all([
			this.stock.items(variantIds),
			this.events.movedBySource({ after: yearStart, until: yearEnd }),
			moved(yearStart, company),
			moved(yearEnd, company),
			// Every move between locations ever: sent and not yet received is on the way now.
			moved(new Date(0).toISOString(), { only: ['transfer'] }),
		]);
		// Stock on a day = on hand now, with what is on the way now, less everything that happened after the day.
		const at = (after: ReadonlyMap<string, number>) =>
			new Map(
				[...facts].map(([variantId, fact]) => [
					variantId,
					fact.onHand - (onTheWay.get(variantId) ?? 0) - (after.get(variantId) ?? 0),
				]),
			);
		const items = new Map(
			[...facts].map(([variantId, fact]) => [
				variantId,
				{ productId: fact.productId, title: fact.title['en'] ?? fact.sku, soldBy: fact.soldBy },
			]),
		);
		return {
			year: query.year,
			from: span.from,
			to: span.to,
			taxAudit: {
				...turnover,
				limitINR,
				lowCashLimitINR,
				applies: taxAuditApplies(turnover.turnoverINR, limitINR, lowCashLimitINR),
			},
			items: clause35Rows({ movements, opening: at(afterStart), closing: at(afterEnd), items }),
		};
	}
}

/** Accounts › Reports › Form 3CD clause 35 (quantities of goods traded). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/accounts/reports/form-3cd-quantities')
export class TaxAuditQuantitiesController {
	constructor(private readonly quantities: TaxAuditQuantitiesService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'reportForm3cdQuantities',
		summary: 'Quantities of goods traded in a year, with whether a tax audit applies (Form 3CD clause 35)',
	})
	report(@Query(new ZodValidationPipe(Clause35Query)) query: Clause35Query) {
		return this.quantities.report(query);
	}
}
