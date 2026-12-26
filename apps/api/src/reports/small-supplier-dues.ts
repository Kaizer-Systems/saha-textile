import { Controller, Get, Header, Inject, Injectable, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CompanyProfile, SmallSupplierDues, SmallSupplierDuesQuery } from '@saha-textile/contracts';
import {
	SMALL_SUPPLIER_SET,
	addDays,
	daysBetween,
	entryTestedOn,
	financialYearSpan,
	istDay,
	payByLaw,
	roundMoney,
	rowsStillDue,
	type CompanyRepository,
	type SupplierRepository,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { Audience, RequirePermissions } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { COMPANY_REPOSITORY, SUPPLIER_REPOSITORY } from '../infra/tokens';
import { EveryPlaceOnly } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { BooksReportsService } from './books-reports.service';

/** The financial year's first month when the company has saved none: the contract's own default (data). */
const YEAR_START_DEFAULT = CompanyProfile.shape.financialYearStartMonth.parse(undefined);

/**
 * What was unpaid to micro and small suppliers when a books year ended, for the CA: each bill with the last day the law
 * gave to pay it (MSMED Act 2006, section 15), those past it apart from those still within it. What each bill still owed
 * on that day is the creditors' ageing's own working, so the two reports agree; a year still running is read as it
 * stands today. The days and the income-tax rule are dated rule data (RS-MSME).
 */
@Injectable()
export class SmallSupplierDuesService {
	constructor(
		@Inject(BooksReportsService) private readonly books: Pick<BooksReportsService, 'suppliersAsAt'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: Pick<SupplierRepository, 'registrations'>,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
	) {}

	async report(query: SmallSupplierDuesQuery, now = new Date()): Promise<SmallSupplierDues> {
		const profile = await this.company.getProfile();
		const span = financialYearSpan(query.year, profile?.financialYearStartMonth ?? YEAR_START_DEFAULT);
		const today = istDay(now);
		const ended = span.to < today;
		const asAt = ended ? span.to : today;
		const owed = (await this.books.suppliersAsAt(asAt))
			.map(({ partyId, name, rows }) => ({ partyId, name, dues: rowsStillDue(rows) }))
			.filter(({ dues }) => dues.length);
		const [registrations, rules] = await Promise.all([
			this.suppliers.registrations(owed.map(({ partyId }) => partyId)),
			this.templates.ruleSetEntries(SMALL_SUPPLIER_SET),
		]);
		// A bill unpaid when its last day was over is late, so a day that has ended is read from the day after it.
		const readOn = ended ? addDays(asAt, 1) : asAt;
		const rows = owed.flatMap(({ partyId, name, dues }) => {
			const msme = registrations.get(partyId);
			return dues.flatMap(({ row: { paper }, duePaise }) => {
				const last = msme && paper ? payByLaw(rules, msme, paper.acceptedOn, readOn) : null;
				if (!msme || !paper || !last) return [];
				const { state, ...day } = last;
				return [
					{
						...paper,
						...day,
						late: state === 'late',
						daysLate: Math.max(0, daysBetween(day.on, asAt)),
						leftINR: duePaise / 100,
						supplierId: partyId,
						supplierName: name,
						msme,
					},
				];
			});
		});
		const sum = (late: boolean) =>
			roundMoney(rows.reduce((total, row) => total + (row.late === late ? row.leftINR : 0), 0));
		const rule = entryTestedOn(rules, 'small_supplier_deducted_when_paid', { date: 'year_end', day: span.to });
		return SmallSupplierDues.parse({
			year: query.year,
			asAt,
			rows: rows.sort((a, b) => a.on.localeCompare(b.on)),
			totals: { lateINR: sum(true), withinINR: sum(false) },
			incomeTax: rule && { name: rule.name, code: rule.code, source: rule.source },
			notAsked: owed
				.filter(({ partyId }) => !registrations.has(partyId))
				.map(({ partyId, name, dues }) => ({
					supplierId: partyId,
					supplierName: name,
					leftINR: dues.reduce((total, { duePaise }) => total + duePaise, 0) / 100,
				})),
		});
	}
}

/** Accounts › Reports › Unpaid to small suppliers. */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/accounts/reports/small-supplier-dues')
export class SmallSupplierDuesController {
	constructor(private readonly dues: SmallSupplierDuesService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@Returns(SmallSupplierDues)
	@ApiOperation({
		operationId: 'reportSmallSupplierDues',
		summary: 'Unpaid to micro and small suppliers at the end of a year, each bill with its last legal day',
	})
	report(@Query(new ZodValidationPipe(SmallSupplierDuesQuery)) query: SmallSupplierDuesQuery) {
		return this.dues.report(query);
	}
}
