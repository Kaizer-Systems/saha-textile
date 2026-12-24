import { Controller, Get, Header, Inject, Injectable, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CashPaidOverLimitQuery, CompanyProfile, type CashPaidOverLimitReport } from '@saha-textile/contracts';
import {
	cashDaysOver,
	cashOverLimitRows,
	financialYearSpan,
	type CashRepository,
	type CompanyRepository,
	type ExpenseBillRepository,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { Audience, RequirePermissions } from '../auth/session.guard';
import { CashService } from '../cash/cash.service';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { CASH_REPOSITORY, COMPANY_REPOSITORY, EXPENSE_BILL_REPOSITORY } from '../infra/tokens';
import { EveryPlaceOnly } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';

/** The financial year's first month when the company has saved none: the contract's own default (data). */
const YEAR_START_DEFAULT = CompanyProfile.shape.financialYearStartMonth.parse(undefined);

/**
 * Cash paid to one person above the day's limit, for the CA (audit A-70; owner, 24 Dec 2026): each person and day of
 * the year over the limit in force that day, with every payment, its answer (one of the exceptions, or paid anyway and
 * not deductible), who answered and when. Read from the payments themselves, so one cancelled or reversed leaves it.
 */
@Injectable()
export class CashPaidOverLimitService {
	constructor(
		@Inject(CASH_REPOSITORY) private readonly repo: Pick<CashRepository, 'cashPaid'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly bills: Pick<ExpenseBillRepository, 'get'>,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'limitOn'>,
		@Inject(CashService) private readonly cash: Pick<CashService, 'names'>,
	) {}

	async report(query: CashPaidOverLimitQuery): Promise<CashPaidOverLimitReport> {
		const profile = await this.company.getProfile();
		const span = financialYearSpan(query.year, profile?.financialYearStartMonth ?? YEAR_START_DEFAULT);
		const paid = await this.repo.cashPaid(span.from, span.to);
		// Each day's own limit: a limit changed in the middle of a year is read on both sides of the change.
		const limits = new Map(
			await Promise.all(
				[...new Set(paid.map((row) => row.day))].map(
					async (day) => [day, await this.templates.limitOn('cash_payment_one_person', day)] as const,
				),
			),
		);
		const over = cashDaysOver(paid, (day) => limits.get(day) ?? null);
		const payments = over.flatMap((row) => row.payments);
		const billIds = [...new Set(payments.flatMap((row) => row.expenseBillId ?? []))];
		const [named, bills] = await Promise.all([
			this.cash.names(payments.map((row) => row.answer?.by ?? null)),
			Promise.all(billIds.map((id) => this.bills.get(id))),
		]);
		const assets = new Set(bills.filter((bill) => bill?.lines.some((line) => line.asset)).map((bill) => bill?.id));
		return {
			year: query.year,
			from: span.from,
			to: span.to,
			...cashOverLimitRows(over, { named, isAsset: (id) => assets.has(id) }),
		};
	}
}

/** Accounts › Reports › Cash paid above the limit. */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/accounts/reports/cash-paid-over-limit')
export class CashPaidOverLimitController {
	constructor(private readonly cash: CashPaidOverLimitService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'reportCashPaidOverLimit',
		summary:
			'Cash paid to one person above the day’s income-tax limit in a year, with the exception picked for each',
	})
	report(@Query(new ZodValidationPipe(CashPaidOverLimitQuery)) query: CashPaidOverLimitQuery) {
		return this.cash.report(query);
	}
}
