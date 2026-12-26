import { GST_LAW, LAW_YEARS, locationsUnder, type CreditByReturn } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { Gstr2bService } from '../src/gst/gstr2b.service';
import { Gstr3bInputs } from '../src/gst/gstr3b-inputs';
import { inputTaxDocuments, type TestInputTax } from './input-tax-documents';

/**
 * Everything that books a supplier's input tax, read by the 2B match, GSTR-3B and GSTR-9 from one list (review R2-02,
 * R4-14): a gateway's fee invoice and a petty cash bill are claimed once, and a charge with no invoice is named.
 */

const AVENUES = '27AAACI1234A1Z5';
const PRINTER = '19AAKFR1234M1Z2';
const LAW = [...GST_LAW.entries, ...LAW_YEARS.entries];
const location = (id: string, registration: string, warehouse = false) => ({
	id,
	active: true,
	warehouse,
	shipsOnline: warehouse,
	createdAt: '2026-01-01',
	gstRegistrationId: registration,
});
const LOCATIONS = [location('loc_bar', 'reg_wb', true), location('loc_tr', 'reg_tr')];
const places = {
	under: async (id: string) => ({ all: LOCATIONS, home: null, here: locationsUnder(id, LOCATIONS as never, null) }),
};

const invoice = (over: Record<string, unknown> = {}) => ({
	id: 'fee_1',
	methodRowId: 'row_cc',
	month: '2026-05',
	number: 'CC/05/118',
	date: '2026-05-31',
	provider: 'CCAvenue',
	supplierName: 'Infibeam Avenues Limited',
	supplierGstin: AVENUES,
	interState: true,
	status: 'matched',
	expenseBillId: null,
	lines: [{ what: 'Fees', taxableINR: 2_000, gstINR: 360, how: 'keptFromPayouts' }],
	...over,
});
const petty = (over: Record<string, unknown> = {}) => ({
	id: 'pc_1',
	number: 'PC/26-27/000412',
	date: '2026-05-12',
	locationId: 'loc_bar',
	gst: {
		supplierGstin: PRINTER,
		supplierName: 'Rang Printers',
		billNumber: 'RP/77',
		billDate: '2026-05-10',
		taxablePaise: 1_000_00,
		cgstPaise: 90_00,
		sgstPaise: 90_00,
		igstPaise: 0,
		credit: 'claim',
	},
	...over,
});
/** The expense bill a fee invoice makes for its charges still to be paid. */
const owed = (over: Record<string, unknown> = {}) => ({
	id: 'eb_1',
	number: 'EB/26-27/000009',
	status: 'posted',
	locationId: 'loc_bar',
	supplierGstin: AVENUES,
	supplierName: 'Infibeam Avenues Limited',
	billNumber: 'CC/05/118',
	billDate: '2026-05-31',
	interState: true,
	taxableINR: 1_000,
	cgstINR: 0,
	sgstINR: 0,
	igstINR: 180,
	blockedTaxINR: 0,
	totalINR: 1_180,
	lines: [],
	...over,
});
const billsList = (...bills: unknown[]) => ({ list: async () => bills });

