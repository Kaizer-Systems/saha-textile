import { Reflector } from '@nestjs/core';
import { TaxInvoice } from '@saha-textile/contracts';
import { GST_LAW, entryTestedOn } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { CounterController } from '../src/counter/counter.controller';
import { CounterModule } from '../src/counter/counter.module';
import { CounterDeskService, placeOf } from '../src/counter/counter-desk.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('counter_problem_', 'ret_problem_', 'cash_problem_', 'pbk_problem_');

/** The counter's desk (accounts brief P1): where a person sells, what a scan found, and the items priced with tax. */

const store = (id: string, patch: Record<string, unknown> = {}) => ({
	id,
	name: `Store ${id}`,
	active: true,
	city: 'Kolkata',
	stateCode: '19',
	...patch,
});
const box = (id: string, locationId: string, patch: Record<string, unknown> = {}) => ({
	id,
	locationId,
	ledgerId: `led_${id}`,
	kind: 'day_sheet',
	active: true,
	...patch,
});

const PRICED = {
	lineId: 'a',
	productId: 'p_a',
	variationId: null,
	title: 'Tant',
	sku: 'TNT',
	quantity: 1,
	soldBy: 'piece',
	unitPriceINR: 1250,
	lineTotalINR: 1250,
	mrpINR: null,
	setHeading: null,
	children: [],
	options: [],
	measurements: [],
	addons: [],
};

const party = { name: 'K.R. Marketing', gstin: '19DBYPS6736R1ZZ', address: 'Gariahat', stateCode: '19' };
const INVOICE = TaxInvoice.parse({
	id: 'ti_9',
	number: 'TI/26-27/000153',
	date: '2026-11-23',
	gstRegistrationId: 'reg_wb',
	gstin: party.gstin,
	locationId: 'loc_gar',
	orderId: 'ord_c',
	orderNumber: 'ST-2611-000009',
	seller: party,
	buyer: { name: 'Shreya Ghosh', gstin: null, address: 'Kolkata', stateCode: '19' },
	placeOfSupply: '19',
	interState: false,
	lines: [
		{
			lineId: 'a',
			sku: 'TNT',
			title: 'Tant',
			hsn: '5208',
			quantity: 1,
			unitPriceINR: 1_250,
			ratePercent: 5,
			taxableINR: 1_190.48,
			cgstINR: 29.76,
			sgstINR: 29.76,
			totalINR: 1_250,
		},
	],
	taxableINR: 1_190.48,
	cgstINR: 29.76,
	sgstINR: 29.76,
	igstINR: 0,
	roundOffINR: 0,
	totalINR: 1_250,
	createdAt: '2026-11-23T06:10:00.000Z',
});
const ORDERS: Record<string, unknown> = {
	ord_c: { id: 'ord_c', channel: 'counter', shipsFromLocationId: 'loc_gar' },
	ord_far: { id: 'ord_far', channel: 'counter', shipsFromLocationId: null },
	ord_new: { id: 'ord_new', channel: 'counter', shipsFromLocationId: 'loc_gar' },
	ord_owes: { id: 'ord_owes', channel: 'counter', shipsFromLocationId: 'loc_gar', balance: { dueINR: 900 } },
	ord_shop: { id: 'ord_shop', channel: 'shop', shipsFromLocationId: 'loc_gar' },
};

const LEAF_PLAN = {
	number: 'HB/0041',
	booksOn: '2017-06-30',
	why: null,
	laterReturn: null,
	repeat: null,
};

