import { Reflector } from '@nestjs/core';
import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import type { TaxRuleEntry } from '@saha-textile/contracts';
import { DuplicateOrderKeyError, GST_LAW, entryTestedOn } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { CounterController } from '../src/counter/counter.controller';
import { CounterModule } from '../src/counter/counter.module';
import { CounterSalesService, counterAddress, counterLines } from '../src/counter/counter-sales.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('counter_problem_', 'ret_problem_', 'cash_problem_', 'pbk_problem_');

/** Counter mode (accounts brief P1, P2): a sale over a store's counter, invoiced and paid at once. */

const NOW = new Date('2026-11-23T06:10:00.000Z');
const STORE = {
	id: 'loc_gar',
	name: 'Gariahat store',
	active: true,
	address: '12 Rashbehari',
	city: 'Kolkata',
	stateCode: '19',
	pin: '700029',
};
const line = (id: string, price: number, qty = 1) => ({
	lineId: id,
	productId: `p_${id}`,
	variationId: null,
	title: `Item ${id}`,
	sku: `SKU-${id}`,
	quantity: qty,
	soldBy: 'piece',
	imageUrl: null,
	unitPriceINR: price,
	unitPrice: price,
	lineTotal: price * qty,
	lineTotalINR: price * qty,
	mrpINR: id === 'a' ? price + 100 : null,
	setHeading: null,
	children: [],
	addOnsZonePriced: false,
	addons: [],
	options: [],
	measurements: [],
});

function setup(
	options: {
		limit?: number | null;
		openSheet?: boolean;
		clearing?: boolean;
		customer?: boolean;
		scope?: string[] | null;
		problem?: string | null;
		/** Revision 9 (F3): Settings › Payment methods (left out: not wired). */
		methods?: unknown;
		/** RS-GST's entries the rule 46 address limit is read from (the shipped ones when left out). */
		law?: readonly TaxRuleEntry[];
		/** The bill already made under the write's key, with its payments. */
		made?: { order: unknown; payments: unknown[] };
		/** How many times the next order number turns out to be given already. */
		numberTaken?: number;
		/** The salesman's service is not wired. */
		noCommission?: boolean;
		/** What a sale from a paper book asks its leaf (left out: not wired). */
		paper?: ReturnType<typeof leafRules>;
	} = {},
) {
	const saved: unknown[] = [];
	const posted: unknown[] = [];
	/** What the books were told of each payment beside it. */
	const told: unknown[] = [];
	const moves: string[] = [];
	const skipOrderNumber = vi.fn(async () => undefined);
	const issueAtCounter = vi.fn(async (order: { orderNumber: string }) => ({
		id: 'inv_1',
		number: 'TI/26-27/000151',
		order,
	}));
	let taken = options.numberTaken ?? 0;
	let n = 0;
	const price = vi.fn(async (input: { lines: unknown[] }) => ({
		lines: [{ ...line('a', 1250), problem: options.problem ?? null }, line('b', 350, 2)].slice(
			0,
			input.lines.length,
		),
		subtotalINR: input.lines.length === 1 ? 1250 : 1950,
	}));
	const service = new CounterSalesService(
		{ price } as never,
		{
			reserve: vi.fn(async () => void moves.push('reserve')),
			sell: vi.fn(async (_order: unknown, lines: { held: boolean; lineId?: string }[]) => {
				moves.push(`sell:${lines.every((l) => l.held)}`);
				// The cost each piece left at, as the stock store answers.
				return new Map(lines.flatMap((l) => (l.lineId ? [[l.lineId, 2500] as const] : [])));
			}),
		} as never,
		{
			issueAtCounter,
			listForOrder: async () => [{ id: 'inv_1', number: 'TI/26-27/000151' }],
		} as never,
		{
			paymentReceived: vi.fn(
				async (payment: unknown, _order: unknown, _context: unknown, _by: unknown, how: unknown) => {
					posted.push(payment);
					told.push(how);
				},
			),
		} as never,
		{
			chart: async () => ({
				ledgers:
					options.clearing === false
						? []
						: [{ id: 'led_upi', active: true, systemKey: 'upi_card_clearing', roles: [] }],
			}),
		} as never,
		{
			orderNumber: async () => {
				if (taken-- > 0) throw new DuplicateOrderKeyError('orderNumber');
				return 'ST-2611-000001';
			},
			skipOrderNumber,
			issue: async () => `RC/26-27/00000${++n}`,
		} as never,
		{
			limitOn: async () => (options.limit === undefined ? 200_000 : options.limit),
			ruleOn: vi.fn(async (_code: string, key: string, day: string, opts: { testedOn: 'invoice_date' }) => {
				const entry = entryTestedOn(options.law ?? GST_LAW.entries, key, { date: opts.testedOn, day });
				return entry ? { entry } : null;
			}),
		} as never,
		{
			access: async (principal?: { userId: string }) => ({
				userId: principal?.userId ?? null,
				all: options.scope === undefined || options.scope === null,
				locationIds: options.scope ?? [],
			}),
		} as never,
		{
			create: vi.fn(async (order: unknown) => order),
			findByIdempotencyKey: async () => options.made?.order ?? null,
		} as never,
		{
			save: vi.fn(async (payment: unknown) => void saved.push(payment)),
			listByOrder: async () => options.made?.payments ?? saved,
		} as never,
		{
			findByPhone: async () =>
				options.customer ? { id: 'cus_1', displayName: 'Shreya Ghosh', email: 's@example.test' } : null,
			findById: async (id: string) => ({
				id,
				displayName: 'Shreya Ghosh',
				email: 's@example.test',
				status: id === 'cus_gone' ? 'deleted' : 'active',
			}),
		} as never,
		{ list: async () => [STORE, { ...STORE, id: 'loc_old', active: false }] } as never,
		{
			boxes: async () => [
				{ id: 'box_petty', ledgerId: 'led_petty', locationId: 'loc_gar', kind: 'fixed_float', active: true },
				{ id: 'box_till', ledgerId: 'led_till', locationId: 'loc_gar', kind: 'day_sheet', active: true },
			],
			openSheet: async (boxId: string) =>
				options.openSheet === false ? null : boxId === 'box_till' ? { id: 'sh1' } : null,
		} as never,
		{ withTransaction: (work: (context: object) => Promise<unknown>) => work({}) } as never,
		new LibphonenumberPhoneCodes(),
		(options.methods ?? null) as never,
		// Salesman and commission: every counter sale names one of the shop's staff; commission is off in these cases.
		(options.noCommission
			? null
			: {
					salesmanAt: async (id: string | undefined) => {
						if (!id) throw new Error('counter_salesman_needed');
						return { id, name: 'Sohini Pal', code: 'E015', designation: 'Sales' };
					},
					withCategories: async (lines: unknown[]) => lines,
					ready: async () => null,
					decide: async () => ({ on: false, ruleSetId: null }),
					earn: async () => undefined,
				}) as never,
		null,
		null,
		(options.paper ?? null) as never,
	);
	return { service, price, saved, posted, told, moves, skipOrderNumber, issueAtCounter };
}