describe('the one list of input tax documents', () => {
	const read = (books: Omit<TestInputTax, 'places'>, claimed: string[] = [], registration = 'reg_wb') =>
		inputTaxDocuments({ places, ...books })
			.of(registration, '2026-04-01', '2026-06-30', new Set(claimed))
			.then((found) => found.map(({ kind, bill }) => [kind, bill.entryId, bill.igst + bill.cgst + bill.sgst]));

	it('holds fee invoices and petty cash bills, each once', async () => {
		const books = {
			feeInvoices: [
				invoice(),
				invoice({ id: 'fee_saved', status: 'saved' }),
				invoice({ id: 'fee_old', date: '2026-03-31' }),
				invoice({ id: 'fee_new', date: '2026-07-01' }),
			],
			petty: [petty(), petty({ id: 'pc_back' }), petty({ id: 'pc_plain', gst: null })],
			pettyReversed: ['pc_back'],
		};
		expect(await read(books)).toEqual([
			['fee_invoice', 'fee_1', 360_00],
			['petty', 'pc_1', 180_00],
		]);
		// Both stand at West Bengal's locations.
		expect(await read(books, [], 'reg_tr')).toEqual([]);
	});

	it('reads a fee invoice and the bill of its unpaid part as one document, never as two', async () => {
		const lines = [...invoice().lines, { what: 'Setup', taxableINR: 1_000, gstINR: 180, how: 'toBePaid' }];
		const feeInvoices = [invoice({ expenseBillId: 'eb_1', lines })];
		expect(await read({ feeInvoices, expenseBills: billsList(owed()) })).toEqual([
			['fee_invoice', 'fee_1', 540_00],
		]);
		// Its bill is not of the days read (or was cancelled): the invoice stands with the charges it kept itself.
		expect(await read({ feeInvoices })).toEqual([['fee_invoice', 'fee_1', 360_00]]);
		// Not matched yet, or a bill of its own: the bill counts alone.
		expect(await read({ feeInvoices: [], expenseBills: billsList(owed()) })).toEqual([['expense', 'eb_1', 180_00]]);
	});

	it('keeps a bill a return claimed when its location moved to another GSTIN', async () => {
		const expenseBills = billsList(owed({ locationId: 'loc_tr' }));
		expect(await read({ expenseBills })).toEqual([]);
		expect(await read({ expenseBills }, ['eb_1'])).toEqual([['expense', 'eb_1', 180_00]]);
		// A fee invoice too, when the return claimed the bill of its unpaid part before the invoice was matched.
		const feeInvoices = [invoice({ locationId: 'loc_tr', expenseBillId: 'eb_1' })];
		expect(await read({ feeInvoices, expenseBills })).toEqual([]);
		expect(await read({ feeInvoices, expenseBills }, ['eb_1'])).toEqual([['fee_invoice', 'fee_1', 540_00]]);
	});

	it('reads every page of the petty cash', async () => {
		const three = [petty(), petty({ id: 'pc_2' }), petty({ id: 'pc_3' })];
		expect((await read({ petty: three, perPage: 2 })).map(([, id]) => id)).toEqual(['pc_1', 'pc_2', 'pc_3']);
	});

	it('keeps it when the location that moved was the GSTIN’s last', async () => {
		const left = { all: [{ id: 'loc_bar' }, { id: 'loc_tr' }], home: null, here: new Set<string>() };
		const books = inputTaxDocuments({ places: { under: async () => left }, expenseBills: billsList(owed()) });
		const read = async (claimed: string[]) =>
			(await books.of('reg_tr', '2026-04-01', '2026-05-31', new Set(claimed))).map(({ bill }) => bill.entryId);
		expect([await read(['eb_1']), await read([])]).toEqual([['eb_1'], []]);
	});
});

const CHART = {
	groups: [
		{ id: 'grp_bank', systemKey: 'bank_accounts' },
		{ id: 'grp_assets', systemKey: 'current_assets' },
	],
	ledgers: [
		{ id: 'led_igst', roles: ['input_igst'], nature: 'asset', groupId: 'grp_assets', name: 'Input IGST' },
		{ id: 'led_cgst', roles: ['input_cgst'], nature: 'asset', groupId: 'grp_assets', name: 'Input CGST' },
		{ id: 'led_sgst', roles: ['input_sgst'], nature: 'asset', groupId: 'grp_assets', name: 'Input SGST' },
		{ id: 'led_hdfc', roles: [], nature: 'asset', groupId: 'grp_bank', name: 'HDFC Bank 4521' },
		{ id: 'led_paypal', roles: [], nature: 'asset', groupId: 'grp_assets', name: 'PayPal clearing' },
		{ id: 'led_debtors', roles: ['debtors_control'], nature: 'asset', groupId: 'grp_assets', name: 'Customers' },
		{ id: 'led_fees', roles: ['gateway_charges'], nature: 'expense', groupId: 'grp_exp', name: 'Charges' },
	],
};
const at = (ledgerId: string, paise: number, locationId = 'loc_bar') => ({
	ledgerId,
	locationId,
	debitPaise: Math.max(0, paise),
	creditPaise: Math.max(0, -paise),
});
const charge = (type: string, id: string, date: string, lines: unknown[]) => ({
	id: `jv_${id}`,
	number: `JV/${id}`,
	kind: 'journal',
	date,
	source: { type, id },
	reversedById: null,
	reversalOfId: null,
	lines,
});
/** A dispute's or refund's fee and its GST, out of the gateway's balance (a minus: given back). */
const fee = (type: string, id: string, charged: number, gst: number) =>
	charge(type, id, '2026-05-26', [at('led_fees', charged), at('led_igst', gst), at('led_paypal', -charged - gst)]);