function setup(scope: { all: boolean; ids: string[]; current: string | null }, bill: Partial<TaxInvoice> = {}) {
	const price = vi.fn(async () => ({
		lines: [PRICED],
		subtotalINR: 1250.004,
	}));
	const renderActiveCopies = vi.fn(async () => new Uint8Array([37]));
	const sellerOf = vi.fn(async () => ({ name: 'K.R. Marketing', lines: [] }));
	const counterPreview = vi.fn(async () => ({
		totals: { taxableINR: 1190.48, cgstINR: 29.76, sgstINR: 29.76 },
		problems: [{ sku: 'TNT', problem: 'hsn_missing' }],
	}));
	const openLeaf = vi.fn(async ({ day }: { day: string }) => ({ number: 'HB/0041', day }));
	const plan = vi.fn(async () => LEAF_PLAN);
	const facts = new Map<string, unknown>([
		[
			'TNT-WHT',
			{
				productId: 'p_tnt',
				variantId: 'v_tnt_wht',
				sku: 'TNT-WHT',
				title: { en: 'Tant cotton saree' },
				optionsLabel: 'white',
				productType: 'variable',
				soldBy: 'piece',
			},
		],
		[
			'HLC',
			{
				productId: 'p_hlc',
				variantId: 'v_hlc',
				sku: 'HLC',
				title: { bn: 'হ্যান্ডলুম' },
				optionsLabel: '',
				productType: 'simple',
				soldBy: 'metre',
			},
		],
		[
			'NONAME',
			{
				productId: 'p_x',
				variantId: 'v_x',
				sku: 'NONAME',
				title: {},
				optionsLabel: '',
				productType: 'simple',
				soldBy: 'piece',
			},
		],
		[
			'SET-1',
			{ productId: 'p_set', variantId: 'v_set', sku: 'SET-1', title: { en: 'Set' }, productType: 'bundle' },
		],
	]);
	const service = new CounterDeskService(
		{ price } as never,
		{
			counterPreview,
			listForOrder: async (id: string) =>
				id === 'ord_new' ? [{ ...INVOICE, status: 'cancelled' }] : [{ ...INVOICE, status: 'issued', ...bill }],
		} as never,
		{ scope: async () => scope } as never,
		{
			list: async () => [
				store('loc_gar'),
				store('loc_bar', { city: '', stateCode: '19' }),
				store('loc_old', { active: false }),
				store('loc_wh'),
				store('loc_far'),
			],
		} as never,
		{
			boxes: async () => [
				box('petty', 'loc_gar', { kind: 'fixed_float' }),
				box('till', 'loc_gar'),
				box('till2', 'loc_gar'),
				box('till_bar', 'loc_bar'),
				box('gone', 'loc_wh', { active: false }),
				box('till_old', 'loc_old'),
				box('till_far', 'loc_far'),
			],
			openSheet: async (id: string) => (id === 'till2' ? { id: 'sh1' } : null),
		} as never,
		{
			bySku: async (codes: string[]) => new Map(codes.flatMap((c) => (facts.has(c) ? [[c, facts.get(c)]] : []))),
		} as never,
		{ findById: async (id: string) => ORDERS[id] ?? null } as never,
		{ sellerOf, renderActiveCopies } as never,
		// RS-GST's rule 46 address limit, as the shipped rule set holds it.
		{
			ruleOn: async (_code: string, key: string, day: string, opts: { testedOn: 'invoice_date' }) => {
				const entry = entryTestedOn(GST_LAW.entries, key, { date: opts.testedOn, day });
				return entry ? { entry } : null;
			},
		} as never,
		{ open: openLeaf, plan } as never,
	);
	return { service, price, counterPreview, renderActiveCopies, sellerOf, openLeaf, plan };
}

describe('where a person sells over a counter', () => {
	it('lists the active stores in reach with a day-sheet box, says whether a sheet is open, and keeps the chip’s store', async () => {
		const staff = setup({ all: false, ids: ['loc_gar', 'loc_bar', 'loc_wh'], current: 'loc_gar' });
		expect(await staff.service.here(undefined)).toEqual({
			current: 'loc_gar',
			stores: [
				{ locationId: 'loc_gar', name: 'Store loc_gar', place: 'Kolkata, West Bengal', sheetOpen: true },
				{ locationId: 'loc_bar', name: 'Store loc_bar', place: 'West Bengal', sheetOpen: false },
			],
		});
		const owner = setup({ all: true, ids: [], current: 'loc_wh' });
		const seen = await owner.service.here(undefined);
		expect(seen.current).toBeNull();
		expect(seen.stores.map((s) => s.locationId)).toEqual(['loc_gar', 'loc_bar', 'loc_far']);
	});

	it('words a store’s place from its city and State, either may be missing', () => {
		expect(placeOf({ city: 'Kolkata', stateCode: '19' })).toBe('Kolkata, West Bengal');
		expect(placeOf({ city: 'Kolkata', stateCode: '00' })).toBe('Kolkata');
	});
});

describe('a scanned code', () => {
	it('is a SKU exactly: a variant, a simple product, never a set or an unknown code', async () => {
		const { service } = setup({ all: true, ids: [], current: null });
		expect(await service.scan('TNT-WHT')).toEqual({
			productId: 'p_tnt',
			variationId: 'v_tnt_wht',
			sku: 'TNT-WHT',
			title: 'Tant cotton saree · white',
			soldBy: 'piece',
		});
		expect(await service.scan('HLC')).toMatchObject({ variationId: null, title: 'হ্যান্ডলুম', soldBy: 'metre' });
		expect((await service.scan('NONAME')).title).toBe('NONAME');
		await expect(service.scan('SET-1')).rejects.toThrow('counter_code_unknown');
		await expect(service.scan('NOPE')).rejects.toThrow('counter_code_unknown');
	});
});