/** The leaf of 20 November, keyed on the 23rd. */
const LEAF_STAMP = { date: '2026-11-20', keyedLate: 3, kind: 'money' };

/** A leaf's own rules (`CounterPaperService`), as they answer for leaf HB/0041 of 20 November with nothing missing. */
function leafRules() {
	return {
		open: vi.fn(async ({ day }: { day: string }) => ({
			book: { id: 'pb_hb' },
			leaf: 41,
			number: 'HB/0041',
			day,
			stamp: LEAF_STAMP,
			mayPostWhenClosed: false,
		})),
		refuseBusiness: vi.fn(async () => undefined),
		piecesOf: async () => [],
		moneyBooksOn: async () => null,
		booksFor: vi.fn(async () => ({ postOn: '2026-11-20', why: null, lacking: [] })),
		agreed: vi.fn(),
		bringIn: vi.fn(async () => []),
		invoiceOf: async () => ({ number: 'HB/0041' }),
		till: async () => 'led_till_leaf',
		entered: vi.fn(async () => undefined),
		refusal: async (error: unknown) => error,
	};
}

const principal = { userId: 'adm_priya' } as never;
const sale = (patch: Record<string, unknown> = {}) =>
	({
		locationId: 'loc_gar',
		lines: [
			{ productId: 'p_a', variationId: null, quantity: 1, scanned: true },
			{ productId: 'p_b', variationId: null, quantity: 2, scanned: false },
		],
		buyer: { phone: '+91 98311 22334', name: 'Shreya Ghosh', address: '', gstin: '' },
		payments: [
			{ method: 'upi', amountINR: 950, reference: '409912345678' },
			{ method: 'cash', amountINR: 1000, reference: '' },
		],
		cashHandedINR: 1500,
		print: 'roll80',
		expectedTotalINR: 1950,
		salesmanEmployeeId: 'emp_sohini',
		requestKey: 'counter-9b1c',
		...patch,
	}) as never;

