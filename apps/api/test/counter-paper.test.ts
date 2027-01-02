import type { OrderLine } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { CounterPaperService, type SaleLeaf } from '../src/counter/counter-paper.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('counter_problem_', 'pbk_problem_', 'cash_problem_');

/** What only a sale from a paper book asks at the counter (date rules, version 2, pictures 3 and 4). */

const NOW = new Date('2026-12-14T06:00:00.000Z');
const BOOK = {
	id: 'pb_hb',
	locationId: 'loc_gar',
	gstRegistrationId: 'gst_wb',
	prefix: 'HB/',
	firstLeaf: 1,
	lastLeaf: 100,
	digits: 4,
};
const LEAF = {
	book: BOOK,
	leaf: 41,
	number: 'HB/0041',
	registration: { id: 'gst_wb', gstin: '19AAAPS4321Q1ZN' },
	day: '2026-11-28',
	stamp: null,
	mayPostWhenClosed: false,
} as unknown as SaleLeaf;
const FACT = { variantId: 'v_ban', sku: 'BAN-1' };
type BookDay = { postOn: string | null; why: string | null };

function setup(
	options: {
		/** The day the books take each kind of paper. */
		day?: (types: string[]) => BookDay;
		lacking?: { fact: typeof FACT; quantity: number }[];
		eInvoices?: boolean;
		bills?: unknown[];
		boxes?: unknown[];
		/** The cash sheets, by box. */
		sheets?: Record<string, unknown>;
		/** The returns that take the leaf, when its own month's are closed. */
		months?: { reportedIn?: string; taxIn?: string };
		/** The day the GSTR-1 of the leaf's own month was filed. */
		filedOn?: string | null;
	} = {},
) {
	const monthsFor = vi.fn(async (..._asked: unknown[]) => options.months ?? {});
	const preview = vi.fn(async (..._asked: unknown[]) => ({ ...options.months, filedOn: options.filedOn ?? null }));
	const bookDayFor = vi.fn(async (day: string, types: string[]) =>
		options.day ? options.day(types) : { postOn: day, why: null },
	);
	const entered = vi.fn(async () => undefined);
	const bringIn = vi.fn(async () => []);
	const service = new CounterPaperService(
		{
			leafToEnter: vi.fn(async (_id: string, leaf: number) => ({ ...LEAF, leaf })),
			entered,
			refusal: async (error: unknown) => error,
		} as never,
		{ check: vi.fn(async () => ({ keyedLate: true })) } as never,
		{ bookDayFor } as never,
		{ routingLines: async () => [{ variantId: 'v_ban', quantity: 1 }] } as never,
		{ lacking: async () => options.lacking ?? [], bringIn } as never,
		{ eInvoiceEnabled: async () => options.eInvoices ?? false } as never,
		{ monthsFor, preview } as never,
		{ listForGstin: async () => options.bills ?? [] } as never,
		{
			boxes: async () => options.boxes ?? [],
			lastSheetOn: async (id: string) => options.sheets?.[id] ?? null,
		} as never,
	);
	return { service, bookDayFor, entered, bringIn, monthsFor, preview };
}
const principal = (...permissions: string[]) => ({ userId: 'adm_priya', permissions }) as AuthenticatedPrincipal;
/** The refusal's status and first issue. */
async function refusal(work: () => unknown) {
	const error = (await Promise.resolve()
		.then(work)
		.then(
			() => null,
			(e: unknown) => e,
		)) as { status: number; response: { issues: { code: string; params?: object }[] } } | null;
	const issue = error?.response.issues[0];
	return error && { status: error.status, code: issue?.code, params: issue?.params };
}

describe('a leaf opened at the counter', () => {
	it('is read with or without its zeros, and says whether its person may post into a closed month', async () => {
		const { service } = setup();
		const paper = { bookId: 'pb_hb', leaf: '0041', day: '2026-11-28' };
		expect(await service.open(paper, 'loc_gar', principal('cash.count'), NOW)).toMatchObject({
			leaf: 41,
			day: '2026-11-28',
			stamp: { keyedLate: true },
			mayPostWhenClosed: false,
		});
		expect(await service.open(paper, 'loc_gar', principal('accounts.lock'), NOW)).toMatchObject({
			mayPostWhenClosed: true,
		});
	});

	it('is refused for a business only while its e-invoices must be registered', async () => {
		const gstin = '27AAPFU0939F1ZV';
		expect(await refusal(() => setup({ eInvoices: true }).service.refuseBusiness(LEAF, gstin))).toEqual({
			status: 400,
			code: 'counter_paper_business_buyer',
			params: undefined,
		});
		expect(await refusal(() => setup({ eInvoices: true }).service.refuseBusiness(LEAF, ''))).toBeNull();
		expect(await refusal(() => setup().service.refuseBusiness(LEAF, gstin))).toBeNull();
	});
});