const payout = (id: string, date: string, over: Record<string, unknown> = {}) => ({
	id,
	kind: 'gateway',
	date,
	provider: 'CCAvenue',
	gateway: 'ccavenue',
	methodRowId: null,
	undone: null,
	...over,
});
const METHODS = [
	{ id: 'row_cc', parentId: 'row_gateways', kind: 'gateway', gateway: 'ccavenue' },
	{ id: 'row_pine', parentId: 'row_card', kind: 'card', gateway: null },
	{ id: 'row_pine_1', parentId: 'row_pine', kind: 'card', gateway: null },
];
const MAY = [
	charge('settlement', 'set_may', '2026-05-20', [
		at('led_fees', 2_000_00),
		at('led_igst', 360_00),
		at('led_hdfc', -2_360_00),
	]),
	charge('settlement', 'set_pine', '2026-05-21', [
		at('led_fees', 100_00),
		at('led_igst', 18_00),
		at('led_hdfc', -118_00),
	]),
	charge('bankLine', 'bl_1', '2026-05-22', [
		at('led_fees', 50_00),
		at('led_cgst', 4_50),
		at('led_sgst', 4_50),
		at('led_hdfc', -59_00),
	]),
	// Money from abroad: the bank is debited, less its own charge.
	charge('orderPayment', 'pay_1', '2026-05-23', [
		at('led_hdfc', 99_410_00),
		at('led_fees', 500_00),
		at('led_cgst', 45_00),
		at('led_sgst', 45_00),
		at('led_debtors', -1_00_000_00),
	]),
	charge('paypalRefund', 'rf_1', '2026-05-24', [
		at('led_fees', 30_00),
		at('led_igst', 5_40),
		at('led_paypal', -35_40),
	]),
	// A counter payment books no tax; another GSTIN's charge is that GSTIN's.
	charge('orderPayment', 'pay_2', '2026-05-24', [at('led_hdfc', 500_00), at('led_debtors', -500_00)]),
	charge('bankLine', 'bl_tr', '2026-05-25', [at('led_cgst', 9_00, 'loc_tr'), at('led_hdfc', -9_00, 'loc_tr')]),
];
const PAYOUTS = [
	payout('set_may', '2026-05-20'),
	payout('set_pine', '2026-05-21', {
		kind: 'card_machine',
		provider: 'Pine Labs',
		gateway: null,
		methodRowId: 'row_pine_1',
	}),
];
const PINE = invoice({ id: 'fee_pine', methodRowId: 'row_pine' });