describe('a counter sale (P2)', () => {
	it('sells, invoices, takes each payment where it lands and gives the change, in one go', async () => {
		const { service, saved, posted, moves } = setup({ customer: true });
		const result = await service.sell(sale(), principal, NOW);
		expect(result).toEqual({
			orderId: expect.stringMatching(/^ord_/),
			orderNumber: 'ST-2611-000001',
			invoiceId: 'inv_1',
			invoiceNumber: 'TI/26-27/000151',
			totalINR: 1950,
			changeINR: 500,
			receiptNumbers: ['RC/26-27/000001', 'RC/26-27/000002'],
			print: 'roll80',
		});
		expect(moves).toEqual(['reserve', 'sell:true']);
		expect(saved.map((p) => [(p as { method: string }).method, (p as { ledgerId: string }).ledgerId])).toEqual([
			['upi', 'led_upi'],
			['cash', 'led_till'],
		]);
		expect(posted).toHaveLength(2);
	});

	it('says on the order itself that it is paid, with nothing left to pay', async () => {
		const created: { balance: Record<string, number>; paymentStatus: string }[] = [];
		const { service } = setup();
		const orders = (service as unknown as { orders: { create: (o: never) => Promise<unknown> } }).orders;
		const create = orders.create;
		orders.create = async (o: never) => (created.push(o), create(o));
		await service.sell(sale(), principal, NOW);
		expect(created[0]).toMatchObject({
			paymentStatus: 'paid',
			balance: { totalINR: 1950, paidINR: 1950, dueINR: 0, paidAheadINR: 0 },
		});
	});

	it('marks a sale that is the going-out half of an exchange', async () => {
		const created: { history: { detail: Record<string, string> }[] }[] = [];
		const { service } = setup();
		const orders = (service as unknown as { orders: { create: (o: never) => Promise<unknown> } }).orders;
		const create = orders.create;
		orders.create = async (o: never) => (created.push(o), create(o));
		await service.sell(sale(), principal, NOW, 'cn_1');
		expect(created[0]?.history[0]?.detail).toEqual({ counter: 'exchange', creditNoteId: 'cn_1' });
	});

	/** The buyer on the order a sale creates. */
	const buyerOf = async (patch: Record<string, unknown>, firstBuyer?: Record<string, unknown> | null) => {
		const created: { buyer: Record<string, unknown> }[] = [];
		const { service } = setup();
		const orders = (service as unknown as { orders: { create: (o: never) => Promise<unknown> } }).orders;
		const create = orders.create;
		orders.create = async (o: never) => (created.push(o), create(o));
		const buyer = { phone: '', name: 'Shreya Ghosh', address: '5 Lake Rd', gstin: '', ...patch };
		await service.sell(sale({ buyer }), principal, NOW, firstBuyer ? 'cn_1' : null, 0, firstBuyer as never);
		return created[0]?.buyer;
	};

	it('keeps the phone as a number with its country’s code', async () => {
		expect(await buyerOf({ phone: '98311 22334' })).toMatchObject({
			customerId: null,
			mobile: { countryCallingCode: '91', number: '9831122334' },
		});
	});

	it('refuses a phone it can’t read, unless it came from a business’s record or an exchange’s first bill', async () => {
		await expect(buyerOf({ phone: '98311 2233' })).rejects.toMatchObject({
			response: { issues: [{ code: 'counter_phone_unreadable', params: { phone: '98311 2233' } }] },
		});
		const kept = { mobile: null, mobileAsTyped: '98311 2233' };
		expect(await buyerOf({ phone: '98311 2233', gstin: '19AAAAA0000A1Z5' })).toMatchObject(kept);
		expect(await buyerOf({ phone: '98311 2233' }, { customerId: null })).toMatchObject(kept);
	});

	it('finds the account of a phone as sign-in does: by the number read from it, and by the text', async () => {
		const asked: unknown[][] = [];
		const { service } = setup();
		const wired = service as unknown as { customers: { findByPhone: (...names: string[]) => Promise<unknown> } };
		wired.customers.findByPhone = async (...names) => (asked.push(names), null);
		const sellTo = (phone: string, gstin = '') =>
			service.sell(sale({ buyer: { phone, name: 'Shreya Ghosh', address: '5 Lake Rd', gstin } }), principal, NOW);
		await sellTo('98311 22334');
		await sellTo('+44 07700 900123');
		await sellTo('98311 2233', '19AAAAA0000A1Z5');
		expect(asked).toEqual([
			['+919831122334', '98311 22334'],
			['+447700900123', '+44 07700 900123'],
			['98311 2233', '98311 2233'],
		]);
	});

	it('keeps the first bill’s account on an exchange’s bill, while the account is there', async () => {
		expect(await buyerOf({}, { customerId: 'cus_9' })).toMatchObject({ customerId: 'cus_9' });
		expect(await buyerOf({}, { customerId: 'cus_gone' })).toMatchObject({ customerId: null, email: null });
	});

	it('sells for UPI only with no open sheet, and with no phone or name', async () => {
		const { service } = setup({ openSheet: false });
		const result = await service.sell(
			sale({
				lines: [{ productId: 'p_a', variationId: null, quantity: 1, scanned: false }],
				payments: [{ method: 'card', amountINR: 1250, reference: '' }],
				buyer: { phone: '', name: '', address: '', gstin: '' },
				cashHandedINR: 0,
				expectedTotalINR: 1250,
			}),
			undefined,
			NOW,
		);
		expect(result.changeINR).toBe(0);
	});

	it('asks for the buyer’s address from the rule 46 limit in force on the bill’s day (owner lock: dated rule data)', async () => {
		const shipped = GST_LAW.entries.find((e) => e.key === 'b2c_buyer_address_limit') as TaxRuleEntry;
		// The shipped limit (₹50,000): a ₹1,950 bill to a person needs no address.
		expect(shipped.limitINR).toBe(50_000);
		await expect(setup().service.sell(sale(), principal, NOW)).resolves.toBeTruthy();
		// Two dated entries for one rule: ₹1,000 up to 22 Nov, ₹5,000 from 23 Nov; each bill follows its own day.
		const law = [
			{ ...shipped, limitINR: 1_000, to: '2026-11-22' },
			{ ...shipped, limitINR: 5_000, from: '2026-11-23' },
		];
		await expect(
			setup({ law }).service.sell(sale(), principal, new Date('2026-11-22T06:10:00.000Z')),
		).rejects.toThrow('counter_address_needed');
		await expect(setup({ law }).service.sell(sale(), principal, NOW)).resolves.toBeTruthy();
		// With no limit in force only a GSTIN needs the address.
		const made = setup({ law: [] });
		await expect(made.service.sell(sale(), principal, NOW)).resolves.toBeTruthy();
		expect(await made.service.buyerAddressLimit('2026-11-23')).toBeNull();
	});

	it('refuses what a counter can’t take', async () => {
		const refused = async (options: Parameters<typeof setup>[0], patch: Record<string, unknown>, code: string) =>
			expect(setup(options).service.sell(sale(patch), principal, NOW)).rejects.toThrow(code);
		await refused({ scope: ['loc_bar'] }, {}, 'location_out_of_scope');
		await refused({}, { locationId: 'loc_old' }, 'location_unknown');
		await refused({}, { locationId: 'loc_none' }, 'location_unknown');
		await refused({}, { expectedTotalINR: 1900 }, 'counter_price_changed');
		await refused(
			{},
			{ payments: [{ method: 'cash', amountINR: 100, reference: '' }] },
			'counter_payments_dont_add_up',
		);
		await refused(
			{},
			{ buyer: { phone: '', name: 'X', address: '', gstin: '19AAAAA0000A1Z5' } },
			'counter_address_needed',
		);
		await refused({ limit: 900 }, {}, 'cash_receipt_over_limit');
		await refused({}, { cashHandedINR: 900 }, 'cash_handed_short');
		await refused({ openSheet: false }, {}, 'cash_sheet_not_open');
		await refused({ clearing: false }, {}, 'role_not_mapped:upi_card_clearing');
		await refused({ problem: 'out_of_stock' }, {}, 'counter_line_problem:out_of_stock:SKU-a');
		// Only a few left is still sold.
		await expect(setup({ problem: 'limited' }).service.sell(sale(), principal, NOW)).resolves.toBeTruthy();
		// No limit set: any cash is taken.
		await expect(setup({ limit: null }).service.sell(sale(), principal, NOW)).resolves.toBeTruthy();
	});

	it('needs a salesman, and for a GSTIN an address, whatever the limit in force', async () => {
		await expect(setup({ noCommission: true }).service.sell(sale(), principal, NOW)).rejects.toThrow(
			'counter_salesman_needed',
		);
		const buyer = { phone: '', name: 'X', address: '', gstin: '19AAAAA0000A1Z5' };
		const limited = setup().service.sell(sale({ buyer }), principal, NOW);
		await expect(limited).rejects.toMatchObject({ response: { issues: [{ params: { limitINR: 50_000 } }] } });
		// With no limit in force the refusal names none.
		const refusal = await setup({ law: [] })
			.service.sell(sale({ buyer }), principal, NOW)
			.catch((error: unknown) => error);
		expect(refusal).toMatchObject({ response: { issues: [{ code: 'counter_address_needed' }] } });
		expect(
			(refusal as { response: { issues: { params?: unknown }[] } }).response.issues[0]?.params,
		).toBeUndefined();
	});

	it('makes the sale again with the next number when an order number is taken, and gives up in the end', async () => {
		const once = setup({ numberTaken: 1 });
		await expect(once.service.sell(sale(), principal, NOW)).resolves.toMatchObject({
			orderNumber: 'ST-2611-000001',
		});
		expect(once.skipOrderNumber.mock.calls).toEqual([[NOW, '2026-11-23']]);
		expect(once.posted).toHaveLength(2);
		const always = setup({ numberTaken: 99 });
		await expect(always.service.sell(sale(), principal, NOW)).rejects.toBeInstanceOf(DuplicateOrderKeyError);
		expect(always.saved).toEqual([]);
	});

	it('answers a second press with the bill already made, whatever order its lines and payments are kept in', async () => {
		const made = (lines: unknown[]) => ({
			order: {
				id: 'ord_7',
				orderNumber: 'ST-2611-000007',
				shipsFromLocationId: 'loc_gar',
				totalINR: 1950,
				history: [],
				salesman: { employeeId: 'emp_sohini' },
				buyer: {
					name: 'Shreya Ghosh',
					mobile: { countryCallingCode: '91', number: '9831122334' },
					gstin: null,
				},
				lines,
			},
			payments: [
				{ method: 'cash', amountINR: 1000, reference: null, receiptNumber: 'RC/26-27/000011' },
				// A payment from before counter money had receipts.
				{ method: 'upi', amountINR: 950, reference: '409912345678', receiptNumber: null },
			],
		});
		const a = { productId: 'p_a', variationId: null, quantity: 1 };
		const b = { productId: 'p_b', variationId: null, quantity: 2 };
		for (const lines of [
			[a, b],
			[b, a],
		]) {
			const { service, moves } = setup({ made: made(lines) });
			await expect(service.sell(sale(), principal, NOW)).resolves.toMatchObject({
				orderNumber: 'ST-2611-000007',
				receiptNumbers: ['RC/26-27/000011'],
				changeINR: 500,
			});
			expect(moves).toEqual([]);
		}
		await expect(
			setup({ made: made([a, { ...b, quantity: 1 }]) }).service.sell(sale(), principal, NOW),
		).rejects.toMatchObject({
			response: {
				issues: [
					{
						code: 'counter_sale_already_made',
						params: { number: 'ST-2611-000007', invoice: 'TI/26-27/000151' },
					},
				],
			},
		});
	});

	it('leaves a failed sale of an exchange to the exchange, which answers its own repeat', async () => {
		const { service } = setup();
		const orders = (service as unknown as { orders: { findByIdempotencyKey: () => Promise<unknown> } }).orders;
		const asked = vi.spyOn(orders, 'findByIdempotencyKey');
		const changed = sale({ expectedTotalINR: 1900 });
		await expect(service.sell(changed, principal, NOW, 'cn_1')).rejects.toThrow('counter_price_changed');
		expect(asked).toHaveBeenCalledTimes(1);
		await expect(service.sell(changed, principal, NOW)).rejects.toThrow('counter_price_changed');
		expect(asked).toHaveBeenCalledTimes(3);
	});

	it('needs the buyer’s address from ₹50,000, and takes it when given', async () => {
		const big = setup();
		const write = sale({ expectedTotalINR: 1950 });
		await expect(
			big.service.sell(
				{
					...(write as object),
					buyer: { phone: '', name: 'A', address: '5 Lake Rd', gstin: '19AAAAA0000A1Z5' },
				} as never,
				principal,
				NOW,
			),
		).resolves.toBeTruthy();
	});
});