describe('the counter’s items priced with their tax', () => {
	it('prices as the sale will, with the invoice’s tax and the lines it can’t take, only at a store in reach', async () => {
		const { service, price, counterPreview } = setup({ all: false, ids: ['loc_gar'], current: null });
		const lines = [{ productId: 'p_a', variationId: null, quantity: 1, scanned: true }];
		expect(await service.quote({ locationId: 'loc_gar', lines }, undefined)).toEqual({
			lines: [PRICED],
			taxableINR: 1190.48,
			cgstINR: 29.76,
			sgstINR: 29.76,
			totalINR: 1250,
			problems: [{ sku: 'TNT', problem: 'hsn_missing' }],
			// The screen asks for an address from the limit the API reads, never a copy of its own.
			addressLimitINR: 50_000,
		});
		// Part 7 (locations brief §8): priced and checked against the counter store's own stock.
		expect(price).toHaveBeenCalledWith(
			{ buyer: null, currency: 'INR', lines: [{ ...lines[0], addons: [] }] },
			expect.any(Date),
			'loc_gar',
			false,
		);
		expect(counterPreview).toHaveBeenCalledOnce();
		expect(await service.quote({ locationId: 'loc_gar', lines: [] }, undefined)).toMatchObject({
			totalINR: 0,
			addressLimitINR: 50_000,
		});
		// Before rule 46's limit was in force (the shipped entry starts 1 July 2017) there is none.
		expect(
			(await service.quote({ locationId: 'loc_gar', lines: [] }, undefined, new Date('2017-06-30T06:00:00Z')))
				.addressLimitINR,
		).toBeNull();
		await expect(service.quote({ locationId: 'loc_bar', lines }, undefined)).rejects.toThrow(
			'location_out_of_scope',
		);
		const owner = setup({ all: true, ids: [], current: null });
		await expect(owner.service.quote({ locationId: 'loc_bar', lines: [] }, undefined)).resolves.toBeTruthy();
	});
});

describe('the counter’s items at the prices of a paper leaf', () => {
	const typed = (priceINR?: number) => [
		{ productId: 'p_a', variationId: null, quantity: 1, scanned: false, ...(priceINR ? { priceINR } : {}) },
	];

	it('are priced as typed before the leaf’s number and day are there', async () => {
		const { service, counterPreview, openLeaf } = setup({ all: true, ids: [], current: null });
		const quote = await service.quote({ locationId: 'loc_gar', lines: typed(5_250) }, undefined);
		expect(quote.totalINR).toBe(5_250);
		expect(quote.paper).toBeUndefined();
		expect(openLeaf).not.toHaveBeenCalled();
		expect(counterPreview).toHaveBeenCalledWith(
			[expect.objectContaining({ unitPriceINR: 5_250, lineTotalINR: 5_250 })],
			'loc_gar',
			expect.any(String),
		);
	});

	it('are taxed and judged as on the leaf’s day, with where the leaf goes beside them', async () => {
		const { service, price, counterPreview, plan } = setup({ all: true, ids: [], current: null });
		// The day before rule 46's limit came into force: the leaf's own day has none, whatever today's is.
		const paper = { bookId: 'pb_hb', leaf: '41', day: '2017-06-30' };
		expect(await service.quote({ locationId: 'loc_gar', lines: [], paper }, undefined)).toMatchObject({
			totalINR: 0,
			addressLimitINR: null,
			paper: LEAF_PLAN,
		});
		// A line whose price isn't typed yet shows today's.
		expect(await service.quote({ locationId: 'loc_gar', lines: typed(), paper }, undefined)).toMatchObject({
			totalINR: 1_250,
			paper: LEAF_PLAN,
		});
		// Its items are read as sold ones, which may be off sale by now.
		expect(price).toHaveBeenLastCalledWith(expect.anything(), expect.any(Date), 'loc_gar', true);
		expect(counterPreview).toHaveBeenCalledWith(expect.anything(), 'loc_gar', '2017-06-30');
		expect(plan).toHaveBeenLastCalledWith(
			expect.objectContaining({ number: 'HB/0041' }),
			[expect.objectContaining({ lineTotalINR: 1_250 })],
			1_250,
			expect.any(Date),
		);
	});
});

describe('the counter’s whole-rupee total', () => {
	it('is half up, with its paise shown as Round off', async () => {
		const { service, price } = setup({ all: true, ids: [], current: null });
		const lines = [{ productId: 'p_a', variationId: null, quantity: 1, scanned: true }];
		price.mockResolvedValueOnce({ lines: [PRICED], subtotalINR: 1250.5 });
		expect(await service.quote({ locationId: 'loc_gar', lines }, undefined)).toMatchObject({
			totalINR: 1251,
			roundOffINR: 0.5,
		});
		price.mockResolvedValueOnce({ lines: [PRICED], subtotalINR: 1250.4 });
		expect(await service.quote({ locationId: 'loc_gar', lines }, undefined)).toMatchObject({
			totalINR: 1250,
			roundOffINR: -0.4,
		});
	});
});