describe('charges whose invoice has not come', () => {
	const uncovered = async (feeInvoices: unknown[]) => {
		const heads = { igst: 'led_igst', cgst: 'led_cgst', sgst: 'led_sgst' };
		const found = await inputTaxDocuments({
			places,
			feeInvoices,
			charges: MAY,
			payouts: PAYOUTS,
			methods: METHODS,
		}).chargesUncovered(
			{ here: new Set(['loc_bar']) },
			{ chart: CHART as never, heads },
			'2026-04-01',
			'2026-05-31',
		);
		return found.map(({ provider, month, tax }) => [provider, month, tax.igst + tax.cgst + tax.sgst]);
	};
	const OTHERS = [
		['HDFC Bank 4521', '2026-05', 9_00],
		['HDFC Bank 4521', '2026-05', 90_00],
		['PayPal clearing', '2026-05', 5_40],
	];

	it.each<[string, unknown[], unknown[]]>([
		['none has come', [], [['CCAvenue', '2026-05', 360_00], ['Pine Labs', '2026-05', 18_00], ...OTHERS]],
		['CCAvenue’s is matched', [invoice()], [['Pine Labs', '2026-05', 18_00], ...OTHERS]],
		[
			'typed and not matched yet',
			[invoice({ status: 'saved' }), PINE],
			[['CCAvenue', '2026-05', 360_00], ...OTHERS],
		],
		['another month’s', [invoice({ month: '2026-04' }), PINE], [['CCAvenue', '2026-05', 360_00], ...OTHERS]],
		['the row above the machine’s', [invoice(), PINE], OTHERS],
		[
			'of a row no longer there',
			[invoice({ methodRowId: 'row_gone' }), PINE],
			[['CCAvenue', '2026-05', 360_00], ...OTHERS],
		],
	])('%s', async (_what, feeInvoices, listed) => {
		expect(await uncovered(feeInvoices)).toEqual(listed);
	});

	it('finds a payout on any page, and names a charge no account paid by its voucher', async () => {
		const second = charge('settlement', 'set_two', '2026-05-28', [at('led_igst', 36_00), at('led_hdfc', -36_00)]);
		// Its GST split off a charge booked whole before: no balance paid it.
		const netted = charge('bankLine', 'bl_net', '2026-05-29', [at('led_igst', 9_00), at('led_fees', -9_00)]);
		const found = await inputTaxDocuments({
			places,
			charges: [second, netted] as never,
			payouts: [payout('set_may', '2026-05-20'), payout('set_two', '2026-05-28')],
			perPage: 1,
			methods: METHODS,
		}).chargesUncovered(
			{ here: new Set(['loc_bar']) },
			{ chart: CHART as never, heads: { igst: 'led_igst', cgst: 'led_cgst', sgst: 'led_sgst' } },
			'2026-05-01',
			'2026-05-31',
		);
		expect(found.map(({ provider, tax }) => [provider, tax.igst])).toEqual([
			['CCAvenue', 36_00],
			['JV/bl_net', 9_00],
		]);
	});
});

describe('a gateway’s fees on disputes and refunds', () => {
	const books = (feeInvoices: unknown[] = []) =>
		inputTaxDocuments({
			places,
			feeInvoices,
			chart: CHART,
			methods: [{ id: 'row_pp', parentId: null, gateway: 'paypal', name: { en: 'PayPal', bn: '' } }],
			disputes: [
				{ id: 'dsp_1', gateway: 'paypal' },
				{ id: 'dsp_2', gateway: 'ccavenue' },
			],
			charges: [
				fee('paymentDispute', 'dsp_1', 1_000_00, 180_00),
				// The fee given back when the case was won.
				fee('paymentDispute', 'dsp_1', -1_000_00, -180_00),
				fee('paymentDispute', 'dsp_2', 500_00, 90_00),
				fee('paymentDispute', 'dsp_gone', 70_00, 12_60),
				fee('paypalRefund', 'ppr_1', 30_00, 5_40),
			] as never,
		});

	it('are the gateway’s whose dispute or refund it was, a fee given back taken off', async () => {
		const of = (gateway: string) => books().gatewayFees(gateway, '2026-05-01', '2026-05-31');
		expect(await of('paypal')).toEqual({ chargesPaise: 30_00, gstPaise: 5_40 });
		expect(await of('ccavenue')).toEqual({ chargesPaise: 500_00, gstPaise: 90_00 });
		expect(await of('stripe')).toEqual({ chargesPaise: 0, gstPaise: 0 });
	});

	it('are covered by that gateway’s invoice of the month', async () => {
		const waiting = async (feeInvoices: unknown[]) =>
			(
				await books(feeInvoices).chargesUncovered(
					{ here: new Set(['loc_bar']) },
					{ chart: CHART as never, heads: { igst: 'led_igst', cgst: 'led_cgst', sgst: 'led_sgst' } },
					'2026-05-01',
					'2026-05-31',
				)
			).map(({ provider, tax }) => [provider, tax.igst]);
		const others = [
			['PayPal clearing', 90_00],
			['PayPal clearing', 12_60],
		];
		expect(await waiting([])).toEqual([['PayPal', 180_00], ['PayPal', -180_00], ...others, ['PayPal', 5_40]]);
		expect(await waiting([invoice({ methodRowId: 'row_pp' })])).toEqual(others);
	});
});