/** The whole of it on a real database, books and stock: paper-leaf-sale-replica-set.test.ts. */
describe('a sale entered from a paper book', () => {
	const fromLeaf = (patch: Record<string, unknown> = {}) =>
		sale({
			lines: [
				{ productId: 'p_a', variationId: null, quantity: 1, scanned: false, priceINR: 1200 },
				{ productId: 'p_b', variationId: null, quantity: 2, scanned: false, priceINR: 700 },
			],
			payments: [{ method: 'cash', amountINR: 1900, reference: '' }],
			cashHandedINR: 0,
			expectedTotalINR: 1900,
			paper: { bookId: 'pb_hb', leaf: '41', day: '2026-11-20', booksOn: '2026-11-20' },
			...patch,
		});

	it('reads its items as sold ones, on sale or not; an ordinary bill reads what is on sale', async () => {
		const { service, price } = setup({ paper: leafRules() });
		await service.sell(fromLeaf(), principal, NOW);
		expect(price).toHaveBeenLastCalledWith(expect.anything(), NOW, 'loc_gar', true, undefined);
		await service.sell(sale(), principal, NOW);
		expect(price).toHaveBeenLastCalledWith(expect.anything(), NOW, 'loc_gar', false, undefined);
	});

	it('is made of its own day, at the leaf’s prices, with no sheet open and no receipt made out again', async () => {
		const paper = leafRules();
		// Stock says there is none, and today's sheet is not open: the piece and the cash were that day's.
		const { service, saved, issueAtCounter } = setup({ paper, problem: 'out_of_stock', openSheet: false });
		await expect(service.sell(fromLeaf(), principal, NOW)).resolves.toMatchObject({
			totalINR: 1900,
			receiptNumbers: [],
		});
		expect(issueAtCounter).toHaveBeenCalledWith(
			expect.objectContaining({
				orderedOn: '2026-11-20',
				createdAt: '2026-11-19T18:30:00.000Z',
				lines: [
					expect.objectContaining({ unitPriceINR: 1200, lineTotalINR: 1200 }),
					expect.objectContaining({ unitPriceINR: 350, lineTotalINR: 700 }),
				],
			}),
			'adm_priya',
			NOW.toISOString(),
			expect.anything(),
			{ number: 'HB/0041' },
			expect.any(Function),
		);
		// The payments are saved after the bill, in the same step: it is told them, and that nothing is due.
		const paid = issueAtCounter.mock.lastCall?.at(-1) as unknown as () => Promise<unknown>;
		expect(await paid()).toEqual({ payments: [{ method: 'cash', amountINR: 1900 }], dueINR: 0 });
		expect(saved).toMatchObject([
			{ receivedOn: '2026-11-20', receiptNumber: null, ledgerId: 'led_till_leaf', amountINR: 1900 },
		]);
		expect(paper.entered).toHaveBeenCalledOnce();
	});

	it('tells the books of each payment which day the leaf had, how late it was keyed and who paid', async () => {
		const { service, told } = setup({ paper: leafRules() });
		const payments = [
			{ method: 'upi', amountINR: 900, reference: '409912345678' },
			{ method: 'cash', amountINR: 1000, reference: '' },
		];
		await service.sell(fromLeaf({ payments }), principal, NOW);
		const how = {
			keepCustomerPayment: false,
			bookOn: null,
			mayPostWhenClosed: false,
			stamp: LEAF_STAMP,
			party: 'Shreya Ghosh',
		};
		expect(told).toEqual([how, how]);
		// A bill of today says no day.
		const counter = setup();
		await counter.service.sell(sale(), principal, NOW);
		expect(counter.told).toEqual([{ keepCustomerPayment: false }, { keepCustomerPayment: false }]);
	});

	it('answers a second press with the leaf’s bill, a set at what its pieces came to; another price is another bill', async () => {
		const made = {
			order: {
				id: 'ord_41',
				orderNumber: 'ST-2611-000041',
				shipsFromLocationId: 'loc_gar',
				totalINR: 1900,
				createdAt: '2026-11-19T18:30:00.000Z',
				history: [{ detail: { counter: 'sold', paperBookId: 'pb_hb', paperLeaf: 41 } }],
				salesman: { employeeId: 'emp_sohini' },
				buyer: {
					name: 'Shreya Ghosh',
					mobile: { countryCallingCode: '91', number: '9831122334' },
					gstin: null,
				},
				lines: [
					{
						lineId: 'l1',
						parentLineId: null,
						productId: 'p_a',
						variationId: null,
						quantity: 1,
						lineTotalINR: 0,
					},
					...[700, 500].map((lineTotalINR, i) => ({
						lineId: `l1~${i}`,
						parentLineId: 'l1',
						productId: `p_piece_${i}`,
						variationId: null,
						quantity: 1,
						lineTotalINR,
					})),
					{
						lineId: 'l2',
						parentLineId: null,
						productId: 'p_b',
						variationId: null,
						quantity: 2,
						lineTotalINR: 700,
					},
				],
			},
			payments: [{ method: 'cash', amountINR: 1900, reference: null, receiptNumber: null }],
		};
		const { service, moves } = setup({ made, paper: leafRules() });
		await expect(service.sell(fromLeaf(), principal, NOW)).resolves.toMatchObject({
			orderNumber: 'ST-2611-000041',
			receiptNumbers: [],
		});
		expect(moves).toEqual([]);
		// The same total, shared otherwise among the items: not the bill that was made.
		const lines = [
			{ productId: 'p_a', variationId: null, quantity: 1, scanned: false, priceINR: 1100 },
			{ productId: 'p_b', variationId: null, quantity: 2, scanned: false, priceINR: 800 },
		];
		await expect(service.sell(fromLeaf({ lines }), principal, NOW)).rejects.toThrow('counter_sale_already_made');
	});

	it('is paid into the open sheet when it is of today, as any bill is, and waits while none is open', async () => {
		const today = { paper: { bookId: 'pb_hb', leaf: '41', day: '2026-11-23', booksOn: '2026-11-23' } };
		const { service, saved } = setup({ paper: leafRules() });
		await expect(service.sell(fromLeaf(today), principal, NOW)).resolves.toBeTruthy();
		expect(saved).toMatchObject([{ receivedOn: '2026-11-23', ledgerId: 'led_till', amountINR: 1900 }]);
		await expect(
			setup({ paper: leafRules(), openSheet: false }).service.sell(fromLeaf(today), principal, NOW),
		).rejects.toThrow('cash_sheet_not_open');
	});

	it('still refuses an item that can’t be sold at all', async () => {
		await expect(
			setup({ paper: leafRules(), problem: 'unavailable' }).service.sell(fromLeaf(), principal, NOW),
		).rejects.toThrow('counter_line_problem:unavailable:SKU-a');
	});

	it('takes the next number of the leaf’s own month when an order number is taken', async () => {
		const { service, skipOrderNumber } = setup({ paper: leafRules(), numberTaken: 1 });
		await expect(service.sell(fromLeaf(), principal, NOW)).resolves.toBeTruthy();
		expect(skipOrderNumber.mock.calls).toEqual([[NOW, '2026-11-20']]);
	});

	it('says in the leaf’s words what its line was refused with', async () => {
		const paper = leafRules();
		paper.entered.mockRejectedValue(new Error('E11000'));
		paper.refusal = async () => new Error('leaf_used');
		await expect(setup({ paper }).service.sell(fromLeaf(), principal, NOW)).rejects.toThrow('leaf_used');
	});

	it('is refused where the paper books are not there', async () => {
		await expect(setup().service.sell(fromLeaf(), principal, NOW)).rejects.toThrow('paper_book_not_found');
	});
});

