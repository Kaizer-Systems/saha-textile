import { ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import {
	AGREEMENT_DATE_FIELDS,
	BOOKS_DATE_FIELDS,
	type DateBoundsQuery,
	type DateFieldId,
	DateRulesSettings,
	DateWhy,
	type Employee,
	type GstReturnFiling,
	type JournalVoucher,
	type Order,
	type PayrollAdvance,
	type PayrollRun,
	type PeriodLock,
	type Shipment,
} from '@saha-textile/contracts';
import {
	DATE_FIELDS,
	type DateField,
	type DateProblem,
	EVERY_PLACE,
	type PlaceReach,
	type PostedDays,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { DateFactsReader } from '../src/date-rules/date-facts';
import { datePersonOf } from '../src/date-rules/date-person';
import { DateRecords } from '../src/date-rules/date-records';
import { dateRefused } from '../src/date-rules/date-refusal';
import { DateRulesController } from '../src/date-rules/date-rules.controller';
import { DateRulesService } from '../src/date-rules/date-rules.service';
import { stamped } from '../src/date-rules/date-stamp';
import { AttendanceDateRecords } from '../src/date-rules/records-attendance';
import { BooksViewDays } from '../src/date-rules/books-view-days';
import {
	advanceUseFacts,
	appealFacts,
	beforeReturnFacts,
	billPaidFacts,
	BooksDateRecords,
	decidedFacts,
	demandPaidFacts,
	entryOwedFacts,
	inUseFacts,
	openingFacts,
	orderedFacts,
	periodOverFacts,
	prepaidUseFacts,
	receivedFacts,
	reverseOnFacts,
	sentBackFacts,
	setOffFacts,
	signedFacts,
	soldFacts,
	suppliedMonthFacts,
	supplierNoteFacts,
	tdsFiledFacts,
} from '../src/date-rules/records-books';
import { agreementEnd, BusinessDateRecords } from '../src/date-rules/records-business';
import { CompanyDateRecords } from '../src/date-rules/records-company';
import { GiftCardDateRecords } from '../src/date-rules/records-gift-cards';
import { MoneyDateRecords } from '../src/date-rules/records-money';
import { OrderPaperDateRecords } from '../src/date-rules/records-order-papers';
import { deliveredOnFacts, OrderDateRecords, shippedOnFacts } from '../src/date-rules/records-orders';
import { PayrollDateRecords } from '../src/date-rules/records-payroll';
import { PeopleDateRecords } from '../src/date-rules/records-people';
import { SaleEventDateRecords } from '../src/date-rules/records-sale-events';
import { TransferDateRecords } from '../src/date-rules/records-transfers';
import { ShopPlanDateRecords } from '../src/date-rules/records-shop-plans';

/** 10:25 in the morning of 8 May 2026 in India. */
const NOW = new Date('2026-05-08T04:55:13.000Z');
const ORDER = { id: 'ord_1', createdAt: '2026-05-04T05:00:00.000Z', shipsFromLocationId: 'loc_k', lines: [] };
const PARCELS = [
	{ id: 'shp_1', shippedOn: '2026-05-05', status: 'delivered', deliveredOn: '2026-05-06' },
	{ id: 'shp_2', shippedOn: '2026-05-07', status: 'shipped', deliveredOn: null },
];
/** What was paid, and the papers that give it back. */
const PAYMENTS = [
	{ id: 'pay_1', method: 'bankTransfer', state: 'received', receivedOn: '2026-05-04' },
	{ id: 'pay_2', method: 'gateway', gateway: { id: 'paypal' }, state: 'failed', receivedOn: '2026-05-04' },
	{ id: 'pay_3', method: 'gateway', gateway: { id: 'paypal' }, state: 'received', receivedOn: '2026-05-05' },
];
const NOTES = [
	{ id: 'cn_1', orderId: 'ord_1', date: '2026-05-07', shipmentId: 'shp_1' },
	{
		id: 'cn_2',
		orderId: 'ord_1',
		date: '2026-05-07',
		shipmentId: null,
		refund: { status: 'paid', paidAt: '2026-05-06T19:00:00.000Z' },
	},
	{ id: 'cn_3', orderId: 'ord_1', refund: { status: 'due', paidAt: null }, issuedAt: '2026-05-06T05:00:00.000Z' },
	{ id: 'cn_4', orderId: 'ord_1', issuedAt: null, createdAt: '2026-05-05T05:00:00.000Z' },
	{ id: 'cn_9', orderId: 'ord_9', date: '2026-05-07', shipmentId: null },
];
/** One entered on Wednesday, one dated ahead of today before the rules refused it. */
const VOUCHER_DAYS: Record<string, string> = { jv_1: '2026-05-06', jv_ahead: '2026-06-10' };
/** Two on the staff: one's joining day is known, the other's was set from memory. */
const PEOPLE = [
	{ id: 'emp_1', joinedOn: '2026-02-10', advanceDueINR: 4_000 },
	{ id: 'emp_2', joinedOn: '2026-05-01', joinedOnApproximate: true, advanceDueINR: 0 },
];
/** emp_1 took ₹3,000 on 2 March and ₹3,000 on 6 April; ₹2,000 has come back, so March's is still open. */
const ADVANCES = [
	{ employeeId: 'emp_1', givenOn: '2026-03-02', amountPaise: 300_000 },
	{ employeeId: 'emp_1', givenOn: '2026-04-06', amountPaise: 300_000 },
];
/** The two rows of each set-off in the business's accounts; the older one was made before a set-off kept its day. */
const SET_OFFS: Record<string, object[]> = {
	jv_1: [
		{ businessId: 'biz_1', kind: 'opening' },
		{ businessId: 'biz_1', kind: 'setOff', at: '2026-05-07T05:00:00.000Z', setOff: { on: '2026-05-06' } },
	],
	jv_old: [{ businessId: 'biz_1', kind: 'setOff', at: '2026-05-04T19:00:00.000Z' }],
};
/** Two pieces of the first were found missing at 00:30 on 7 May in India; the second is still on its way. */
const TRANSFERS: Record<string, object> = {
	tr_1: {
		timeline: [
			{ status: 'in_transit', at: '2026-05-05T05:00:00.000Z' },
			{ status: 'received_short', at: '2026-05-06T19:00:00.000Z' },
		],
	},
	tr_2: { timeline: [{ status: 'in_transit', at: '2026-05-05T05:00:00.000Z' }] },
};
/** One made on 6 May at 4:31 pm in India, good to the end of the 8th; one whose Part B, and so its end, is still to come. */
const EWAY_BILLS: Record<string, object> = {
	edoc_1: { id: 'edoc_1', generatedAt: '2026-05-06T11:01:00.000Z', validUntil: '2026-05-08T18:29:00.000Z' },
	edoc_new: { id: 'edoc_new', generatedAt: null, validUntil: null },
};
/** What the books' records say, by id: each reader takes the days it asks for. */
const BOOKS_PAPERS: Record<string, object> = {
	cs_1: { date: '2026-05-05' },
	eb_1: { billDate: '2026-05-02' },
	si_1: { receivedOn: '2026-05-03' },
	// Sent back at half past midnight in India, still the day before in London.
	pr_1: { purchaseEntryId: 'pe_1', sentAt: '2026-05-05T19:00:00.000Z' },
	pr_draft: { purchaseEntryId: 'pe_gone', sentAt: null },
	pe_1: { billDate: '2026-04-28', goodsReceivedOn: '2026-05-01' },
	open_1: { date: '2025-02-14' },
	tdsr_1: { date: '2026-04-20' },
};
/** Card machines: Pine Labs has a bank, one of its machines another, and one moved to its store on 15 April. */
const METHODS = [
	{ id: 'pm_card', parentId: null, paysInto: [], usedAt: null },
	{
		id: 'pm_pine',
		parentId: 'pm_card',
		paysInto: [{ bankAccountId: 'bank_a', from: '2026-04-10' }],
		usedAt: { online: true, locationIds: ['loc_k'] },
	},
	{
		id: 'pm_p1',
		parentId: 'pm_pine',
		paysInto: [],
		usedAt: { online: false, locationIds: ['loc_k'] },
		placesBefore: [{ usedAt: null, until: '2026-04-15' }],
	},
	{
		id: 'pm_p2',
		parentId: 'pm_pine',
		paysInto: [{ bankAccountId: 'bank_b', from: '2026-04-20' }],
		usedAt: { online: false, locationIds: ['loc_k'] },
	},
];
/** A store that finds one record by its id, by whatever name its method goes. */
const kept = <M extends string>(method: M, papers: Record<string, object>) =>
	({ [method]: async (id: string) => papers[id] ?? null }) as Record<M, (id: string) => Promise<never>>;
/** March's payroll is paid, April's approved, May's still a draft. */
const RUNS = [
	{ month: '2026-04', status: 'approved' },
	{ month: '2026-03', status: 'paid' },
	{ month: '2026-05', status: 'draft' },
] as PayrollRun[];
const person = (...permissions: string[]): AuthenticatedPrincipal =>
	({ userId: 'usr_1', sessionId: 's', audience: 'admin', role: 'staff', permissions }) as AuthenticatedPrincipal;
const everywhere: PlaceReach = { see: EVERY_PLACE, act: EVERY_PLACE };
const at = (...ids: string[]): PlaceReach => ({ see: { every: false, ids }, act: { every: false, ids: [] } });

const filed = (month: string): Partial<GstReturnFiling> => ({
	gstRegistrationId: 'gst_1',
	returnType: 'GSTR-1',
	month,
	months: [],
});

/** One dated entry of a rule set, as the API reads it. */
const entry = (key: string, over: object) => ({
	key,
	name: key,
	code: '',
	ratePercent: 0,
	from: '2017-07-01',
	to: null,
	source: '',
	...over,
});
const RECORDS_LAW = {
	'RS-GST': [entry('records_keep_months', { count: { value: 72, unit: 'months' } })],
	'RS-YEARS': [entry('gst_financial_year_start', { month: 4 })],
	'RS-DUE': [
		entry('gstr9_annual', {
			due: { returnType: 'GSTR-9', scheme: null, day: 31, monthsAfter: 9, states: [], period: null },
		}),
	],
};

/** The tests' own order day, given another rule for the time of one run: a voucher's, or the role's limit. */
async function withRule<T>(over: Partial<DateField>, run: () => Promise<T>): Promise<T> {
	const field = DATE_FIELDS['order.orderedOn'] as Partial<DateField>;
	const before = { ...field };
	Object.assign(field, over);
	try {
		return await run();
	} finally {
		for (const key of Object.keys(over) as (keyof DateField)[]) delete field[key];
		Object.assign(field, before);
	}
}

function setup(
	over: {
		booksStartOn?: string | null;
		proposed?: string | null;
		locks?: PeriodLock[];
		filings?: Partial<GstReturnFiling>[];
		years?: object[];
		settings?: object;
		law?: Record<string, object[]>;
		holders?: Record<string, string[]>;
		names?: Record<string, string>;
		payments?: object[];
		invoices?: object[];
		posted?: string[];
		/** The last day some rows took money, a gateway paid into a bank, and each gateway's banks. */
		taken?: Record<string, string>;
		paidInto?: Record<string, string>;
		paysInto?: object;
	} = {},
) {
	const reads: string[] = [];
	const read =
		<T>(name: string, value: T) =>
		async () => {
			reads.push(name);
			return value;
		};
	const facts = new DateFactsReader(
		{ get: read('settings', DateRulesSettings.parse(over.settings ?? {})) },
		{
			getProfile: read('profile', {
				financialYearStartMonth: 4,
				booksStartOn: over.booksStartOn === undefined ? '2025-04-01' : over.booksStartOn,
			}) as never,
		},
		{ booksStart: read('booksStart', { proposed: over.proposed ?? null }) as never },
		{ list: read('locks', over.locks ?? []) },
		{ list: read('filings', over.filings ?? []) as never },
		{ list: read('years', over.years ?? []) as never },
		{ ruleSetEntries: async (code: string) => (reads.push(code), (over.law?.[code] ?? []) as never) },
	);
	const records = new DateRecords(
		new OrderDateRecords(
			{ findById: async (id) => (id === ORDER.id ? (ORDER as unknown as Order) : null) },
			{ listByOrder: async () => PARCELS as unknown as Shipment[] },
		),
		new SaleEventDateRecords({ findById: async (id) => (id === 'evt_1' ? ({ id } as never) : null) }),
		new MoneyDateRecords(
			{ findById: async (id) => (id === ORDER.id ? (ORDER as unknown as Order) : null) },
			{ listByOrder: async () => (over.payments ?? PAYMENTS) as never },
			{ findById: async (id) => (id === 'biz_1' ? ({ id } as never) : null) },
			{ get: async (id) => (NOTES.find((note) => note.id === id) ?? null) as never },
			{ get: async (id) => (id === 'pdp_1' ? ({ id, openedOn: '2026-05-06' } as never) : null) },
			{ listByOrder: async () => PARCELS as unknown as Shipment[] },
			{ forDocument: async (id) => (SET_OFFS[id] ?? []) as never },
		),
		new BooksDateRecords(
			{
				getVoucher: async (id) => (VOUCHER_DAYS[id] ? ({ date: VOUCHER_DAYS[id] } as JournalVoucher) : null),
				postedDays: async () => (over.posted ?? []).map((first) => ({ first }) as PostedDays),
			},
			kept('sheet', BOOKS_PAPERS),
			kept('get', BOOKS_PAPERS),
			kept('get', BOOKS_PAPERS),
			kept('findById', BOOKS_PAPERS),
			// A purchase entry and a bill of before the books come from two stores, whichever an advance goes on.
			kept('findById', { pe_1: BOOKS_PAPERS['pe_1'] as object }),
			kept('get', BOOKS_PAPERS),
			kept('receivable', BOOKS_PAPERS),
			{ list: async () => (over.filings ?? []) as never },
			{ ruleSetEntries: async (code: string) => (over.law?.[code] ?? []) as never },
			{
				list: async () => METHODS as never,
				lastTaken: async (ids) => over.taken?.[ids.join(' ')] ?? null,
			},
			{ lastPaidInto: async (gateway, bankAccountId) => over.paidInto?.[`${gateway} ${bankAccountId}`] ?? null },
			{ get: async () => (over.paysInto ? { paysInto: over.paysInto } : null) as never },
		),
		new BusinessDateRecords(),
		new PayrollDateRecords(
			{ get: async (id) => (PEOPLE.find((one) => one.id === id) as Employee) ?? null },
			{ list: async (id) => ADVANCES.filter((one) => one.employeeId === id) as PayrollAdvance[] },
			{ list: async () => RUNS },
		),
		new OrderPaperDateRecords(
			{ findById: async (id) => (id === ORDER.id ? (ORDER as unknown as Order) : null) },
			{ listForOrder: async () => (over.invoices ?? []) as never },
			{
				findActive: async (_kind, id) => (id === 'ti_1' ? ({ id: 'edoc_1' } as never) : null),
				findById: async (id) => (EWAY_BILLS[id] ?? null) as never,
			},
			{ get: async (id) => (NOTES.find((note) => note.id === id) ?? null) as never },
		),
		new TransferDateRecords({ get: async (id) => (TRANSFERS[id] ?? null) as never }),
		new GiftCardDateRecords(),
		new PeopleDateRecords(
			{ get: async (id) => (PEOPLE.find((one) => one.id === id) as Employee) ?? null },
			{ list: async (id) => ADVANCES.filter((one) => one.employeeId === id) as PayrollAdvance[] },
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
	);
	const locate = vi.fn(async (id: string) => (id === ORDER.id ? ['loc_k'] : undefined));
	const holders = over.holders ?? {};
	const service = new DateRulesService(
		facts,
		records,
		{ of: () => ({ locate, missing: () => 'That order does not exist' }) } as never,
		{
			holdersOf: async (code) =>
				(holders[code] ?? []).map((userId) => ({ userId, administrator: false, roleLabel: null })),
		},
		{ findById: async (id) => ({ id, displayName: over.names?.[id] ?? id }) as never },
	);
	return { service, facts, records, reads };
}

/** The issue a refusal carries, as the admin reads it. */
async function refusal(work: Promise<unknown>) {
	const error = await work.then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	expect(error).toBeInstanceOf(HttpException);
	const thrown = error as HttpException;
	const body = thrown.getResponse() as { issues: Record<string, unknown>[] };
	return { status: thrown.getStatus(), ...body.issues[0] } as Record<string, unknown>;
}
const lock = (month: string, part: PeriodLock['part'] = 'sales'): PeriodLock => ({
	month,
	part,
	state: 'locked',
	reason: '',
	by: null,
	at: null,
	reopenedOn: null,
});

describe('the facts a date is judged by', () => {
	const seller = datePersonOf(person('order.ship'));

	it('are only those the field’s rule asks for', async () => {
		for (const id of ['saleEvent.startsAt', 'order.shippedOn'] as const) {
			const { facts, reads } = setup();
			await facts.read(DATE_FIELDS[id], seller, NOW);
			expect(reads).toEqual(['settings', 'profile']);
		}
	});

	it('read the locks, the filed returns and the years for a day that goes into no shut month', async () => {
		const { facts, reads } = setup({
			locks: [lock('2026-04')],
			filings: [filed('2026-03')],
			years: [
				{ year: '2024-25', closedAt: '2025-09-01T00:00:00.000Z', finalised: { on: '2025-10-01' } },
				{ year: '2025-26', closedAt: null },
			],
		});
		const read = await facts.read({ meaning: 'ourdoc', grain: 'day' }, seller, NOW);
		expect(reads).toEqual(['settings', 'profile', 'locks', 'filings', 'years']);
		expect(read).toMatchObject({
			booksStartOn: '2025-04-01',
			locks: [{ month: '2026-04' }],
			filedGst: [{ gstRegistrationId: 'gst_1', month: '2026-03' }],
			years: [
				{ from: '2024-04-01', to: '2025-03-31', standing: 'finalised' },
				{ from: '2025-04-01', to: '2026-03-31', standing: 'open' },
			],
			accountant: false,
			mayPostWhenClosed: false,
		});
	});

	it('read only the years for an order’s own day, which no lock and no filed return limits', async () => {
		const { facts, reads } = setup({ locks: [lock('2026-04')], filings: [filed('2026-04')] });
		expect(await facts.read(DATE_FIELDS['order.orderedOn'], seller, NOW)).toMatchObject({
			locks: [],
			filedGst: [],
		});
		expect(reads).toEqual(['settings', 'profile', 'years']);
	});

	it('take the day the books themselves give when none is set, and none for empty books', async () => {
		const event = DATE_FIELDS['order.shippedOn'];
		const given = setup({ booksStartOn: null, proposed: '2025-11-01' });
		expect((await given.facts.read(event, seller, NOW)).booksStartOn).toBe('2025-11-01');
		const empty = setup({ booksStartOn: null });
		expect((await empty.facts.read(event, seller, NOW)).booksStartOn).toBeNull();
	});

	it('work out how far back papers are kept from the law’s dated data', async () => {
		const { facts, reads } = setup({ law: RECORDS_LAW });
		const paper: DateField = { meaning: 'theirdoc', grain: 'day', shut: null };
		expect((await facts.read(paper, seller, NOW)).recordsKeptFrom).toBe('2019-04-01');
		expect(reads).toEqual(['settings', 'profile', 'RS-GST', 'RS-YEARS', 'RS-DUE']);
	});

	it('take a person’s rights from their permissions, not a role’s name, and a job has nobody’s', async () => {
		expect(datePersonOf(person('accounts.post', 'accounts.lock'))).toEqual({
			accountant: true,
			mayPostWhenClosed: true,
		});
		expect(datePersonOf({ ...person('order.ship'), role: 'admin' })).toEqual({
			accountant: false,
			mayPostWhenClosed: false,
		});
		expect(datePersonOf(undefined)).toEqual({ accountant: false, mayPostWhenClosed: false });
		const { facts } = setup();
		expect(await facts.read(DATE_FIELDS['order.shippedOn'], null, NOW)).toMatchObject({
			accountant: true,
			mayPostWhenClosed: false,
		});
	});
});

describe('the read a calendar makes when it opens', () => {
	const ask = (
		query: DateBoundsQuery,
		reach = everywhere,
		who = person('order.ship', 'event.edit', 'order.create'),
	) => setup().service.bounds(query, who, reach, NOW);

	it('gives the day a customer asked to wait for from today to the furthest plan, for any order there is', async () => {
		const asked = { field: 'order.shipOnOrAfter', record: ORDER.id } as const;
		const seller = person('order.edit');
		expect(await ask(asked, everywhere, seller)).toMatchObject({
			meaning: 'plan',
			grain: 'day',
			first: { on: '2026-05-08', why: 'before_now' },
			last: { on: '2027-05-08', why: 'beyond_horizon' },
			shut: [],
			posts: [],
		});
		await expect(ask({ ...asked, record: 'ord_9' }, everywhere, seller)).rejects.toBeInstanceOf(NotFoundException);
		await expect(ask({ field: asked.field }, everywhere, seller)).rejects.toBeInstanceOf(NotFoundException);
	});

	it('gives a parcel’s days from the order’s day to today', async () => {
		expect(await ask({ field: 'order.shippedOn', record: ORDER.id })).toEqual({
			field: 'order.shippedOn',
			meaning: 'event',
			grain: 'day',
			asOf: NOW.toISOString(),
			today: '2026-05-08',
			first: { on: '2026-05-04', why: 'before_event', event: 'order' },
			last: { on: '2026-05-08', why: 'after_today' },
			shut: [],
			posts: [],
			horizonMonths: 12,
			staffBackDays: 7,
			opensOn: '2026-05-08',
		});
	});

	it('follows the parcel still on its way, or the one named', async () => {
		const first = async (row?: string) =>
			(await ask({ field: 'order.deliveredOn', record: ORDER.id, ...(row ? { row } : {}) })).first;
		expect(await first()).toEqual({ on: '2026-05-07', why: 'before_event', event: 'shipped' });
		expect((await first('shp_1'))?.on).toBe('2026-05-05');
		// A parcel that is not on this order: the order's own day still holds.
		expect(await first('shp_9')).toEqual({ on: '2026-05-04', why: 'before_event', event: 'order' });
	});

	it('an order’s own day is shut by a closed year alone, for a new order and a saved one', async () => {
		const { service } = setup({
			locks: [lock('2026-04')],
			filings: [filed('2026-04')],
			years: [{ year: '2025-26', closedAt: '2026-05-02T00:00:00.000Z' }],
		});
		const shut = async (query: Omit<DateBoundsQuery, 'field'>) =>
			(await service.bounds({ field: 'order.orderedOn', ...query }, person('order.create'), everywhere, NOW))
				.shut;
		const lastYear = [{ from: '2025-04-01', to: '2026-03-31', why: 'year_closed' }];
		expect(await shut({})).toEqual(lastYear);
		expect(await shut({ record: ORDER.id })).toEqual(lastYear);
		await expect(shut({ record: 'ord_9' })).rejects.toBeInstanceOf(NotFoundException);
	});

	it('gives a sale event’s limits for a new one, a saved one, and none for one that does not exist', async () => {
		const start = await ask({ field: 'saleEvent.startsAt' });
		expect(start.first).toEqual({
			on: NOW.toISOString(),
			why: 'before_now',
			stillFrom: '2026-05-08T03:55:13.000Z',
		});
		expect(start.last?.why).toBe('beyond_horizon');
		expect((await ask({ field: 'saleEvent.endsAt', record: 'evt_1' })).opensOn).toBe('2026-05-08');
		await expect(ask({ field: 'saleEvent.endsAt', record: 'evt_9' })).rejects.toBeInstanceOf(NotFoundException);
	});

	it('gives payroll’s money its days: from what it pays for to today, by the month, the year, the return or the person', async () => {
		const payer = person('payroll.post', 'accounts.post');
		const first = async (field: DateFieldId, record: string) => {
			const { first: from, last } = await ask({ field, record }, everywhere, payer);
			expect(last).toEqual({ on: '2026-05-08', why: 'after_today' });
			return [from?.on, from?.event];
		};
		expect([
			await first('payroll.paidOn', '2026-04'),
			await first('payroll.bonusPaidOn', '2026-27'),
			await first('payroll.statutoryPaidOn', '2026-04'),
			// A TDS quarter is filed after its last month.
			await first('payroll.statutoryFiledOn', '2026-03'),
			await first('payroll.advanceGivenOn', 'emp_1'),
			await first('payroll.advanceSettledOn', 'emp_1'),
			// Joined "about 1 May": a guess limits nothing, the books' start does. Nothing is owed, so no advance does.
			await first('payroll.advanceGivenOn', 'emp_2'),
			await first('payroll.advanceSettledOn', 'emp_2'),
		]).toEqual([
			['2026-04-01', 'payMonth'],
			['2026-04-01', 'bonusYear'],
			['2026-04-01', 'returnStart'],
			['2026-03-31', 'returnEnd'],
			['2026-02-10', 'joining'],
			['2026-03-02', 'advance'],
			['2025-04-01', undefined],
			['2025-04-01', undefined],
		]);
		for (const [field, record] of [
			['payroll.paidOn', '2026-13'],
			['payroll.paidOn', undefined],
			['payroll.bonusPaidOn', '2026'],
			['payroll.bonusPaidOn', undefined],
			['payroll.statutoryFiledOn', 'pf'],
			['payroll.advanceGivenOn', 'emp_9'],
			['payroll.advanceSettledOn', undefined],
		] as const)
			await expect(ask({ field, ...(record ? { record } : {}) }, everywhere, payer)).rejects.toBeInstanceOf(
				NotFoundException,
			);
		await expect(ask({ field: 'payroll.paidOn', record: '2026-04' })).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('gives a gift card’s moment to whoever may read the cards: still ahead, up to its own 90 days', async () => {
		const moment = { field: 'giftCard.sendAt' } as const;
		const reader = await ask(moment, everywhere, person('customer.index'));
		// Never a moment that was "now" a while ago: a card to go at once has no moment at all.
		expect(reader.first).toEqual({ on: NOW.toISOString(), why: 'before_now' });
		expect(reader.last).toMatchObject({ why: 'beyond_own_limit', ahead: { count: 90, unit: 'days' } });
		await expect(ask(moment)).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('keeps an extra day worked inside the month whose sheet it stands in, and a month of attendance to this one', async () => {
		const clerk = person('payroll.edit', 'attendance.index');
		const sheet = await ask({ field: 'attendance.extraDay', record: '2026-04' }, everywhere, clerk);
		expect([sheet.first, sheet.last]).toEqual([
			{ on: '2026-04-01', why: 'before_event', event: 'payMonth' },
			{ on: '2026-04-30', why: 'after_event', event: 'payMonthEnd' },
		]);
		const running = await ask({ field: 'attendance.extraDay', record: '2026-05' }, everywhere, clerk);
		expect(running.last).toEqual({ on: '2026-05-08', why: 'after_today' });
		const month = await ask({ field: 'attendance.month' }, everywhere, clerk);
		expect([month.first, month.last]).toEqual([null, { on: '2026-05', why: 'after_today' }]);
		for (const record of [undefined, '2026-13'])
			await expect(
				ask({ field: 'attendance.extraDay', ...(record ? { record } : {}) }, everywhere, clerk),
			).rejects.toBeInstanceOf(NotFoundException);
	});

	it('starts new payroll rules after the last approved month, and lets a wage notice or an example be of any day', async () => {
		const locker = person('accounts.lock');
		const from = await ask({ field: 'payrollRules.from' }, everywhere, locker);
		// A law may be entered however far ahead it starts.
		expect([from.first, from.last, from.opensOn]).toEqual([
			{ on: '2026-05-01', why: 'before_event', event: 'afterApprovedMonth' },
			null,
			'2026-05-08',
		]);
		const notice = await ask({ field: 'payrollRules.wagesFrom' }, everywhere, locker);
		expect([notice.first, notice.last, notice.opensOn]).toEqual([null, null, '2026-05-08']);
		// The day printed on the State's paper: any day up to today.
		const printed = await ask({ field: 'payrollRules.noticeDated' }, everywhere, locker);
		expect([printed.first, printed.last]).toEqual([null, { on: '2026-05-08', why: 'after_today' }]);
		const holiday = await ask({ field: 'payrollRules.holiday' }, everywhere, locker);
		expect([holiday.first, holiday.last]).toEqual([null, { on: '2027-12-31', why: 'beyond_next_year' }]);
		const example = await ask({ field: 'payrollRules.triedJoiningOn' }, everywhere, locker);
		expect([example.first, example.last, example.opensOn]).toEqual([null, null, '2025-05-08']);
		await expect(ask({ field: 'payrollRules.from' }, everywhere, person('payroll.post'))).rejects.toBeInstanceOf(
			ForbiddenException,
		);
	});

	it('answers nobody without a right to the field’s own screen', async () => {
		await expect(
			ask({ field: 'order.shippedOn', record: ORDER.id }, everywhere, person('event.edit')),
		).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('answers for a record elsewhere as if it did not exist, and for a missing one the same', async () => {
		const query = { field: 'order.shippedOn', record: ORDER.id } as const;
		expect((await ask(query, at('loc_k'))).first?.event).toBe('order');
		await expect(ask(query, at('loc_d'))).rejects.toThrow('That order does not exist');
		await expect(ask({ ...query, record: 'ord_9' }, at('loc_k'))).rejects.toThrow('That order does not exist');
		await expect(ask({ ...query, record: 'ord_9' })).rejects.toThrow('That record does not exist');
		await expect(ask({ field: 'order.shippedOn' })).rejects.toBeInstanceOf(NotFoundException);
		await expect(ask({ field: 'order.deliveredOn' })).rejects.toBeInstanceOf(NotFoundException);
	});

	it('answers for a new record’s place only to somebody who may see it', async () => {
		const query = { field: 'order.orderedOn', location: 'loc_k' } as const;
		expect((await ask(query, at('loc_k'))).field).toBe('order.orderedOn');
		await expect(ask(query, at('loc_d'))).rejects.toBeInstanceOf(ForbiddenException);
		// Nothing of a place in it: the whole company's.
		expect((await ask({ field: 'saleEvent.startsAt', record: 'evt_1' }, at('loc_d'))).field).toBe(
			'saleEvent.startsAt',
		);
	});

	it('is one route for every field', async () => {
		const { service } = setup();
		const bounds = vi.spyOn(service, 'bounds').mockResolvedValue({ field: 'order.shippedOn' } as never);
		const who = person('order.ship');
		const query = { field: 'order.shippedOn', record: ORDER.id } as const;
		expect(await new DateRulesController(service).bounds(query, who, everywhere)).toEqual({
			field: 'order.shippedOn',
		});
		expect(bounds).toHaveBeenCalledWith(query, who, everywhere);
	});
});

describe('the days of an order’s and a customer’s money', () => {
	const books = person('accounts.post');
	const first = async (field: DateFieldId, query: object, who = books, over = {}) =>
		(await setup(over).service.bounds({ field, ...query }, who, everywhere, NOW)).first;

	it('a payment follows its order; with an order being made, only the books', async () => {
		const till = person('order.payment', 'accounts.post');
		const order = { why: 'before_event', event: 'order' };
		expect(await first('payment.receivedOn', { record: ORDER.id }, till)).toEqual({ on: '2026-05-04', ...order });
		// An order being made now: its money may have come in before it was keyed.
		expect(await first('payment.receivedOn', {}, till)).toMatchObject({ why: 'before_books' });
		await expect(first('payment.receivedOn', { record: 'ord_9' }, till)).rejects.toBeInstanceOf(NotFoundException);
	});

	it('the bank’s certificate and a business’s receipt have no day of their own to follow', async () => {
		const till = person('order.payment', 'accounts.post');
		// The day the money came in is in the same form, which holds the two in order.
		expect(await first('payment.firaDate', { record: ORDER.id }, till, { law: RECORDS_LAW })).toEqual({
			on: '2019-04-01',
			why: 'before_records',
		});
		expect(await first('payment.firaDate', {}, till, { law: RECORDS_LAW })).toMatchObject({ on: '2019-04-01' });
		await expect(first('payment.firaDate', { record: 'ord_9' }, till)).rejects.toBeInstanceOf(NotFoundException);
		// Money before any bill is an advance.
		expect(await first('businessReceipt.receivedOn', { record: 'biz_1' }, till)).toEqual({
			on: '2025-04-01',
			why: 'before_books',
		});
		await expect(first('businessReceipt.receivedOn', { record: 'biz_9' }, till)).rejects.toBeInstanceOf(
			NotFoundException,
		);
		await expect(first('businessReceipt.receivedOn', {}, till)).rejects.toBeInstanceOf(NotFoundException);
	});

	it('a refund made in PayPal follows the payment it gives back, never the note it pays', async () => {
		const refund = (query = {}) => first('paypalRefund.date', { record: ORDER.id, ...query });
		expect(await refund()).toEqual({ on: '2026-05-05', why: 'before_event', event: 'received' });
		// The credit note of 7 May moves nothing: the money may have gone back before it was written.
		expect(await refund({ row: 'cn_1' })).toEqual(await refund());
		await expect(refund({ record: 'ord_9' })).rejects.toBeInstanceOf(NotFoundException);
		await expect(refund({ record: undefined })).rejects.toBeInstanceOf(NotFoundException);
	});

	it('a dispute follows the payment made through PayPal, and its later days follow the dispute', async () => {
		const opened = (over = {}) => first('dispute.openedOn', { record: ORDER.id }, books, over);
		expect(await opened()).toEqual({ on: '2026-05-05', why: 'before_event', event: 'received' });
		// A payment kept before its day was: the day it was recorded.
		const old = { ...PAYMENTS[2], receivedOn: null, recordedAt: '2026-05-05T19:00:00.000Z' };
		expect((await opened({ payments: [old] }))?.on).toBe('2026-05-06');
		expect((await opened({ payments: [] }))?.why).toBe('before_books');
		await expect(first('dispute.openedOn', { record: 'ord_9' })).rejects.toBeInstanceOf(NotFoundException);
		for (const field of ['dispute.closedOn', 'dispute.paidBackOn', 'dispute.writtenOffOn'] as const) {
			expect(await first(field, { record: 'pdp_1' })).toEqual({
				on: '2026-05-06',
				why: 'before_event',
				event: 'dispute',
			});
			await expect(first(field, { record: 'pdp_9' })).rejects.toBeInstanceOf(NotFoundException);
			await expect(first(field, {})).rejects.toBeInstanceOf(NotFoundException);
		}
	});

	it('the courier’s money follows the parcel it is for', async () => {
		expect(await first('courierClaim.receivedOn', { record: 'cn_1' })).toEqual({
			on: '2026-05-05',
			why: 'before_event',
			event: 'shipped',
		});
		// A note of no parcel, or none at all.
		expect((await first('courierClaim.receivedOn', { record: 'cn_2' }))?.why).toBe('before_books');
		await expect(first('courierClaim.receivedOn', { record: 'cn_8' })).rejects.toBeInstanceOf(NotFoundException);
		await expect(first('courierClaim.receivedOn', {})).rejects.toBeInstanceOf(NotFoundException);
	});
});

describe('the days of the books, as their calendars ask for them', () => {
	const bookkeeper = person(
		'accounts.post',
		'accounts.edit',
		'accounts.lock',
		'accounts.index',
		'accounts_template.edit',
		'business.settle',
		'cash.count',
		'cash.manage',
		'company.edit',
		'expense_claim.create',
		'order.payment',
		'purchase.create',
		'purchase.index',
		'purchase.payment',
		'purchase_order.create',
		'purchase_return.settle',
		'setting.edit',
		'setting.index',
		'stock.opening',
		'stock_report.index',
	);
	const ask = (query: DateBoundsQuery, who = bookkeeper, over: Parameters<typeof setup>[0] = {}) =>
		setup(over).service.bounds(query, who, everywhere, NOW);
	/** The record of a field whose limits lie in it. */
	const RECORDS: Partial<Record<DateFieldId, string>> = {
		'voucherReversal.date': 'jv_1',
		'cashSheet.depositDate': 'cs_1',
		'purchaseReturn.settledOn': 'pr_1',
		'purchaseReturn.noteDate': 'pr_1',
		'selfInvoicePayment.paidOn': 'si_1',
		'expenseBillSetOff.date': 'eb_1',
		'expenseBillNote.date': 'eb_1',
		'advanceUse.date': 'pe_1',
		'tdsReceivable.in26asOn': 'tdsr_1',
		'gatewayBank.from': 'ccavenue',
		'paymentMethod.movesOn': 'pm_p1',
	};

	it('nothing that happened, no paper and no look at the books takes a day after today', async () => {
		// The law's own days, a day agreed with somebody else, and the day the books start.
		const open = [
			'bankAccount.maturesOn',
			'partyOpening.dueOn',
			'assetFirstMonth.from',
			// No law in this test: with it, see below.
			'gstRegistration.lutValidTill',
			'booksImport.startOn',
			'ruleData.validFrom',
			'ruleData.from',
			'ruleData.to',
			'ruleData.duePeriod',
		];
		// Plans, up to the twelve months the shop looks ahead.
		const plans = [
			'voucher.reverseOn',
			'purchaseOrder.expectedBy',
			'recurring.startOn',
			'recurring.endOn',
			'gstRegistration.from',
			'gatewayBank.from',
			'paymentMethod.bankFrom',
			'paymentMethod.movesOn',
		];
		// A month that has to be over first: on 8 May that is April.
		const over = [
			'feeInvoice.month',
			'gstOpening.lastPeriod',
			'gstr2b.month',
			'govCorrection.month',
			'govCorrection.quarter',
			'bookPeriod.month',
			'companyConversion.month',
			'depreciation.month',
		];
		const running = [
			'selfInvoice.forMonth',
			'booksView.month',
			'feeInvoiceList.month',
			'stockReport.month',
			'tdsChallan.month',
		];
		for (const field of BOOKS_DATE_FIELDS) {
			const { last } = await ask({ field, record: RECORDS[field] });
			if (open.includes(field)) expect(last, field).toBeNull();
			else if (plans.includes(field)) expect(last, field).toEqual({ on: '2027-05-08', why: 'beyond_horizon' });
			else if (over.includes(field)) expect(last, field).toMatchObject({ on: '2026-04', why: 'not_ended' });
			else if (running.includes(field)) expect(last, field).toEqual({ on: '2026-05', why: 'after_today' });
			else if (field === 'yearTurnover.financialYear' || field === 'govCorrection.year')
				expect(last, field).toMatchObject({ on: '2025-26', why: 'not_ended' });
			else if (field === 'govCorrection.quarterYear') expect(last).toEqual({ on: '2026-27', why: 'after_today' });
			// Shut up to the end of the last month that is over.
			else if (field === 'inventory.booksClosedUpTo')
				expect(last).toEqual({ on: '2026-04-30', why: 'not_ended' });
			else expect(last, field).toEqual({ on: '2026-05-08', why: 'after_today' });
		}
	});

	it('a payment, a settlement and a note follow the paper they are for', async () => {
		const first = async (field: DateFieldId, record = RECORDS[field]) => (await ask({ field, record })).first;
		const after = (event: string, on: string) => ({ on, why: 'before_event', event });
		// Money paid before an expense bill's day is an advance until then: only the books' own first day limits it.
		expect((await first('expenseBillPayment.paidOn', 'eb_1'))?.why).toBe('before_books');
		expect(await first('expenseBillSetOff.date')).toEqual(after('bill', '2026-05-02'));
		expect(await first('expenseBillNote.date')).toEqual(after('bill', '2026-05-02'));
		expect(await first('selfInvoicePayment.paidOn')).toEqual(after('supplied', '2026-05-03'));
		expect(await first('tdsReceivable.in26asOn')).toEqual(after('deducted', '2026-04-20'));
		// Sent back at 00:30 on the 6th in India.
		expect(await first('purchaseReturn.settledOn')).toEqual(after('sent_back', '2026-05-06'));
		expect(await first('purchaseReturn.noteDate')).toEqual(after('bill', '2026-04-28'));
		// A return not sent yet, whose entry is gone: only the books' own first day is left.
		expect((await first('purchaseReturn.settledOn', 'pr_draft'))?.why).toBe('before_books');
		expect(await first('purchaseReturn.noteDate', 'pr_draft')).toBeNull();
		// An advance goes on a purchase entry once its goods are here, or on an old bill of any day.
		expect(await first('advanceUse.date')).toEqual(after('supplied', '2026-05-01'));
		expect((await first('advanceUse.date', 'open_1'))?.why).toBe('before_books');
	});

	it('balances can be looked at back to the books’ eve, or to the oldest entry that still stands', async () => {
		const first = async (posted: string[]) =>
			(await ask({ field: 'booksView.asAt' }, bookkeeper, { posted })).first?.on;
		expect(await first([])).toBe('2025-03-31');
		expect(await first(['2026-04-02', '2025-12-01'])).toBe('2025-03-31');
		expect(await first(['2026-04-02', '2024-11-30'])).toBe('2024-11-30');
	});

	it('a GSTIN’s terms start on any day but one in a month it has filed a return for', async () => {
		const quarter = { returnType: 'GSTR-3B', month: '2026-03', months: ['2026-01', '2026-02', '2026-03'] };
		const filings = [
			filed('2025-11'),
			{ ...filed('2026-03'), ...quarter } as Partial<GstReturnFiling>,
			{ ...filed('2026-04'), gstRegistrationId: 'gst_2' },
		];
		const from = (record?: string) =>
			ask({ field: 'gstRegistration.from', ...(record ? { record } : {}) }, person('company.edit'), { filings });
		expect(await from('gst_1')).toMatchObject({
			first: null,
			last: { on: '2027-05-08', why: 'beyond_horizon' },
			shut: [
				{ from: '2025-11-01', to: '2025-11-30', why: 'gst_filed' },
				{ from: '2026-01-01', to: '2026-03-31', why: 'gst_filed' },
			],
			opensOn: '2026-05-08',
		});
		// One being added has filed nothing here.
		expect((await from()).shut).toEqual([]);
	});

	it('a LUT runs to the end of this GST year or of the next, by the year the law sets', async () => {
		const till = (law = RECORDS_LAW as Record<string, object[]>) =>
			ask({ field: 'gstRegistration.lutValidTill' }, person('company.edit'), { law });
		expect(await till()).toMatchObject({
			first: { on: '2027-03-31', why: 'not_year_end' },
			last: { on: '2028-03-31', why: 'not_year_end' },
			shut: [{ from: '2027-04-01', to: '2028-03-30', why: 'not_year_end' }],
			opensOn: '2027-03-31',
		});
		// A law that ends with this year says nothing of the next one.
		const ends = { 'RS-YEARS': [entry('gst_financial_year_start', { month: 4, to: '2027-03-31' })] };
		expect(await till(ends)).toMatchObject({
			first: { on: '2027-03-31' },
			last: { on: '2027-03-31' },
			shut: [],
		});
		// Asked with no moment, it reads the present one.
		const reader = setup({ law: RECORDS_LAW as Record<string, object[]> }).records.of(
			'gstRegistration.lutValidTill',
		);
		expect(await reader.read({})).toEqual(await reader.read({}, new Date()));
	});

	it('a gateway’s next bank takes over from today, or back to the last money into the one before', async () => {
		const first = async (banks: object[], paidInto = {}) =>
			(
				await ask({ field: 'gatewayBank.from', record: 'ccavenue' }, bookkeeper, {
					paysInto: { ccavenue: banks, razorpay: [], paypal: [] },
					paidInto,
				})
			).first;
		const a = { bankAccountId: 'bank_a', from: '2026-04-10' };
		// The first bank of all goes back to the books' own first day.
		expect(await first([])).toEqual({ on: '2025-04-01', why: 'before_books' });
		expect(await first([a])).toEqual({ on: '2026-05-08', why: 'before_now' });
		const paid = (on: string) => first([a], { 'ccavenue bank_a': on });
		expect(await paid('2026-05-05')).toEqual({ on: '2026-05-05', why: 'before_event', event: 'bank_money' });
		// Paid into on the very day it was chosen: another one can't replace it there.
		expect(await paid('2026-04-10')).toEqual({
			on: '2026-04-11',
			why: 'before_event',
			event: 'after_bank_changed',
		});
		// Money of an earlier turn of the same bank says nothing about this one.
		expect((await paid('2026-04-09'))?.why).toBe('before_now');
		// A bank planned ahead that nothing went into: another may take its place from its own day.
		const ahead = { bankAccountId: 'bank_b', from: '2026-06-01' };
		expect(await first([a, ahead])).toEqual({ on: '2026-06-01', why: 'before_event', event: 'bank_changed' });
		await expect(ask({ field: 'gatewayBank.from', record: 'stripe' })).rejects.toBeInstanceOf(NotFoundException);
	});

	it('a card machine’s next bank follows the money taken through its last one, its own or the level’s above', async () => {
		const first = async (record?: string, taken = {}) =>
			(await ask({ field: 'paymentMethod.bankFrom', ...(record ? { record } : {}) }, bookkeeper, { taken }))
				.first;
		// A row being added, and one with no bank on any level: only the books' start.
		for (const record of [undefined, 'pm_card'])
			expect(await first(record)).toEqual({ on: '2025-04-01', why: 'before_books' });
		// Pine Labs' own bank also takes the money of the machine without one.
		const money = { on: '2026-05-03', why: 'before_event', event: 'bank_money' };
		expect(await first('pm_pine', { 'pm_pine pm_p1': '2026-05-03' })).toEqual(money);
		expect(await first('pm_p1', { pm_p1: '2026-05-03' })).toEqual(money);
		// The level's bank took over on 10 April: this machine's money of before went into another one.
		expect(await first('pm_p1', { pm_p1: '2026-04-02' })).toEqual({ on: '2026-05-08', why: 'before_now' });
		expect(await first('pm_p2', { pm_p2: '2026-04-20' })).toEqual({
			on: '2026-04-21',
			why: 'before_event',
			event: 'after_bank_changed',
		});
		await expect(first('pm_gone')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('a card machine moves from the day after its last payment, and never to before its last move', async () => {
		const first = async (record?: string, taken = {}) =>
			(await ask({ field: 'paymentMethod.movesOn', ...(record ? { record } : {}) }, bookkeeper, { taken })).first;
		expect(await first('pm_p1', { pm_p1: '2026-05-03' })).toEqual({
			on: '2026-05-04',
			why: 'before_event',
			event: 'after_payment',
		});
		expect(await first('pm_p1')).toEqual({ on: '2026-04-15', why: 'before_event', event: 'moved' });
		// Each machine inside has a store of its own, so theirs isn't Pine Labs' money.
		expect(await first('pm_pine', { 'pm_pine pm_p1': '2026-05-03' })).toEqual({
			on: '2025-04-01',
			why: 'before_books',
		});
		await expect(first()).rejects.toBeInstanceOf(NotFoundException);
	});

	it('the two days of a written agreement limit each other in its own form', async () => {
		for (const field of AGREEMENT_DATE_FIELDS) {
			const { first, last } = await ask({ field });
			expect(first, field).toBeNull();
			if (field === 'businessAgreement.signedOn') expect(last).toEqual({ on: '2026-05-08', why: 'after_today' });
			else expect(last).toBeNull();
		}
		expect(agreementEnd('2026-04-01').follows).toEqual([{ event: 'agreementSigned', on: '2026-04-01' }]);
	});

	it('a reversal goes from its voucher’s day to today, or onto the voucher’s own day ahead', async () => {
		expect(await ask({ field: 'voucherReversal.date', record: 'jv_1' })).toMatchObject({
			first: { on: '2026-05-06', why: 'before_event', event: 'voucher' },
			last: { on: '2026-05-08' },
		});
		expect(await ask({ field: 'voucherReversal.date', record: 'jv_ahead' })).toMatchObject({
			first: { on: '2026-06-10', event: 'voucher' },
			last: { on: '2026-06-10' },
		});
	});

	it('cash is banked from the day it was counted', async () => {
		expect((await ask({ field: 'cashSheet.depositDate', record: 'cs_1' })).first).toEqual({
			on: '2026-05-05',
			why: 'before_event',
			event: 'cash_sheet',
		});
	});

	it('a record that isn’t there, or isn’t named, has no days', async () => {
		for (const field of Object.keys(RECORDS) as DateFieldId[])
			for (const query of [{ field, record: 'nothing_1' }, { field }])
				await expect(ask(query)).rejects.toBeInstanceOf(NotFoundException);
	});

	it('a claim goes 90 days back for the person themself; whom a manager claims for has no such limit', async () => {
		expect((await ask({ field: 'expenseClaim.spentOn' })).first).toEqual({
			on: '2026-02-07',
			why: 'past_claim_limit',
		});
		expect((await ask({ field: 'expenseClaim.spentOn', about: 'usr_2' })).first).toEqual({
			on: '2025-04-01',
			why: 'before_books',
		});
	});

	it('opens for either right of a bill’s own page, and for nobody else', async () => {
		for (const right of ['expense_bill.create', 'accounts.post'])
			expect((await ask({ field: 'expenseBill.billDate' }, person(right))).field).toBe('expenseBill.billDate');
		await expect(ask({ field: 'expenseBill.billDate' }, person('cash.count'))).rejects.toBeInstanceOf(
			ForbiddenException,
		);
	});
});

describe('a set-off undone and stock moved between locations', () => {
	const staff = person('business.settle', 'transfer.create', 'accounts.post');
	const bounds = (field: DateFieldId, query: object, who = staff) =>
		setup().service.bounds({ field, ...query }, who, everywhere, NOW);
	const first = async (field: DateFieldId, query: object) => (await bounds(field, query)).first;
	const missing = async (field: DateFieldId, query: object) =>
		expect(bounds(field, query)).rejects.toBeInstanceOf(NotFoundException);

	it('a set-off is undone from its own day on, or from the day it was kept', async () => {
		const made = (on: string) => ({ on, why: 'before_event', event: 'set_off' });
		expect(await first('setOff.undoneOn', { record: 'biz_1', row: 'jv_1' })).toEqual(made('2026-05-06'));
		// 00:30 on 5 May in India, still the 4th in UTC.
		expect(await first('setOff.undoneOn', { record: 'biz_1', row: 'jv_old' })).toEqual(made('2026-05-05'));
		// Another business's, one that isn't there, and none named.
		await missing('setOff.undoneOn', { record: 'biz_2', row: 'jv_1' });
		await missing('setOff.undoneOn', { record: 'biz_1', row: 'jv_9' });
		await missing('setOff.undoneOn', { record: 'biz_1' });
	});

	it('stock is needed by a day from today to the planning horizon', async () => {
		expect(await bounds('transfer.neededBy', {}, person('transfer.create'))).toMatchObject({
			first: { on: '2026-05-08', why: 'before_now' },
			last: { on: '2027-05-08', why: 'beyond_horizon' },
		});
		// Somebody who only sends stock has the same calendar.
		expect((await bounds('transfer.neededBy', {}, person('transfer.manage'))).first?.on).toBe('2026-05-08');
	});

	it('a transfer’s e-way bill was made no later than now, to the minute, and ends when it likes', async () => {
		const packer = person('transfer.manage');
		const times = (field: DateFieldId, query: object, who = packer) =>
			setup({ law: RECORDS_LAW }).service.bounds({ field, ...query }, who, everywhere, NOW);
		expect(await times('transfer.ewayBillMadeAt', { record: 'tr_1' })).toMatchObject({
			grain: 'moment',
			first: { why: 'before_records' },
			last: { on: NOW.toISOString(), why: 'after_today' },
			shut: [],
		});
		expect(await times('transfer.ewayBillValidUntil', { record: 'tr_1' })).toMatchObject({
			grain: 'moment',
			first: null,
			last: null,
		});
		for (const query of [{ record: 'tr_9' }, {}])
			await expect(times('transfer.ewayBillMadeAt', query)).rejects.toBeInstanceOf(NotFoundException);
		// Asking for stock is no packing of it.
		await expect(
			times('transfer.ewayBillMadeAt', { record: 'tr_1' }, person('transfer.create')),
		).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('a carrier pays on or after the day the pieces were found missing', async () => {
		expect(await first('transfer.claimReceivedOn', { record: 'tr_1' })).toEqual({
			on: '2026-05-07',
			why: 'before_event',
			event: 'missing',
		});
		expect((await first('transfer.claimReceivedOn', { record: 'tr_2' }))?.why).toBe('before_books');
		await missing('transfer.claimReceivedOn', { record: 'tr_9' });
		await missing('transfer.claimReceivedOn', {});
	});
});

describe('the papers of an order, a refund that came back and the counter’s day', () => {
	const staff = person('edocs.generate', 'order.ship', 'refund.action', 'cash.count', 'accounts.post');
	const first = async (field: DateFieldId, query: object = { record: ORDER.id }, over = {}) =>
		(await setup({ law: RECORDS_LAW, ...over }).service.bounds({ field, ...query }, staff, everywhere, NOW)).first;
	const invoice = (id: string, date: string, over = {}) => ({
		id,
		date,
		status: 'issued',
		shipmentId: null,
		...over,
	});
	const afterInvoice = (on: string) => ({ on, why: 'before_event', event: 'invoice' });
	const afterOrder = { on: '2026-05-04', why: 'before_event', event: 'order' };

	it('a portal’s paper follows the tax invoice it is for; with none yet, the order', async () => {
		for (const field of ['eInvoice.ackDate', 'eWayBill.generatedOn', 'eWayBill.validUntil'] as const) {
			expect(await first(field)).toEqual(afterOrder);
			expect(await first(field, undefined, { invoices: [invoice('ti_2', '2026-05-06')] })).toEqual(
				afterInvoice('2026-05-06'),
			);
			expect(
				await first(field, undefined, { invoices: [invoice('ti_2', '2026-05-06', { status: 'cancelled' })] }),
			).toEqual(afterOrder);
			await expect(first(field, { record: 'ord_9' })).rejects.toBeInstanceOf(NotFoundException);
			await expect(first(field, {})).rejects.toBeInstanceOf(NotFoundException);
		}
	});

	it('an e-invoice is for the first invoice with no IRN, an e-way bill for the one waiting for its parcel', async () => {
		const sent = { shipmentId: 'shp_1' };
		// ti_1 has its IRN already.
		const three = [
			invoice('ti_1', '2026-05-05', sent),
			invoice('ti_2', '2026-05-06', sent),
			invoice('ti_3', '2026-05-07'),
		];
		expect(await first('eInvoice.ackDate', undefined, { invoices: three })).toEqual(afterInvoice('2026-05-06'));
		expect(await first('eWayBill.generatedOn', undefined, { invoices: three })).toEqual(afterInvoice('2026-05-07'));
		// Every one has its IRN, or its parcel: the latest.
		const [one] = three;
		expect(await first('eInvoice.ackDate', undefined, { invoices: [one] })).toEqual(afterInvoice('2026-05-05'));
		expect(await first('eWayBill.generatedOn', undefined, { invoices: three.slice(0, 2) })).toEqual(
			afterInvoice('2026-05-06'),
		);
	});

	it('a carrier’s own paper may be older than the e-way bill that names it, but never after today', async () => {
		const { service } = setup({ law: RECORDS_LAW });
		const paper = (query: object) =>
			service.bounds({ field: 'eWayBill.transportDocDate', ...query }, staff, everywhere, NOW);
		expect(await paper({ record: 'edoc_1' })).toMatchObject({
			first: { on: '2019-04-01', why: 'before_records' },
			last: { on: '2026-05-08', why: 'after_today' },
		});
		await expect(paper({ record: 'edoc_9' })).rejects.toBeInstanceOf(NotFoundException);
		await expect(paper({})).rejects.toBeInstanceOf(NotFoundException);
	});

	it('an e-way bill’s new end follows its making after Update vehicle, and its present end after Extend', async () => {
		const end = (field: DateFieldId, record: string) =>
			setup().service.bounds({ field, record }, staff, everywhere, NOW);
		expect(await end('eWayBill.partBValidUntil', 'edoc_1')).toMatchObject({
			grain: 'moment',
			first: { on: '2026-05-06T11:01:00.000Z', why: 'before_event', event: 'ewb_made' },
			last: null,
		});
		// Good to 11:59 pm of the 8th, which counts in full: a longer one ends from midnight on.
		expect(await end('eWayBill.extendedUntil', 'edoc_1')).toMatchObject({
			first: { on: '2026-05-08T18:30:00.000Z', why: 'before_event', event: 'ewb_over' },
			last: null,
		});
		for (const field of ['eWayBill.partBValidUntil', 'eWayBill.extendedUntil'] as const) {
			expect((await end(field, 'edoc_new')).first).toBeNull();
			await expect(end(field, 'edoc_9')).rejects.toBeInstanceOf(NotFoundException);
		}
	});

	it('a shipping bill follows the order: its invoice may be made only as the parcel leaves', async () => {
		expect(await first('shippingBill.date', undefined, { invoices: [invoice('ti_2', '2026-05-07')] })).toEqual(
			afterOrder,
		);
		await expect(first('shippingBill.date', { record: 'ord_9' })).rejects.toBeInstanceOf(NotFoundException);
	});

	it('money that came back follows the day the refund was paid, in India', async () => {
		const back = (record?: string) => first('refundUndo.cameBackOn', record ? { record } : {});
		const refund = (on: string) => ({ on, why: 'before_event', event: 'refund' });
		expect(await back('cn_2')).toEqual(refund('2026-05-07'));
		// A refund kept with no time: the note's own day.
		expect(await back('cn_3')).toEqual(refund('2026-05-06'));
		expect(await back('cn_4')).toEqual(refund('2026-05-05'));
		await expect(back('cn_8')).rejects.toBeInstanceOf(NotFoundException);
		await expect(back()).rejects.toBeInstanceOf(NotFoundException);
	});

	it('the day e-invoices start has no limit, and opens for who may see its page', async () => {
		const day = (who: AuthenticatedPrincipal) =>
			setup().service.bounds({ field: 'edocs.eInvoiceEnabledFrom' }, who, everywhere, NOW);
		for (const right of ['setting.index', 'edocs.settings'] as const)
			expect(await day(person(right))).toMatchObject({ meaning: 'validity', first: null, last: null, shut: [] });
		await expect(day(person('order.ship'))).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('the counter’s day goes back to the day before the books', async () => {
		expect(await first('counterSummary.date', {})).toEqual({ on: '2025-03-31', why: 'before_books' });
	});

	it('a paper leaf’s day is the paper’s own, for whoever sells: however old, whatever month is shut, never ahead', async () => {
		const { service } = setup({ locks: [lock('2026-04')], filings: [filed('2026-04')] });
		const day = (who: AuthenticatedPrincipal) => service.bounds({ field: 'paperLeaf.day' }, who, everywhere, NOW);
		expect(await day(person('cash.count'))).toMatchObject({
			first: { on: '2025-04-01', why: 'before_books' },
			last: { on: '2026-05-08', why: 'after_today' },
			shut: [],
		});
		await expect(day(person('order.ship'))).rejects.toBeInstanceOf(ForbiddenException);
		// Keyed late as money is: it was taken that day.
		expect(await service.check('paperLeaf.day', '2026-04-30', { person: null, now: NOW })).toEqual({
			date: '2026-04-30',
			keyedLate: 8,
			kind: 'money',
		});
	});
});

describe('what a step of the books follows, or may not pass', () => {
	const follows = (event: string, on: string | null) => ({ follows: [{ event, on }] });
	const precedes = (event: string, on: string | null) => ({ precedes: [{ event, on }] });

	it.each([
		['an entry that turns itself round, the day after its own', reverseOnFacts('2026-04-30'), 'after_voucher'],
		['a return filed, the day after its period', periodOverFacts('2026-04-30'), 'period_over'],
		['an order of the department, the day after the period it is about', orderedFacts('2026-04-30'), 'period_over'],
		['a TDS return, the day after its quarter', tdsFiledFacts('2026-04-30', null), 'period_over'],
	])('%s', (_what, facts, event) => {
		expect(facts).toEqual(follows(event, '2026-05-01'));
	});

	it.each([
		['an asset leaving, the day it was put to use', inUseFacts({ putToUseOn: '2026-04-10' }), 'put_to_use'],
		['the credit note for a sold asset, the sale', soldFacts('2026-04-10'), 'sold'],
		['an appeal, the order it is against', appealFacts('2026-04-10'), 'assessed'],
		['a decision, the appeal', decidedFacts({ appeal: { filedOn: '2026-04-10' } } as never), 'appealed'],
		[
			'a correction of a TDS return, what was filed last',
			tdsFiledFacts('2026-03-31', '2026-04-10'),
			'return_filed',
		],
		['a payment, its bill', billPaidFacts({ billDate: '2026-04-10' }), 'bill'],
		['a cheque coming back, the day it was received', receivedFacts('2026-04-10'), 'received'],
		['the use of a recharge, the first bill for one', prepaidUseFacts('2026-04-10'), 'bill'],
		['the supplier’s credit note, their bill', supplierNoteFacts({ billDate: '2026-04-10' }), 'bill'],
		// 00:30 in India on the 10th is still the 9th in London.
		['a settlement, the day the goods went back', sentBackFacts({ sentAt: '2026-04-09T19:00:00Z' }), 'sent_back'],
	])('%s', (_what, facts, event) => {
		expect(facts).toEqual(follows(event, '2026-04-10'));
	});

	it.each([
		[
			'the last return filed elsewhere, the first one here',
			beforeReturnFacts('2026-01'),
			'before_return',
			'2025-12',
		],
		['the month a self-invoice is for, its supply', suppliedMonthFacts('2026-04-10'), 'supplied', '2026-04-10'],
		['an opening balance, the books’ first day', openingFacts('2026-04-01'), 'books_eve', '2026-03-31'],
		['the signing of a one-off agreement, the set-off', signedFacts('2026-04-10'), 'set_off', '2026-04-10'],
	])('%s', (_what, facts, event, on) => {
		expect(facts).toEqual(precedes(event, on));
	});

	it('a demand is paid after the order, and what the decision left after the decision', () => {
		const paid = (order: string | null, decided: string | null) =>
			demandPaidFacts({
				order: order && { date: order },
				decision: decided && { decidedOn: decided },
			} as never).follows?.map(({ on }) => on);
		expect(paid('2026-03-05', '2026-04-10')).toEqual(['2026-03-05', '2026-04-10']);
		expect(paid(null, null)).toEqual([null, null]);
		expect(decidedFacts({ appeal: null } as never)).toEqual(follows('appealed', null));
	});

	it('an advance goes on a bill after both: the bill is owed, and money was paid ahead', () => {
		const events = (facts: { follows?: readonly object[] }) => facts.follows;
		expect(events(setOffFacts({ billDate: '2026-04-10' }, '2026-04-02'))).toEqual([
			{ event: 'bill', on: '2026-04-10' },
			{ event: 'advance', on: '2026-04-02' },
		]);
		const owed = entryOwedFacts({ billDate: '2026-04-10', goodsReceivedOn: '2026-04-12' });
		expect(events(advanceUseFacts(owed, '2026-04-02'))).toEqual([
			{ event: 'bill', on: '2026-04-10' },
			{ event: 'supplied', on: '2026-04-12' },
			{ event: 'advance', on: '2026-04-02' },
		]);
		expect(events(advanceUseFacts({}, null))).toEqual([{ event: 'advance', on: null }]);
	});
});

describe('a day the books are only looked at on', () => {
	const days = (posted: string[] = []) =>
		new BooksViewDays(setup().service, {
			postedDays: async () => posted.map((first) => ({ first }) as PostedDays),
		});

	it('is refused after today and before anything stands, for anybody, by the name the route gives it', async () => {
		await expect(days().check('2026-05-08', 'asAt', NOW)).resolves.toBeUndefined();
		expect(await refusal(days().check('2026-05-09', 'asAt', NOW))).toMatchObject({
			code: 'date_after_today',
			path: 'asAt',
			params: { field: 'booksView.asAt', boundary: '2026-05-08' },
		});
		expect(await refusal(days().check('2025-03-30', 'day', NOW))).toMatchObject({ code: 'date_before_books' });
		// An entry of that day still stands, so it can be looked at.
		await expect(days(['2025-03-30']).check('2025-03-30', 'day', NOW)).resolves.toBeUndefined();
		// By the server's own clock when no moment is given.
		expect(await refusal(days().check('9999-01-01', 'day'))).toMatchObject({ code: 'date_after_today' });
	});

	it('is judged at both ends of a report, in days or in months, and the two in order', async () => {
		const range = (from: string, to: string, field?: 'booksView.month') =>
			days().checkRange({ from, to }, field, NOW);
		await expect(range('2025-03-31', '2026-05-08')).resolves.toBeUndefined();
		await expect(range('2025-03', '2026-05', 'booksView.month')).resolves.toBeUndefined();
		expect(await refusal(range('2026-05-02', '2026-05-01'))).toMatchObject({
			code: 'date_before_start',
			path: 'to',
		});
		expect(await refusal(range('2025-02', '2026-05', 'booksView.month'))).toMatchObject({
			code: 'date_before_books',
			path: 'from',
		});
		expect(await refusal(days().checkRange({ from: '2025-04-01', to: '9999-01-01' }))).toMatchObject({
			code: 'date_after_today',
			path: 'to',
		});
	});
});

describe('the check a write makes', () => {
	const record = shippedOnFacts(ORDER);
	const seller = datePersonOf(person('order.ship'));

	it('takes a day that works and hands back its stamp for the audit row', async () => {
		const { service } = setup();
		const stamp = await service.check('order.shippedOn', '2026-05-05', { person: seller, record, now: NOW });
		expect(stamp).toEqual({ date: '2026-05-05', keyedLate: 3, kind: 'delivery' });
		const row = { parcel: 'P1', date: '2026-05-05', keyedLate: 3 };
		expect(stamped({ parcel: 'P1' }, stamp)).toEqual({ ...row, lateKind: 'delivery' });
		expect(stamped({ parcel: 'P1' }, stamp && { ...stamp, kind: null })).toEqual(row);
		expect(stamped({ parcel: 'P1' }, null)).toEqual({ parcel: 'P1' });
		// What the list of late entries shows goes along only when the day has a level and was keyed after it.
		const late = {
			what: 'shipped',
			documentId: 'ord_1',
			number: 'P1',
			party: 'Ananya Das',
			amountPaise: null,
			locationId: null,
			voucherId: null,
			reason: null,
		};
		expect(stamped({ parcel: 'P1' }, stamp, late)).toEqual({ ...row, lateKind: 'delivery', late });
		expect(stamped({ parcel: 'P1' }, stamp && { ...stamp, kind: null }, late)).toEqual(row);
		expect(stamped({ parcel: 'P1' }, stamp && { ...stamp, keyedLate: 0 }, late)).toEqual({
			...row,
			keyedLate: 0,
			lateKind: 'delivery',
		});
		expect(stamped({ parcel: 'P1' }, null, late)).toEqual({ parcel: 'P1' });
	});

	it('takes an unchanged day whatever the limits say now, with no stamp: nothing was keyed', async () => {
		const { service } = setup();
		const how = { person: seller, record, saved: '2026-05-01', now: NOW };
		expect(await service.check('order.shippedOn', '2026-05-01', how)).toBeNull();
		expect(await service.check('order.shippedOn', '2026-05-06', how)).toMatchObject({ keyedLate: 2 });
	});

	it('refuses with the day sent, the limit crossed and the days that would work, by the older code', async () => {
		const { service } = setup();
		const check = service.check('order.shippedOn', '2026-05-02', {
			person: seller,
			record,
			now: NOW,
			path: 'shipped.shippedOn',
		});
		expect(await refusal(check)).toEqual({
			status: 400,
			code: 'shipped_on_before_order',
			path: 'shipped.shippedOn',
			message:
				'2026-05-02 is before the day it follows (2026-05-04). Days that work: from 2026-05-04 to 2026-05-08.',
			params: {
				field: 'order.shippedOn',
				sent: '2026-05-02',
				boundary: '2026-05-04',
				why: 'before_event',
				event: 'order',
				first: '2026-05-04',
				last: '2026-05-08',
				today: '2026-05-08',
			},
		});
		expect(
			await refusal(
				service.check('order.deliveredOn', '2026-05-04', {
					person: null,
					record: deliveredOnFacts(ORDER, [{ shippedOn: '2026-05-05' }]),
					now: NOW,
				}),
			),
		).toMatchObject({ code: 'delivered_before_shipped', path: 'deliveredOn', params: { event: 'shipped' } });
	});

	it('goes by the clock of the server when no moment is given', async () => {
		const { service } = setup();
		expect(await refusal(service.check('order.shippedOn', '9999-01-01', { person: null }))).toMatchObject({
			code: 'shipped_on_after_today',
		});
	});

	it('a year closed while the calendar was open refuses the save: nothing is kept between the two', async () => {
		const years: object[] = [];
		const { service } = setup({ years });
		const how = { person: seller, record: {}, now: NOW };
		expect(await service.check('order.orderedOn', '2026-03-20', how)).toMatchObject({ kind: null });
		years.push({ year: '2025-26', closedAt: '2026-05-08T04:00:00.000Z' });
		expect(await refusal(service.check('order.orderedOn', '2026-03-20', how))).toMatchObject({
			code: 'date_year_closed',
			message: expect.stringContaining('is in a closed year'),
			params: { boundary: '2026-03-31', first: '2026-04-01', last: '2026-05-08' },
		});
		// The day it leaves lies in the closed year: the saved day is the one that can't change.
		expect(
			await refusal(service.check('order.orderedOn', '2026-05-02', { ...how, saved: '2026-03-20' })),
		).toMatchObject({ params: { sent: '2026-03-20', leaves: 1 } });
	});

	it('says why when no day works at all', async () => {
		const { service } = setup({ booksStartOn: '2026-05-01', locks: [lock('2026-05')] });
		const how = { person: seller, record: {}, now: NOW };
		expect(
			await withRule({ shut: 'refuses', part: 'sales' }, () =>
				refusal(service.check('order.orderedOn', '2026-05-06', how)),
			),
		).toEqual({
			status: 400,
			code: 'date_month_locked',
			path: 'orderedOn',
			message: '2026-05-06 is in a locked month (2026-05-31). No day works now: 2026-05-31 is in a locked month.',
			params: {
				field: 'order.orderedOn',
				sent: '2026-05-06',
				boundary: '2026-05-31',
				none: 'month_locked',
				noneOn: '2026-05-31',
			},
		});
	});

	it('a start of now passes while the form was open, an end before it does not', async () => {
		const { service } = setup();
		const ids = { from: 'saleEvent.startsAt', to: 'saleEvent.endsAt' } as const;
		const range = (from: string | null, to: string | null, saved = {}) =>
			service.checkRange(ids, { from, to }, { person: seller, now: NOW, saved, paths: { to: 'end' } });
		await expect(range('2026-05-08T04:50:00.000Z', '2026-05-10T04:50:00.000Z')).resolves.toBeUndefined();
		await expect(
			range('2026-05-01T04:50:00.000Z', null, { from: '2026-05-01T04:50:00Z' }),
		).resolves.toBeUndefined();
		expect(await refusal(range('2026-05-08T03:50:00.000Z', null))).toMatchObject({
			code: 'date_before_now',
			path: 'startsAt',
		});
		expect(await refusal(range('2026-05-10T04:50:00.000Z', '2026-05-09T04:50:00.000Z'))).toMatchObject({
			code: 'date_before_start',
			path: 'end',
		});
		await expect(service.checkRange(ids, { from: null, to: null }, { person: null })).resolves.toBeUndefined();
	});
});

describe('a day that is kept whatever it says', () => {
	it('is told what is wrong with it, by the clock of the moment, and is not refused', async () => {
		const { service } = setup();
		const record = shippedOnFacts(ORDER);
		expect(await service.problem('order.shippedOn', '2026-05-05', { person: null, record, now: NOW })).toBeNull();
		expect(await service.problem('order.shippedOn', '2999-01-01', { person: null, record })).toMatchObject({
			why: 'after_today',
		});
	});
});

describe('a refusal of the role’s limit names who may enter it', () => {
	/** An advance given on 30 April, recorded on 8 May by somebody who doesn't post by hand. */
	const limited = (over: Parameters<typeof setup>[0]) =>
		refusal(
			setup(over).service.check('payroll.advanceGivenOn', '2026-04-30', {
				person: datePersonOf(person('payroll.post')),
				now: NOW,
			}),
		);

	it('the people who hold the step’s right and post by hand too, three at most', async () => {
		const holders = {
			'accounts.post': ['u_ravi', 'u_moulik', 'u_long', 'u_sunita', 'u_books'],
			'payroll.post': ['u_sunita', 'u_moulik', 'u_counter', 'u_long', 'u_ravi'],
		};
		const names = { u_ravi: 'Ravi', u_moulik: 'Moulik', u_sunita: 'Sunita', u_long: 'A'.repeat(60) };
		expect(await limited({ holders, names })).toMatchObject({
			code: 'date_past_role_limit',
			params: { ask: `${'A'.repeat(36)}, Moulik, Ravi`, first: '2026-05-01', boundary: '2026-05-01' },
		});
	});

	it('nobody is named when nobody holds both', async () => {
		const refused = await limited({ holders: { 'accounts.post': ['u_books'], 'payroll.post': ['u_counter'] } });
		expect(refused['code']).toBe('date_past_role_limit');
		expect(refused['params']).not.toHaveProperty('ask');
	});

	it('a purchase entry’s calendar is a draft’s, and its posting names who may post an older day', async () => {
		const id = 'purchase.goodsReceivedOn';
		const holders = {
			'accounts.post': ['u_asha', 'u_moulik'],
			'purchase.create': ['u_moulik', 'u_mina'],
			'purchase.post': ['u_asha', 'u_moulik', 'u_mina'],
		};
		const { service } = setup({ holders, names: { u_asha: 'Asha', u_moulik: 'Moulik', u_mina: 'Mina' } });
		for (const right of ['purchase.create', 'purchase.post'] as const) {
			const { first } = await service.bounds({ field: id }, person(right), everywhere, NOW);
			expect(first).toEqual({ on: '2025-04-01', why: 'before_books' });
		}
		const posted = { person: datePersonOf(person('purchase.post')), now: NOW };
		expect(await refusal(service.check(id, '2026-04-28', posted))).toMatchObject({
			code: 'date_past_role_limit',
			path: 'goodsReceivedOn',
			params: { ask: 'Asha, Moulik', first: '2026-05-01' },
		});
	});
});

describe('what a refusal carries', () => {
	const problem = (over: object) =>
		({ why: 'before_event', sent: '2026-05-01', boundary: '2026-05-04', event: 'order', ...over }) as DateProblem;

	it('never more than the eight values the API’s answer lets through', () => {
		const fields: DateFieldId[] = [
			'order.shippedOn',
			'order.deliveredOn',
			'order.orderedOn',
			'payroll.statutoryPaidOn',
		];
		const open = { works: { first: '2026-05-04', last: '2026-05-08' } };
		const none = { works: null, none: { on: '2026-05-31', why: 'before_event', event: 'shipped' } };
		for (const id of fields)
			for (const why of DateWhy.options)
				for (const rest of [open, none]) {
					// Only a day that follows another names an event; only a shut month holds a saved day.
					const event = why.endsWith('_event') ? 'order' : undefined;
					const leaves = /month|year|gst|payroll/.test(why) ? true : undefined;
					const { issues } = dateRefused(id, problem({ why, event, leaves, ...rest }), {
						path: 'x',
						today: '2026-05-08',
						...(why === 'past_role_limit' ? { ask: 'Moulik' } : {}),
					}).getResponse() as { issues: { params: object }[] };
					expect(Object.keys(issues[0]?.params ?? {}).length).toBeLessThanOrEqual(8);
				}
	});

	it('reads a limit on one side only, or on none', () => {
		const said = (works: { first: string | null; last: string | null }) =>
			(
				dateRefused('order.orderedOn', problem({ why: 'not_a_day', boundary: null, event: undefined, works }), {
					path: 'x',
					today: '2026-05-08',
				}).getResponse() as { issues: { message: string }[] }
			).issues[0]?.message;
		expect(said({ first: '2026-05-04', last: null })).toContain('Days that work: from 2026-05-04.');
		expect(said({ first: null, last: '2026-05-08' })).toContain('Days that work: to 2026-05-08.');
		expect(said({ first: null, last: null })).toBe(
			'2026-05-01 is not a day the calendar has. Days that work: any.',
		);
	});
});
