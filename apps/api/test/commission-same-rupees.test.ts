import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import {
	AdminCartLine,
	CommissionRuleSetBody,
	type CommissionEntry,
	type CommissionNode,
	type CommissionRuleSet,
	type CommissionRuleSetVersion,
	type CommissionSettings,
	type Employee,
	type OrderLine,
	type TaxInvoice,
} from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { AdminCartService } from '../src/admin-orders/admin-cart.service';
import { CommissionEntriesService } from '../src/commission/commission-entries.service';
import { CommissionRulesService } from '../src/commission/commission-rules.service';
import { commissionSaleOf, type SoldLine } from '../src/commission/commission-sale';
import { CounterSalesService } from '../src/counter/counter-sales.service';
import { InvoicesService } from '../src/invoicing/invoices.service';
import { hsnRateTemplates } from './hsn-rates-memory';

/**
 * One sale, one commission: the counter bill, Try it on a sale and a saved test sale of the same goods give the same
 * rupees. The bill here is the real one (the counter's cart, its sale, its tax invoice, the commission it earns); Try
 * it and the test sale price the same products through the same cart. Prices are per metre for fabric everywhere a rule
 * reads one, however the documents keep it (a tax invoice holds fabric in tenths of a metre with its price per tenth).
 *
 * The rule set reads every price a rule can: 1% under ₹175.58 a piece or metre, 2% to ₹500, 3% above; ₹5 more for a
 * line whose MRP is under ₹300, ₹9 above, nothing without one; and nothing at all for a line sold more than 20% below
 * its MRP.
 */

const SHOP = 'loc_mad';
const DAY = '2026-12-26';
const NOW = new Date(`${DAY}T06:30:00.000Z`);
const saleMonth = { after: 'saleMonth' } as const;
const percent = (id: string, value: number): CommissionNode => ({
	kind: 'result',
	id,
	result: { kind: 'percent', percent: value, pay: saleMonth },
});
const perLine = (id: string, amount: number): CommissionNode => ({
	kind: 'result',
	id,
	result: { kind: 'amount', amount, per: 'line', pay: saleMonth },
});
const BODY = CommissionRuleSetBody.parse({
	steps: [
		{
			id: 'by-price',
			node: {
				kind: 'bands',
				id: 'price',
				field: 'line.sellingPrice',
				bands: [
					{ id: 'p1', from: 0, to: 175.58, then: percent('one', 1) },
					{ id: 'p2', from: 175.58, to: 500, then: percent('two', 2) },
					{ id: 'p3', from: 500, to: null, then: percent('three', 3) },
				],
				otherwise: null,
			},
		},
		{
			id: 'by-mrp',
			node: {
				kind: 'bands',
				id: 'mrp',
				field: 'line.mrp',
				bands: [
					{ id: 'm1', from: 0, to: 300, then: perLine('five', 5) },
					{ id: 'm2', from: 300, to: null, then: perLine('nine', 9) },
				],
				otherwise: { kind: 'result', id: 'none', result: { kind: 'nothing' } },
			},
		},
	],
	leavesOut: { saleEventPieces: false, discountAbovePercent: 20 },
});

interface Goods {
	soldBy: 'piece' | 'metre';
	sellingINR: number;
	mrpINR: number | null;
	/** An add-on every buyer takes unless they choose otherwise: charged once per line on fabric. */
	addOnINR?: number;
}
const GOODS: Record<string, Goods> = {
	p_saree: { soldBy: 'piece', sellingINR: 1_600, mrpINR: null },
	p_marked: { soldBy: 'piece', sellingINR: 1_000, mrpINR: 1_200 },
	p_cleared: { soldBy: 'piece', sellingINR: 900, mrpINR: 1_200 },
	p_cloth: { soldBy: 'metre', sellingINR: 200, mrpINR: 240 },
	p_odd: { soldBy: 'metre', sellingINR: 175.55, mrpINR: null },
	p_hemmed: { soldBy: 'metre', sellingINR: 200, mrpINR: 240, addOnINR: 150 },
	p_blouse: { soldBy: 'metre', sellingINR: 200, mrpINR: 240 },
};
const page = (goods: Goods) => ({
	bundle: null,
	variants: [],
	selected: { sku: 'SKU', sellingINR: goods.sellingINR, mrpINR: goods.mrpINR, quantity: 500, buyable: true },
	optionGroups: goods.addOnINR
		? [
				{
					code: 'hem',
					role: 'named_add_on',
					label: 'Hemming',
					defaultTermCode: 'hemmed',
					terms: [
						{ code: 'hemmed', label: 'Hemmed', priceDeltaINR: goods.addOnINR, requiresMeasurements: false },
					],
				},
			]
		: [],
	measurements: null,
	soldBy: goods.soldBy,
	metre: goods.soldBy === 'metre' ? { shortestCutTenths: 10 } : null,
	madeToOrder: false,
	gallery: [],
});