describe('a bank’s charges, which its own invoice covers', () => {
	const books = (feeInvoices: unknown[] = [], charges = MAY) =>
		inputTaxDocuments({
			places,
			feeInvoices,
			chart: {
				...CHART,
				ledgers: CHART.ledgers.map((one) =>
					one.id === 'led_fees' ? { ...one, roles: ['bank_charges'] } : one,
				),
			},
			charges,
			payouts: PAYOUTS,
			methods: METHODS,
			abroad: { pay_1: 590 },
		});

	it('are its statement’s, with its own part of the charges on money from abroad', async () => {
		// ₹59 on the statement; ₹590 on the money from abroad, whatever else that entry books as charges.
		expect(await books().bankCharges('led_hdfc', '2026-05-01', '2026-05-31')).toEqual({
			chargesPaise: 550_00,
			tax: { igst: 0, cgst: 49_50, sgst: 49_50 },
			entries: 2,
			locationId: 'loc_bar',
		});
		expect(await books().bankCharges('led_other', '2026-05-01', '2026-05-31')).toMatchObject({
			entries: 0,
			locationId: null,
		});
	});

	it('leave out money from abroad the foreign banks alone charged on', async () => {
		const theirs = charge('orderPayment', 'pay_3', '2026-05-27', [
			at('led_hdfc', 9_500_00),
			at('led_fees', 500_00),
			at('led_debtors', -10_000_00),
		]);
		const may = (charges: typeof MAY) => books([], charges).bankCharges('led_hdfc', '2026-05-01', '2026-05-31');
		expect(await may([theirs])).toMatchObject({ chargesPaise: 0, entries: 0, locationId: null });
		expect(await may([...MAY, theirs])).toEqual(await may(MAY));
	});

	it('are listed until the account’s invoice of the month is matched', async () => {
		const banks = async (feeInvoices: unknown[]) =>
			(
				await books(feeInvoices).chargesUncovered(
					{ here: new Set(['loc_bar']) },
					{ chart: CHART as never, heads: { igst: 'led_igst', cgst: 'led_cgst', sgst: 'led_sgst' } },
					'2026-05-01',
					'2026-05-31',
				)
			).filter(({ provider }) => provider === 'HDFC Bank 4521').length;
		const own = invoice({ id: 'fee_bank', methodRowId: 'bank:led_hdfc' });
		expect(await banks([])).toBe(2);
		expect(await banks([own])).toBe(0);
		expect(await banks([{ ...own, month: '2026-04' }, invoice({ methodRowId: 'bank:led_other' })])).toBe(2);
	});

	it('its invoice counts at the location its charges are booked at', async () => {
		const own = invoice({ methodRowId: 'bank:led_hdfc', locationId: 'loc_tr' });
		const at = async (id: string) =>
			(await books([own]).of(id, '2026-04-01', '2026-05-31')).map(({ kind, locationId }) => [kind, locationId]);
		expect([await at('reg_wb'), await at('reg_tr')]).toEqual([[], [['fee_invoice', 'loc_tr']]]);
	});
});

