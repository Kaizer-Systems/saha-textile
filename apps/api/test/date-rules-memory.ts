import { DateRulesSettings, type PeriodLock } from '@saha-textile/contracts';
import type { YearCloseRecord } from '@saha-textile/core-domain';

import { DateFactsReader } from '../src/date-rules/date-facts';
import { DateRecords } from '../src/date-rules/date-records';
import { DateRulesService } from '../src/date-rules/date-rules.service';
import { AttendanceDateRecords } from '../src/date-rules/records-attendance';
import { BooksDateRecords } from '../src/date-rules/records-books';
import { BusinessDateRecords } from '../src/date-rules/records-business';
import { CompanyDateRecords } from '../src/date-rules/records-company';
import { GiftCardDateRecords } from '../src/date-rules/records-gift-cards';
import { MoneyDateRecords } from '../src/date-rules/records-money';
import { OrderPaperDateRecords } from '../src/date-rules/records-order-papers';
import { OrderDateRecords } from '../src/date-rules/records-orders';
import { PayrollDateRecords } from '../src/date-rules/records-payroll';
import { PeopleDateRecords } from '../src/date-rules/records-people';
import { SaleEventDateRecords } from '../src/date-rules/records-sale-events';
import { TransferDateRecords } from '../src/date-rules/records-transfers';
import { ShopPlanDateRecords } from '../src/date-rules/records-shop-plans';

/**
 * The API's own date check over books kept in memory, for the tests of a service that takes a day: the rule, its limits
 * and its refusal are the real ones. The books start on 1 April 2020 unless a test says otherwise.
 */
export function dateRulesOver(
	over: {
		booksStartOn?: string | null;
		locks?: PeriodLock[];
		years?: YearCloseRecord[];
		mayEnter?: Record<string, string>;
	} = {},
): DateRulesService {
	const nothing = { findById: async () => null };
	const noParcels = { listByOrder: async () => [] };
	const people = over.mayEnter ?? {};
	return new DateRulesService(
		new DateFactsReader(
			{ get: async () => DateRulesSettings.parse({}) },
			{
				getProfile: async () =>
					({
						financialYearStartMonth: 4,
						booksStartOn: over.booksStartOn === undefined ? '2020-04-01' : over.booksStartOn,
					}) as never,
			},
			{ booksStart: async () => ({ proposed: null }) as never },
			{ list: async () => over.locks ?? [] },
			{ list: async () => [] },
			{ list: async () => over.years ?? [] },
			{ ruleSetEntries: async () => [] },
		),
		new DateRecords(
			new OrderDateRecords(nothing, noParcels),
			new SaleEventDateRecords(nothing),
			new MoneyDateRecords(
				nothing,
				noParcels,
				nothing,
				{ get: async () => null },
				{ get: async () => null },
				noParcels,
				{ forDocument: async () => [] },
			),
			new BooksDateRecords(
				{ getVoucher: async () => null, postedDays: async () => [] },
				{ sheet: async () => null },
				{ get: async () => null },
				{ get: async () => null },
				nothing,
				nothing,
				{ get: async () => null },
				{ receivable: async () => null },
				{ list: async () => [] },
				{ ruleSetEntries: async () => [] },
				{ list: async () => [], lastTaken: async () => null },
				{ lastPaidInto: async () => null },
				{ get: async () => null },
			),
			new BusinessDateRecords(),
			new PayrollDateRecords({ get: async () => null }, { list: async () => [] }, { list: async () => [] }),
			new OrderPaperDateRecords(
				nothing,
				{ listForOrder: async () => [] },
				{ findActive: async () => null, findById: async () => null },
				{ get: async () => null },
			),
			new TransferDateRecords({ get: async () => null }),
			new GiftCardDateRecords(),
			new PeopleDateRecords(
				{ get: async () => null },
				{ list: async () => [] },
				{
					workingAges: async () => ({
						youngest: [],
						adult: [],
						pensionUntil: [],
						pensionPutOffUntil: [],
						own: null,
					}),
				},
				{ get: async () => null },
			),
			new AttendanceDateRecords(),
			new ShopPlanDateRecords(),
			new CompanyDateRecords(),
		),
		{ of: () => ({ locate: async () => undefined, missing: () => 'That record does not exist' }) } as never,
		{
			holdersOf: async () =>
				Object.keys(people).map((userId) => ({ userId, administrator: false, roleLabel: null })),
		},
		{ findById: async (id) => ({ id, displayName: people[id] }) as never },
	);
}

/** What a refused day answers with: its code, and the first and last day that would have worked. */
export async function refusedDay(work: Promise<unknown>): Promise<Record<string, unknown> | string> {
	const error = await work.then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	const issue = (error as { getResponse?: () => { issues?: Record<string, unknown>[] } } | undefined)?.getResponse?.()
		.issues?.[0];
	if (!issue) return error === undefined ? 'taken' : String(error);
	const { field, sent, first, last } = (issue['params'] ?? {}) as Record<string, unknown>;
	return { code: issue['code'], path: issue['path'], field, sent, first, last };
}