describe('the day the books take a leaf', () => {
	it('is asked for the sale, and for stock too only when pieces have to come in', async () => {
		const plain = setup();
		await plain.service.booksFor(LEAF, [], NOW);
		expect(plain.bookDayFor).toHaveBeenCalledWith('2026-11-28', ['taxInvoice'], 'gst_wb', false, '2026-12-14');
		const short = setup({ lacking: [{ fact: FACT, quantity: 1 }] });
		await short.service.booksFor(LEAF, [], NOW);
		expect(short.bookDayFor.mock.calls[0]?.[1]).toEqual(['taxInvoice', 'stockAdjustment']);
	});

	it('is refused when no month takes it, or when it is no longer the one the screen showed', async () => {
		const { service } = setup();
		const books = (postOn: string | null, why: 'gst_filed' | 'period_locked') => ({ postOn, why, lacking: [] });
		expect(await refusal(() => service.agreed(books(null, 'period_locked'), '2026-12-01'))).toMatchObject({
			status: 400,
			code: 'voucher_problem:period_locked',
		});
		expect(await refusal(() => service.agreed(books('2027-01-01', 'gst_filed'), '2026-12-01'))).toEqual({
			status: 409,
			code: 'counter_paper_day_moved',
			params: { day: '2027-01-01' },
		});
		expect(await refusal(() => service.agreed(books('2026-12-01', 'gst_filed'), '2026-12-01'))).toBeNull();
	});

	it('is the invoice’s and the found pieces’ together, with the returns asked in the sale’s own transaction', async () => {
		const months = { reportedIn: '2026-12' };
		const { service, monthsFor } = setup({ months });
		const context = { tx: 1 } as never;
		const books = { postOn: '2026-12-01', why: 'gst_filed' as const, lacking: [] };
		const invoice = {
			number: 'HB/0041',
			day: '2026-11-28',
			booksOn: '2026-12-01',
			months,
			mayPostWhenClosed: false,
		};
		expect(await service.invoiceOf(LEAF, books, '2026-12-01', context, NOW)).toEqual(invoice);
		expect(monthsFor.mock.calls).toEqual([['gst_wb', '2026-11-28', context, NOW]]);
		const lacking = [{ fact: FACT, quantity: 1 }] as never;
		expect(await service.invoiceOf(LEAF, { ...books, lacking }, '2026-12-01', context, NOW)).toEqual({
			...invoice,
			alongside: 'stockAdjustment',
		});
	});

	it.each([
		['its own while the month takes it', { postOn: '2026-11-28', why: null }, null],
		['the first open day when it doesn’t', { postOn: '2026-12-01', why: 'period_locked' }, '2026-12-01'],
	])('for its money is %s', async (_what, day, expected) => {
		const { service, bookDayFor } = setup({ day: () => day });
		expect(await service.moneyBooksOn(LEAF, NOW)).toBe(expected);
		expect(bookDayFor.mock.calls[0]?.[1]).toEqual(['orderPayment']);
	});

	it('for its money is refused when no month takes that', async () => {
		const { service } = setup({ day: () => ({ postOn: null, why: 'period_locked' }) });
		expect(await refusal(() => service.moneyBooksOn(LEAF, NOW))).toMatchObject({
			code: 'voucher_problem:period_locked',
		});
	});
});

describe('the cash of a leaf', () => {
	const box = { id: 'box_till', ledgerId: 'led_till', locationId: 'loc_gar', kind: 'day_sheet', active: true };

	it('goes to the shop’s day-sheet box, whose sheet needn’t be open', async () => {
		const boxes = [
			{ ...box, id: 'box_petty', ledgerId: 'led_petty', kind: 'fixed_float' },
			{ ...box, id: 'box_old', ledgerId: 'led_old', active: false },
			{ ...box, id: 'box_far', ledgerId: 'led_far', locationId: 'loc_far' },
			box,
		];
		expect(await setup({ boxes }).service.till('loc_gar', '2026-11-28')).toBe('led_till');
	});

	it('goes to the one of two such boxes whose sheet counted the day, else to the first', async () => {
		const boxes = [box, { ...box, id: 'box_two', ledgerId: 'led_two' }];
		const closed = (date: string) => ({ status: 'closed', date, closedAt: `${date}T14:00:00.000Z` });
		const till = (sheets: Record<string, unknown>) =>
			setup({ boxes, sheets }).service.till('loc_gar', '2026-11-28');
		expect(await till({ box_till: closed('2026-11-20'), box_two: closed('2026-11-28') })).toBe('led_two');
		expect(await till({ box_till: closed('2026-11-28'), box_two: closed('2026-11-28') })).toBe('led_till');
		expect(await till({ box_two: closed('2026-11-20') })).toBe('led_till');
	});

	it('is refused when the shop has no such box', async () => {
		expect(await refusal(() => setup().service.till('loc_gar', '2026-11-28'))).toMatchObject({
			code: 'cash_box_not_found',
		});
	});
});

