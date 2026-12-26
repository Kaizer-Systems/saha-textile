import { DateRulesSettings, type PeriodLock } from '@saha-textile/contracts';

import { DateFactsReader } from '../src/date-rules/date-facts';
import { DateRecords } from '../src/date-rules/date-records';
import { DateRulesService } from '../src/date-rules/date-rules.service';
import { AttendanceDateRecords } from '../src/date-rules/records-attendance';
import { BooksDateRecords } from '../src/date-rules/records-books';
import { BusinessDateRecords } from '../src/date-rules/records-business';
import { MoneyDateRecords } from '../src/date-rules/records-money';
import { OrderDateRecords } from '../src/date-rules/records-orders';
import { PayrollDateRecords } from '../src/date-rules/records-payroll';
import { PeopleDateRecords } from '../src/date-rules/records-people';
import { SaleEventDateRecords } from '../src/date-rules/records-sale-events';
import { ShopPlanDateRecords } from '../src/date-rules/records-shop-plans';

/**
 * The API's own date check over books kept in memory, for the tests of a service that takes a day: the rule, its limits
 * and its refusal are the real ones. The books start on 1 April 2020 unless a test says otherwise.
 */
export function dateRulesOver(
	over: { booksStartOn?: string | null; locks?: PeriodLock[]; mayEnter?: Record<string, string> } = {},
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
			{ list: async () => [] },
			{ ruleSetEntries: async () => [] },
		),
		new DateRecords(
			new OrderDateRecords(nothing, noParcels, { registrationIdAt: async () => null }),
			new SaleEventDateRecords(nothing),
			new MoneyDateRecords(
				nothing,
				noParcels,
				nothing,
				{ get: async () => null },
				{ get: async () => null },
				noParcels,
			),
			new BooksDateRecords({ getVoucher: async () => null }, { sheet: async () => null }),
			new BusinessDateRecords(),
			new PayrollDateRecords({ get: async () => null }, { list: async () => [] }),
			new PeopleDateRecords(
				{ get: async () => null },
				{ list: async () => [] },
				{ workingAges: async () => ({ youngest: [], adult: [], own: null }) },
			),
			new AttendanceDateRecords(),
			new ShopPlanDateRecords(),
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