const salesman = {
	id: 'emp_sohini',
	name: 'Sohini Pal',
	code: 'E015',
	designation: 'Sales',
	department: 'Shop floor',
	locationId: SHOP,
	joinedOn: '2025-04-01',
	leftOn: null,
} as unknown as Employee;
const place = { id: SHOP, name: 'Madhyamgram shop', active: true, address: '', city: 'Kolkata', stateCode: '19' };

interface Item {
	productId: string;
	quantity: number;
}

/** The counter, its tax invoice, Try it and the test sales of one shop, over the same products, cart and rule set. */
function shop(cartOf?: (items: readonly Item[]) => AdminCartLine[]) {
	const entries: CommissionEntry[] = [];
	const invoices: TaxInvoice[] = [];
	const version: CommissionRuleSetVersion = {
		ruleSetId: 'crs_1',
		version: 1,
		body: BODY,
		activatedAt: '2026-04-01T00:00:00.000Z',
		activatedBy: null,
		acceptedChanges: [],
	};
	const settings: CommissionSettings = {
		enabled: true,
		switchedAt: null,
		switchedBy: null,
		shops: [{ locationId: SHOP, enabled: true, ruleSetId: 'crs_1', since: null, updatedBy: null }],
		revision: 1,
		updatedBy: null,
	};
	let ruleSet = { id: 'crs_1', name: 'By price', kind: 'own', draft: BODY, revision: 0 } as CommissionRuleSet;
	const commission = {
		getSettings: async () => settings,
		listExceptions: async () => [],
		versionsOf: async () => [version],
		listVersions: async () => [version],
		listRuleSets: async () => [ruleSet],
		findRuleSet: async () => ruleSet,
		salesBetween: async () => 0,
		insertEntries: async (rows: readonly CommissionEntry[]) => void entries.push(...rows),
	};
	const products = {
		findById: async (id: string) => ({
			id,
			soldBy: (GOODS[id] as Goods).soldBy,
			hsnCode: '5208',
			categoryIds: ['cat_1'],
		}),
	};
	const real = new AdminCartService(
		{ cartRead: async (id: string) => ({ slug: id, title: id, page: page(GOODS[id] as Goods) }) } as never,
		{} as never,
		{ convert: async () => ({ currency: 'INR', rateFromINR: 1, markupPercent: 0, amount: 0 }) } as never,
		{} as never,
		{} as never,
		{} as never,
	);
	const cart = cartOf
		? {
				price: async (input: { lines: Item[] }) => {
					const lines = cartOf(input.lines);
					return { lines, subtotalINR: lines.reduce((sum, line) => sum + line.lineTotalINR, 0) };
				},
			}
		: real;
	const locations = { list: async () => [place] };
	const cash = {
		boxes: async () => [{ id: 'till', ledgerId: 'led_till', locationId: SHOP, kind: 'day_sheet', active: true }],
	};
	const context = { withTransaction: async <T>(work: (c: object) => Promise<T>) => work({}) };
	const chart = {
		groups: [
			{ id: 'g_ind', systemKey: 'indirect_expenses' },
			{ id: 'g_prov', systemKey: 'provisions' },
		],
		ledgers: [
			{ id: 'led_upi', name: 'UPI and card clearing', active: true, systemKey: 'upi_card_clearing', roles: [] },
			{ id: 'led_exp', groupId: 'g_ind', name: 'Sales commission', active: true, roles: ['sales_commission'] },
			{
				id: 'led_hold',
				groupId: 'g_prov',
				name: 'Commission payable — on hold',
				active: true,
				roles: ['commission_on_hold'],
			},
		],
	};
	const ledger = { chart: async () => chart, post: async () => ({ id: 'jv_1' }) };
	const taxInvoices = new InvoicesService(
		{ listForOrder: async () => [], insert: async (invoice: TaxInvoice) => void invoices.push(invoice) } as never,
		{
			getFeatures: async () => ({ on: { tax_invoices: true } }),
			getRegistration: async () => ({ id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', stateCode: '19', terms: [] }),
			findRegistrationByGstin: async () => null,
		} as never,
		{ list: async () => [{ ...place, gstRegistrationId: 'reg_wb', pin: '700129' }] } as never,
		{ get: async () => ({ tradeName: 'K.R. Marketing', gstin: '19DBYPS6736R1ZZ' }) } as never,
		products as never,
		{ issue: async () => 'TI/26-27/000001' } as never,
		ledger as never,
		context as never,
		{ advanceHeldINR: async () => 0 } as never,
		hsnRateTemplates as never,
	);
	const earning = new CommissionEntriesService(
		commission as never,
		{ get: async () => salesman } as never,
		{} as never,
		{} as never,
		{} as never,
		{ get: async () => ({ windowDays: 7 }) } as never,
		ledger as never,
		context as never,
		{} as never,
		{} as never,
		products as never,
	);
	const counter = new CounterSalesService(
		cart as never,
		{ reserve: async () => undefined, sell: async () => new Map() } as never,
		taxInvoices,
		{ paymentReceived: async () => undefined } as never,
		ledger as never,
		{ orderNumber: async () => 'ST-2612-000001', issue: async () => 'MR/26-27/000001' } as never,
		{ limitOn: async () => null, ruleOn: async () => null } as never,
		{ access: async () => ({ userId: 'adm_1', all: true, locationIds: [] }) } as never,
		{ create: async (order: unknown) => order, findByIdempotencyKey: async () => null } as never,
		{ save: async () => undefined, listByOrder: async () => [] } as never,
		{ findByPhone: async () => null } as never,
		locations as never,
		cash as never,
		context as never,
		new LibphonenumberPhoneCodes(),
		null,
		earning,
	);
	const rules = new CommissionRulesService(
		commission as never,
		{ get: async () => salesman } as never,
		locations as never,
		cash as never,
		products as never,
		{ get: async () => ({ windowDays: 7 }) } as never,
		cart as never,
		taxInvoices,
		{} as never,
	);
	return {
		/** The bill itself: each line's commission, and what the salesman earns on it. */
		bill: async (items: readonly Item[]) => {
			entries.length = 0;
			invoices.length = 0;
			const priced = await cart.price(
				{
					buyer: null,
					currency: 'INR',
					lines: items.map((item) => ({ ...item, variationId: null, addons: [] })),
				} as never,
				NOW,
				SHOP,
			);
			const totalINR = Math.round(priced.subtotalINR);
			await counter.sell(
				{
					locationId: SHOP,
					lines: items.map((item) => ({ ...item, variationId: null, scanned: false })),
					buyer: { phone: '', name: '', address: '', gstin: '' },
					payments: [{ method: 'upi', amountINR: totalINR, reference: '409912345678' }],
					cashHandedINR: 0,
					print: 'roll80',
					expectedTotalINR: totalINR,
					salesmanEmployeeId: salesman.id,
					requestKey: 'counter-0001',
				},
				{ userId: 'adm_1' } as never,
				NOW,
			);
			const paise = entries.reduce((sum, entry) => sum + Math.round(entry.amountINR * 100), 0);
			return { earnsINR: paise / 100, invoice: invoices[0] as TaxInvoice };
		},
		tryIt: (items: readonly Item[]) =>
			rules.tryRuleSet({
				body: BODY,
				locationId: SHOP,
				saleDate: DAY,
				employeeId: salesman.id,
				lines: items.map((item) => ({ ...item, variationId: null })),
				paidBy: ['upi'],
				buyerHasGstin: false,
			}),
		/** What the saved test sale of the same goods gives when the rule set is made active. */
		testSale: async (items: readonly Item[]) => {
			ruleSet = {
				...ruleSet,
				testSales: [
					{
						id: 'test-1',
						name: 'The same goods',
						locationId: SHOP,
						saleDate: DAY,
						employeeId: salesman.id,
						lines: items.map((item) => ({ ...item, variationId: null })),
						expectedINR: null,
					},
				],
			};
			const answer = await rules.activate('crs_1', { revision: 0, acceptChanges: [] }, 'adm_1');
			return answer.outcome === 'testSalesChanged' ? answer.changes[0]?.toINR : answer.outcome;
		},
	};
}

describe('the bill, Try it and a test sale of the same goods earn the same rupees', () => {
	it.each([
		// ₹3,200 with 5% GST in it is ₹3,047.62 before GST; ₹1,600 a piece takes 3% = ₹91.43; no MRP, nothing more.
		['pieces', [{ productId: 'p_saree', quantity: 2 }], 1_600, 91.43],
		// 2.3 m at ₹200 is ₹460, ₹438.10 before GST; ₹200 a metre takes 2% = ₹8.76; its MRP is ₹240 a metre, so ₹5 more,
		// and at 16.67% below MRP the line is not left out.
		['fabric by the metre', [{ productId: 'p_cloth', quantity: 23 }], 200, 13.76],
		// 2.3 m at ₹175.55 is ₹403.77 (₹403.765 to the paisa), ₹384.54 before GST. ₹175.55 a metre takes 1% = ₹3.85.
		// The invoice keeps ₹17.56 for a tenth: ten of those would be ₹175.60, the next band, ₹7.69.
		['fabric whose price has paise', [{ productId: 'p_odd', quantity: 23 }], 175.55, 3.85],
		// 2.3 m at ₹200 is ₹460, and the hemming's ₹150 once: ₹610, never ₹805. ₹580.95 before GST; the line sold at
		// ₹265.22 a metre, so 2% = ₹11.62.
		['fabric with an add-on', [{ productId: 'p_hemmed', quantity: 23 }], 265.22, 11.62],
		// ₹1,000 is ₹952.38 before GST; 3% = ₹28.57, and ₹9 more for the MRP of ₹1,200 (16.67% below it).
		['a piece below its MRP', [{ productId: 'p_marked', quantity: 1 }], 1_000, 37.57],
		// ₹900 is 25% below its MRP of ₹1,200: over the set's 20%, it earns nothing.
		['a piece too far below its MRP', [{ productId: 'p_cleared', quantity: 1 }], 900, 0],
	])('%s', async (_goods, items, sellingINR, earnsINR) => {
		const { bill, tryIt, testSale } = shop();
		expect((await bill(items)).earnsINR).toBe(earnsINR);
		const tried = await tryIt(items);
		expect(tried).toMatchObject({ status: 'worked', totalINR: earnsINR });
		expect(tried.lines[0]?.sellingPriceINR).toBe(sellingINR);
		// A test sale that gives nothing is kept with ₹0, not as one that can't be worked out.
		expect(await testSale(items)).toBe(earnsINR);
	});

	it('all of them on one bill', async () => {
		const items = [
			{ productId: 'p_saree', quantity: 2 },
			{ productId: 'p_cloth', quantity: 23 },
			{ productId: 'p_odd', quantity: 23 },
			{ productId: 'p_hemmed', quantity: 23 },
			{ productId: 'p_marked', quantity: 1 },
			{ productId: 'p_cleared', quantity: 1 },
		];
		const { bill, tryIt, testSale } = shop();
		// 91.43 + 13.76 + 3.85 + 11.62 + 37.57 + 0.
		expect((await bill(items)).earnsINR).toBe(158.23);
		expect((await tryIt(items)).totalINR).toBe(158.23);
		expect(await testSale(items)).toBe(158.23);
	});

	it('a set with fabric in it: its cloth in metres, at its price per metre', async () => {
		// A saree and 0.8 m of blouse cloth for ₹1,140: the saree's share ₹1,000, the cloth's ₹140 (₹175 a metre).
		const child = (key: string, productId: string, quantity: number, priceINR: number, mrpINR: number | null) => ({
			role: 'piece' as const,
			key,
			parentKey: null,
			level: null,
			productId,
			title: key,
			sku: key,
			image: null,
			variantId: null,
			variantLabel: null,
			quantity,
			priceINR,
			mrpINR,
		});
		const { bill, tryIt } = shop((items) =>
			items.map((item, at) =>
				AdminCartLine.parse({
					lineId: `line_${at}`,
					productId: item.productId,
					variationId: null,
					title: 'Saree with blouse cloth',
					sku: 'SET-1',
					quantity: 1,
					soldBy: 'piece',
					imageUrl: null,
					unitPriceINR: 1_140,
					unitPrice: 1_140,
					lineTotal: 1_140,
					lineTotalINR: 1_140,
					zonePrice: null,
					problem: null,
					setHeading: 'components',
					children: [child('saree', 'p_marked', 1, 1_000, 1_200), child('cloth', 'p_blouse', 8, 140, 200)],
				}),
			),
		);
		const items = [{ productId: 'p_marked', quantity: 1 }];
		// The saree as above: ₹37.57. The cloth: ₹133.33 before GST, 1% = ₹1.33, and ₹5 for an MRP of ₹200 a metre
		// (12.5% below it).
		const made = await bill(items);
		expect(made.invoice.lines.map((line) => [line.unit, line.quantity])).toEqual([
			['PCS', 1],
			['MTR', 8],
		]);
		expect(made.earnsINR).toBe(43.9);
		const tried = await tryIt(items);
		expect(tried.lines.map((line) => [line.quantity, line.sellingPriceINR, line.amountINR])).toEqual([
			[1, 1_000, 37.57],
			[0.8, 175, 6.33],
		]);
		expect(tried.totalINR).toBe(43.9);
	});
});

describe('what a rule reads of a fabric line', () => {
	const read = (line: Partial<SoldLine>, mrpUnitINR: number | null, gone?: number) =>
		commissionSaleOf({
			invoice: {
				date: DAY,
				locationId: SHOP,
				lines: [
					{
						lineId: 'cloth',
						title: 'Cotton cloth',
						quantity: 23,
						unit: 'MTR',
						unitPriceINR: 20,
						taxableINR: 438.1,
						totalINR: 460,
						...line,
					},
				],
			},
			order: {
				lines: [
					{
						lineId: 'cloth',
						productId: 'p_cloth',
						categoryIds: [],
						pricing: { mrpUnitINR },
					} as unknown as OrderLine,
				],
			},
			employeeId: 'emp_sohini',
			facts: {
				paidBy: ['cash'],
				buyerHasGstin: false,
				salesmanSalesThisMonthINR: 0,
				designation: '',
				department: '',
				joinedOn: DAY,
				returnWindowDays: 7,
			},
			...(gone ? { gone: new Map([['cloth', gone]]) } : {}),
		}).lines[0];

	it('its MRP as it is, which is kept per metre, and its price per metre from the line’s total', () => {
		expect(read({}, 240)).toMatchObject({ quantity: 2.3, sellingPriceINR: 200, mrpINR: 240, soldBy: 'metre' });
		expect(read({ unitPriceINR: 17.56, totalINR: 403.77 }, null)).toMatchObject({
			sellingPriceINR: 175.55,
			mrpINR: null,
		});
	});

	it('the same prices once part of it came back', () => {
		// 1 m of the 2.3 m came back: 1.3 m is left, ₹438.10 × 13 ÷ 23 = ₹247.62 before GST, still at ₹200 a metre.
		expect(read({}, 240, 10)).toMatchObject({
			quantity: 1.3,
			taxableINR: 247.62,
			sellingPriceINR: 200,
			mrpINR: 240,
		});
	});
});