describe('where a leaf goes, for the counter’s card', () => {
	const lines = [{ lineId: 'a' }] as OrderLine[];

	it.each([
		['gst_filed', 'gst_filed'],
		['period_locked', 'month_locked'],
		['period_closed_for_staff', 'month_closed'],
	])('says %s as %s', async (why, shown) => {
		const { service } = setup({ day: () => ({ postOn: '2026-12-01', why }) });
		expect(await service.plan(LEAF, [], 0, NOW)).toEqual({
			number: 'HB/0041',
			booksOn: '2026-12-01',
			why: shown,
			laterReturn: null,
			repeat: null,
		});
	});

	it.each([
		['nothing while its own month’s return takes it', {}, null, null],
		[
			'the later one and the day its own was filed',
			{ reportedIn: '2026-12', taxIn: '2026-12' },
			'2026-12-11',
			'2026-12',
		],
		['the later one, its own being only approved here', { reportedIn: '2026-12' }, null, '2026-12'],
		['none, once the time to add it is over', { reportedIn: 'none', taxIn: 'none' }, '2025-12-11', null],
	])('names of its return %s', async (_what, months, filedOn, month) => {
		const { service, preview } = setup({ months, filedOn });
		const { laterReturn } = await service.plan(LEAF, [], 0, NOW);
		expect(laterReturn).toEqual('reportedIn' in months ? { month, filedOn } : null);
		expect(preview.mock.calls).toEqual([['gst_wb', '2026-11-28', NOW]]);
	});

	it('names an issued bill of the same shop, day and amount, and no other', async () => {
		const bill = {
			id: 'ti_1',
			number: 'TI/26-27/000151',
			orderId: 'ord_1',
			status: 'issued',
			locationId: 'loc_gar',
			totalINR: 5_250,
		};
		const repeat = async (over: object) =>
			(await setup({ bills: [{ ...bill, ...over }] }).service.plan(LEAF, lines, 5_250, NOW)).repeat;
		expect(await repeat({})).toEqual({ number: 'TI/26-27/000151', orderId: 'ord_1' });
		expect(await repeat({ status: 'cancelled' })).toBeNull();
		expect(await repeat({ locationId: 'loc_far' })).toBeNull();
		expect(await repeat({ totalINR: 5_251 })).toBeNull();
	});
});

describe('the leaf’s own line', () => {
	it('keeps the items that came in as found, to be counted again', async () => {
		const { service, entered, bringIn } = setup();
		const books = {
			postOn: '2026-12-01',
			why: null,
			lacking: [{ fact: FACT, quantity: 2 }] as never,
		};
		const sale = {
			orderId: 'ord_1',
			orderNumber: 'ST-2611-000001',
			invoiceId: 'ti_1',
			reportedIn: '2026-12',
		};
		await service.bringIn(LEAF, books, '2026-12-01', 'adm_priya', {}, NOW);
		expect(bringIn).toHaveBeenCalledWith(
			books.lacking,
			{
				number: 'HB/0041',
				locationId: 'loc_gar',
				booksOn: '2026-12-01',
				key: 'leaf:pb_hb:41',
				mayPostWhenClosed: false,
			},
			'adm_priya',
			{},
			NOW,
		);
		await service.entered(LEAF, books, sale, 'adm_priya', NOW.toISOString(), {});
		await service.entered(LEAF, { ...books, lacking: [] }, sale, 'adm_priya', NOW.toISOString(), {});
		expect(entered.mock.calls.map((call: unknown[]) => call[1])).toEqual([
			{
				...sale,
				countAgain: [{ variantId: 'v_ban', locationId: 'loc_gar', units: 2, countedIn: null }],
			},
			sale,
		]);
	});
});