describe('the counter’s order lines', () => {
	it('keeps a set as its own line with its pieces beneath, each marked as added by the person selling', () => {
		const set = {
			...line('s', 3000),
			setHeading: 'components',
			children: [
				{
					role: 'piece',
					key: 'k1',
					parentKey: null,
					level: null,
					productId: 'p_c',
					title: 'Petticoat',
					sku: 'PTC',
					image: null,
					variantId: null,
					variantLabel: null,
					quantity: 1,
					priceINR: 3000,
					mrpINR: null,
				},
			],
		};
		const lines = counterLines([set as never], NOW.toISOString(), 'adm_priya');
		expect(lines.length).toBeGreaterThan(1);
		expect(lines.at(-1)).toMatchObject({ lineId: 's~k1', addedBy: 'adm_priya' });
	});
});

describe('the counter bill’s address', () => {
	it('is the buyer’s as typed, else the store’s city and State', () => {
		expect(counterAddress('', '', STORE)).toMatchObject({
			fullName: 'Counter sale',
			line1: 'Kolkata',
			city: 'Kolkata',
			gstStateCode: '19',
		});
		expect(counterAddress('Shreya', '5 Lake Rd', STORE)).toMatchObject({ fullName: 'Shreya', line1: '5 Lake Rd' });
		expect(counterAddress('', '', { ...STORE, city: '', address: '' })).toMatchObject({
			line1: 'Counter',
			city: 'Counter',
		});
		expect(counterAddress('', '', { ...STORE, city: '' })).toMatchObject({ line1: '12 Rashbehari' });
	});
});