describe('a counter sale’s print', () => {
	it('prints the original on the format’s paper or the roll, only a counter sale at a store in reach', async () => {
		const { service, renderActiveCopies, sellerOf } = setup({ all: false, ids: ['loc_gar'], current: null });
		expect(await service.print('ord_c', 'roll80', undefined)).toEqual({
			bytes: new Uint8Array([37]),
			fileName: 'TI-26-27-000153.pdf',
		});
		// Locations brief §9b (audit D-10): the counter store's own details and registration, as on the sale's day.
		expect(sellerOf).toHaveBeenCalledWith({
			doc: 'taxInvoice',
			id: INVOICE.id,
			locationId: INVOICE.locationId,
			registrationId: INVOICE.gstRegistrationId,
			issuedAt: INVOICE.createdAt,
			day: INVOICE.date,
		});
		const [kind, copies, paper] = renderActiveCopies.mock.lastCall as unknown as [
			string,
			{ values: Record<string, string> }[],
			string,
		];
		expect([kind, copies[0]?.values['copyLabel'], paper]).toEqual([
			'taxInvoice',
			'Original for recipient',
			'roll80',
		]);
		expect(copies[0]?.values).not.toHaveProperty('payment');
		await expect(service.print('ord_shop', null, undefined)).rejects.toThrow('counter_sale_not_found');
		await expect(service.print('ord_none', null, undefined)).rejects.toThrow('counter_sale_not_found');
		await expect(service.print('ord_new', null, undefined)).rejects.toThrow('counter_sale_not_found');
		await expect(service.print('ord_far', null, undefined)).rejects.toThrow('location_out_of_scope');
		const owner = setup({ all: true, ids: [], current: null });
		await expect(owner.service.print('ord_far', null, undefined)).resolves.toBeTruthy();
	});

	it('says how the bill was paid, or on credit that it is not paid yet while its order owes', async () => {
		const printed = async (bill: Partial<TaxInvoice>, orderId = 'ord_c') => {
			const { service, renderActiveCopies } = setup({ all: true, ids: [], current: null }, bill);
			await service.print(orderId, null, undefined);
			const copies = (renderActiveCopies.mock.lastCall as unknown[])[1] as { values: Record<string, string> }[];
			return copies[0]?.values['payment'];
		};
		const payments = [{ method: 'cash' as const, amountINR: INVOICE.totalINR }];
		expect(await printed({ paid: { payments, dueINR: 0 } })).toBe('Paid · Cash');
		const credit = { days: 30, dueOn: '2027-01-21' };
		expect(await printed({ credit })).toBeUndefined();
		expect(await printed({ credit }, 'ord_owes')).toBe(
			'Not paid yet · on 30 days’ credit · payment due by 21 Jan 2027',
		);
	});
});

describe('counter desk routes', () => {
	it('are behind cash.count and wired into the API', async () => {
		const desk = {
			here: vi.fn(async () => 'here'),
			scan: vi.fn(async () => 'scan'),
			quote: vi.fn(async () => 'quote'),
		};
		const controller = new CounterController({} as never, desk as never, {} as never, {} as never);
		const principal = { userId: 'adm_priya' } as never;
		expect(await controller.here(principal)).toBe('here');
		expect(await controller.scan({ code: 'TNT' })).toBe('scan');
		expect(desk.scan).toHaveBeenCalledWith('TNT');
		expect(await controller.quote({ locationId: 'loc_gar', lines: [] }, principal)).toBe('quote');
		const headers: Record<string, string> = {};
		let sent: unknown = null;
		const reply = {
			header(name: string, value: string) {
				headers[name] = value;
				return this;
			},
			send: (body: unknown) => void (sent = body),
		};
		const print = vi.fn(async () => ({ bytes: new Uint8Array([37]), fileName: 'TI-26-27-000153.pdf' }));
		const printing = new CounterController({} as never, { print } as never, {} as never, {} as never);
		await printing.print('ord_c', 'roll80', reply as never, principal);
		await printing.print('ord_c', 'a3', reply as never, principal);
		expect(print.mock.calls.map((c) => (c as unknown[])[1])).toEqual(['roll80', null]);
		expect(headers['Content-Disposition']).toBe('inline; filename="TI-26-27-000153.pdf"');
		expect(sent).toBeInstanceOf(Buffer);
		for (const route of ['here', 'scan', 'quote', 'print'] as const)
			expect(new Reflector().get(PERMISSIONS_KEY, CounterController.prototype[route])).toEqual(['cash.count']);
		expect(Reflect.getMetadata('providers', CounterModule)).toContain(CounterDeskService);
	});
});