describe('GSTR-3B on them', () => {
	/** A line of May's 2B. */
	const line2b = (supplierGstin: string, number: string, date: string, tax: Record<string, number>) => ({
		key: `${supplierGstin}|invoice|${number}`,
		kind: 'invoice',
		supplierGstin,
		supplierName: supplierGstin,
		number,
		date,
		supplierPeriod: null,
		filedOn: null,
		taxable: 0,
		igst: 0,
		cgst: 0,
		sgst: 0,
		reverseCharge: false,
		itcAvailable: true,
		reason: null,
		amends: null,
		...tax,
	});
	const MAY_2B = {
		id: 'g2b_may',
		gstRegistrationId: 'reg_wb',
		month: '2026-05',
		decisions: {},
		lines: [
			line2b(AVENUES, 'CC/05/118', '2026-05-31', { taxable: 2_000_00, igst: 360_00 }),
			line2b(PRINTER, 'RP/77', '2026-05-10', { taxable: 1_000_00, cgst: 90_00, sgst: 90_00 }),
		],
	};
	const month3b = (books: Omit<TestInputTax, 'places'>, returns: CreditByReturn[] = [], month = '2026-05') => {
		const documents = inputTaxDocuments({ places, ...books });
		const none = { list: async () => [] };
		const twoB = new Gstr2bService(
			{ listForRegistration: async () => [MAY_2B] } as never,
			{ getRegistration: async (id: string) => ({ id, gstin: '19ABCDE1234F1Z5', terms: [] }) } as never,
			{ postedBetween: async () => [] } as never,
			documents,
			none as never,
			{} as never,
			(books.expenseBills ?? none) as never,
			{ forSupplier: async () => [] } as never,
			{ ruleSetEntries: async () => LAW } as never,
			{ of: async () => returns },
		);
		const charged = (books.charges ?? []) as ReturnType<typeof charge>[];
		const inputs = new Gstr3bInputs(
			twoB,
			documents,
			{ issuedForGstin: async () => [] } as never,
			{
				chart: async () => CHART,
				listVouchers: async () => ({ items: charged, total: charged.length }),
			} as never,
			places as never,
			{ postedBetween: async () => [] } as never,
			{ forEntry: async () => [] } as never,
			{ ...(books.expenseBills ?? none), get: async () => null } as never,
			{ forDocument: async () => [] } as never,
			{ ruleSetEntries: async () => LAW } as never,
		);
		return { return3b: inputs.collect('reg_wb', month), inputs };
	};

	it('claims a gateway’s invoice and a petty cash bill in 4(A)(5) once, and names the charges left', async () => {
		const books = {
			feeInvoices: [invoice()],
			petty: [petty()],
			charges: [
				...MAY,
				// A journal typed by hand onto input tax: no bill here can claim it.
				{ ...charge('x', 'hand', '2026-05-28', [at('led_igst', 77_00)]), source: null },
			],
			payouts: PAYOUTS,
			methods: METHODS,
		};
		const may = await month3b(books).return3b;
		expect(may.itc2b).toEqual({ igst: 360_00, cgst: 90_00, sgst: 90_00 });
		expect(may.acceptedNotInBooks).toBe(0);
		expect(may.credit.map(({ why, billId }) => [why, billId])).toEqual([
			['claimed', 'fee_1'],
			['claimed', 'pc_1'],
		]);
		expect(may.waiting.map((row) => [row.why, row.supplierName, row.number, row.tax.igst + row.tax.cgst])).toEqual([
			['charge_without_invoice', 'HDFC Bank 4521', '2026-05', 49_50],
			['charge_without_invoice', 'PayPal clearing', '2026-05', 5_40],
			['charge_without_invoice', 'Pine Labs', '2026-05', 18_00],
			['input_tax_not_listed', '', 'JV/hand', 77_00],
		]);
		// June starts from what May claimed: nothing is claimed twice, and nothing is given back.
		const june = await month3b(books, [{ months: ['2026-05'], credit: may.credit }], '2026-06').return3b;
		expect(june.credit).toEqual([]);
		expect(june.changed).toEqual({ igst: 0, cgst: 0, sgst: 0 });
	});

	it('takes back rule 37’s share of the part of a fee invoice still unpaid', async () => {
		const lines = [...invoice().lines, { what: 'Setup', taxableINR: 1_000, gstINR: 180, how: 'toBePaid' }];
		const books = {
			feeInvoices: [invoice({ expenseBillId: 'eb_1', lines })],
			expenseBills: billsList(owed()),
		};
		const claimed: CreditByReturn = {
			months: ['2026-05'],
			credit: [
				{
					why: 'claimed',
					supplierGstin: AVENUES,
					supplierName: 'Infibeam Avenues Limited',
					number: 'CC/05/118',
					date: '2026-05-31',
					billId: 'fee_1',
					tax: { igst: 540_00, cgst: 0, sgst: 0 },
				},
			],
		};
		// 180 days end on 27 November: December takes back a third of ₹540, ₹1,180 of ₹3,540 being unpaid.
		const december = await month3b(books, [claimed], '2026-12').return3b;
		expect(december.rule37).toEqual({ igst: 180_00, cgst: 0, sgst: 0 });
	});

	it('GSTR-9’s table 6 counts each on its own day', async () => {
		const { inputs } = month3b({ feeInvoices: [invoice()], petty: [petty()], charges: MAY });
		expect(Object.fromEntries(await inputs.creditTaken('reg_wb', '2026-04-01', '2027-03-31'))).toEqual({
			'2026-05': 540_00,
		});
	});
});