describe('counter routes', () => {
	it('sells as the person acting, behind cash.count, and is wired into the API', async () => {
		const sell = vi.fn(async () => 'sold');
		const controller = new CounterController({ sell } as never, {} as never, {} as never, {} as never);
		expect(await controller.sell(sale(), principal)).toBe('sold');
		expect(sell).toHaveBeenCalledWith(sale(), principal);
		// Selling makes an order: Create order as well as the cash sheet.
		expect(new Reflector().get(PERMISSIONS_KEY, CounterController.prototype.sell)).toEqual([
			'order.create',
			'cash.count',
		]);
		expect(Reflect.getMetadata('providers', CounterModule)).toContain(CounterSalesService);
	});
});

describe('payments picked from Settings › Payment methods (revision 9, F3)', () => {
	const methods = (landing: Record<string, string | null> = { pm_phonepe: 'led_phonepe' }) => ({
		resolve: vi.fn(
			async (_screen: string, _place: string, kind: string, methodId: string, instrumentId?: string | null) => ({
				methodId,
				instrumentId: instrumentId ?? (kind === 'upi' ? 'pm_phonepe' : null),
				methodName: { en: kind === 'cash' ? 'Cash' : 'UPI', bn: '' },
				instrumentName: kind === 'upi' ? 'PhonePe QR' : null,
			}),
		),
		landingFor: vi.fn(async (_m: string, instrumentId: string | null) => {
			const id = instrumentId ? landing[instrumentId] : null;
			return id ? { id } : null;
		}),
		markUsed: vi.fn(async () => undefined),
	});

	it('lands a QR code’s payment in its own clearing, keeps the method, and fixes the rows’ kind', async () => {
		const wired = methods();
		const { service, saved } = setup({ methods: wired });
		await service.sell(
			sale({
				payments: [
					{ method: 'upi', amountINR: 950, reference: '4410', methodId: 'pm_upi' },
					{ method: 'cash', amountINR: 1000, reference: '', methodId: 'pm_cash' },
				],
			}),
			principal,
			NOW,
		);
		expect(wired.resolve).toHaveBeenCalledWith('counter', 'loc_gar', 'upi', 'pm_upi', undefined);
		expect(saved[0]).toMatchObject({
			ledgerId: 'led_phonepe',
			methodId: 'pm_upi',
			instrumentId: 'pm_phonepe',
			methodName: { en: 'UPI' },
			instrumentName: 'PhonePe QR',
		});
		expect(saved[1]).toMatchObject({ ledgerId: 'led_till', methodId: 'pm_cash', instrumentId: null });
		expect(wired.landingFor).toHaveBeenCalledTimes(1);
		expect(wired.markUsed).toHaveBeenCalledWith(['pm_upi', 'pm_phonepe'], {});
	});

	it('needs no shared clearing when every payment has its own, and uses it for one without', async () => {
		const own = setup({ clearing: false, methods: methods() });
		await own.service.sell(
			sale({
				payments: [
					{ method: 'upi', amountINR: 950, reference: '4410', methodId: 'pm_upi' },
					{ method: 'cash', amountINR: 1000, reference: '' },
				],
			}),
			principal,
			NOW,
		);
		expect(own.saved[0]).toMatchObject({ ledgerId: 'led_phonepe' });
		expect(own.saved[1]).not.toHaveProperty('methodId');
		const none = setup({ clearing: false, methods: methods({}) });
		await expect(
			none.service.sell(
				sale({
					payments: [
						{ method: 'upi', amountINR: 950, reference: '4410', methodId: 'pm_upi' },
						{ method: 'cash', amountINR: 1000, reference: '' },
					],
				}),
				principal,
				NOW,
			),
		).rejects.toThrow('upi_card_clearing');
		const shared = setup({ methods: methods({}) });
		await shared.service.sell(
			sale({
				payments: [
					{ method: 'upi', amountINR: 950, reference: '4410', methodId: 'pm_upi' },
					{ method: 'cash', amountINR: 1000, reference: '' },
				],
			}),
			principal,
			NOW,
		);
		expect(shared.saved[0]).toMatchObject({ ledgerId: 'led_upi', methodId: 'pm_upi' });
	});
});
