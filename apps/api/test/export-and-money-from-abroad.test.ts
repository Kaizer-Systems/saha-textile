import {
	ManualPaymentWrite,
	Order,
	OrderSettings,
	TaxInvoice,
	type GstRegistration,
	type OrderPayment,
	type Shipment,
} from '@saha-textile/contracts';
import {
	addDays,
	addMonths,
	GST_LAW,
	gstYearOf,
	istDay,
	LAW_YEARS,
	NOT_CONNECTED_EINVOICE,
	NOT_CONNECTED_EWAYBILL,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { CompanyService } from '../src/company/company.service';
import type { DayChecks } from '../src/date-rules/check-day';
import { taxInvoiceData } from '../src/documents/tax-invoice-print';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { InvoicesService } from '../src/invoicing/invoices.service';
import { BooksPostingService } from '../src/ledger/books-posting';
import { hsnRateTemplates } from './hsn-rates-memory';
import { dayChecks, dayRefusal } from './day-checks';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * Money from abroad and export details (locations and money brief §5–6, decision 7, approved 7 Dec 2026). All of it
 * works only while Settings › Shipping › Orders abroad is set to export; Saha Textile keeps export off, and every test
 * here also shows the export-off path reading and writing exactly what it did before.
 */

const NOW = new Date('2026-12-05T06:00:00.000Z');
const STAFF = { id: 'adm_1', name: 'Staff' };
const issue = (error: unknown) =>
	(error as { response?: { issues?: { code: string; path: string }[] } }).response?.issues?.[0];
const EXPORT_ON = { abroadPolicy: 'standardExport', homeCountry: 'IN' };
const EXPORT_OFF = { abroadPolicy: 'exportOffIndianInvoice', homeCountry: 'IN' };
const LUT = { arn: 'AD190326001234X', validTill: '2027-03-31' };

const home = {
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700029',
	country: 'IN',
};
const abroad = { fullName: 'Mira Sen', line1: '5 Main St', city: 'Austin', postalCode: '73301', country: 'US' };

const order = (delivery: object = home, over: Record<string, unknown> = {}) =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'SO/26-27/000188',
		currency: 'INR',
		lines: [
			{
				lineId: 'a',
				productId: 'p_a',
				title: { en: 'Katan Banarasi Saree' },
				sku: 'SAR-a',
				quantity: 1,
				unitPriceINR: 101_076,
				unitPricePaid: 101_076,
				lineTotalINR: 101_076,
				lineTotalPaid: 101_076,
				held: true,
			},
		],
		subtotalINR: 101_076,
		subtotalPaid: 101_076,
		totalINR: 101_076,
		totalPaid: 101_076,
		status: 'packed',
		paymentStatus: 'unpaid',
		placedWith: 'manual',
		channel: 'admin',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Mira Sen' },
		addresses: { billing: delivery, delivery },
		balance: {
			goodsINR: 101_076,
			couponINR: 0,
			shippingINR: 0,
			totalINR: 101_076,
			paidINR: 0,
			dueINR: 101_076,
			paidAheadINR: 0,
		},
		createdAt: '2026-12-01T05:00:00.000Z',
		...over,
	});

function harness(start: Order, shippingSettings: object | null) {
	let stored = start;
	const payments: OrderPayment[] = [];
	const shipments: Shipment[] = [];
	const posted: OrderPayment[] = [];
	const service = new AdminOrdersService(
		{
			findById: async () => stored,
			update: async (next: Order) => (stored = { ...next, revision: next.revision + 1 }),
		} as never,
		{
			listByOrder: async () => payments,
			save: async (payment: OrderPayment) => (payments.push(payment), payment),
		} as never,
		{ listByOrder: async () => [] } as never,
		{
			listByOrder: async () => [...shipments],
			courierNames: async () => [],
			save: async (row: Shipment) => (shipments.push(row), row),
		} as never,
		{ get: async () => OrderSettings.parse({}) } as never,
		{ findById: async () => null } as never,
		{ balance: async () => 0, append: async () => undefined } as never,
		NOT_CONNECTED_EINVOICE,
		NOT_CONNECTED_EWAYBILL,
		{
			issue: async () => `RC/26-27/00000${payments.length + 1}`,
			childNumber: async (_kind: string, number: string, n: number) => `${number}/P${n}`,
		} as never,
		{ check: async (input: object) => input } as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) } as never,
		{ reserve: async () => undefined, release: async () => undefined, sell: async () => new Map() } as never,
		null,
		null,
		null,
		null,
		{ paymentReceived: async (payment: OrderPayment) => void posted.push(payment) } as never,
	);
	if (shippingSettings)
		(service as unknown as { shippingRules: unknown }).shippingRules = {
			getSettings: async () => shippingSettings,
		};
	return { service, payments, shipments, posted, current: () => stored };
}

const fromAbroad = (over: Record<string, unknown> = {}) =>
	ManualPaymentWrite.parse({
		method: 'bankTransfer',
		amountINR: 101_076,
		reference: 'SWIFT HDFCINBB · UTR HDFCR52026120400123',
		receivedOn: '2026-12-04',
		revision: 0,
		abroad: {
			currency: 'USD',
			amountSent: 1_200,
			bankRate: 84.6125,
			foreignCharges: 15,
			ourChargesINR: 590,
			firaNumber: 'FIRA0098817726',
			firaDate: '2026-12-04',
		},
		...over,
	});

describe('Record payment › From abroad', () => {
	it('keeps the buyer’s currency and the bank’s figures on the usual payment, with its receipt number', async () => {
		const { service, payments, posted, current } = harness(order(abroad), EXPORT_ON);
		await service.recordPayment('ord_1', fromAbroad(), STAFF, NOW);
		expect(payments[0]).toMatchObject({
			method: 'bankTransfer',
			state: 'received',
			amountINR: 101_076,
			currency: 'USD',
			amount: 1_200,
			reference: 'SWIFT HDFCINBB · UTR HDFCR52026120400123',
			receivedOn: '2026-12-04',
			receiptNumber: 'RC/26-27/000001',
			abroad: {
				currency: 'USD',
				amountSent: 1_200,
				bankRate: 84.6125,
				foreignCharges: 15,
				ourChargesINR: 590,
				rupeesCreditedINR: 99_675.81,
				firaNumber: 'FIRA0098817726',
				firaDate: '2026-12-04',
			},
		});
		expect(posted[0]?.abroad?.rupeesCreditedINR).toBe(99_675.81);
		expect(current().paymentStatus).toBe('paid');
		expect(current().history.at(-1)?.detail).toMatchObject({ currency: 'USD', amount: 1_200 });
	});

	it('is refused while export is off, as anything but a bank transfer already in, and when nothing is left', async () => {
		const off = harness(order(abroad), EXPORT_OFF);
		const refusedOff = await off.service.recordPayment('ord_1', fromAbroad(), STAFF, NOW).catch((e) => e);
		expect(issue(refusedOff)).toMatchObject({ code: 'abroad_export_off', path: 'abroad' });
		// No shipping settings stored: export off, the default.
		const unset = harness(order(abroad), null);
		expect(issue(await unset.service.recordPayment('ord_1', fromAbroad(), STAFF, NOW).catch((e) => e))?.code).toBe(
			'abroad_export_off',
		);
		const on = () => harness(order(abroad), EXPORT_ON).service;
		expect(
			issue(
				await on()
					.recordPayment('ord_1', fromAbroad({ method: 'upi' }), STAFF, NOW)
					.catch((e) => e),
			),
		).toMatchObject({ code: 'abroad_bank_transfer_only', path: 'method' });
		expect(
			issue(
				await on()
					.recordPayment('ord_1', fromAbroad({ received: false }), STAFF, NOW)
					.catch((e) => e),
			)?.code,
		).toBe('abroad_bank_transfer_only');
		const eaten = fromAbroad();
		eaten.abroad = { ...eaten.abroad!, amountSent: 10, foreignCharges: 0, ourChargesINR: 846.13 };
		expect(
			issue(
				await on()
					.recordPayment('ord_1', eaten, STAFF, NOW)
					.catch((e) => e),
			),
		).toMatchObject({
			code: 'abroad_nothing_credited',
			path: 'abroad',
		});
		expect(off.payments).toEqual([]);
	});

	it('leaves a rupee payment exactly as before', async () => {
		const { service, payments, current } = harness(order(), EXPORT_ON);
		await service.recordPayment('ord_1', fromAbroad({ abroad: null }), STAFF, NOW);
		expect(payments[0]).toMatchObject({ currency: 'INR', amount: 101_076 });
		expect('abroad' in (payments[0] as object)).toBe(false);
		expect(Object.keys(current().history.at(-1)?.detail ?? {})).toEqual([
			'method',
			'amountINR',
			'reference',
			'received',
		]);
	});
});

describe('the order page while export is on or off', () => {
	it('says export is on, and whether Shipped asks for the shipping bill; says nothing while it is off', async () => {
		const goingAbroad = await harness(order(abroad), EXPORT_ON).service.detail('ord_1', NOW);
		expect(goingAbroad).toMatchObject({ exportOn: true, exportShipment: true });
		const atHome = await harness(order(), EXPORT_ON).service.detail('ord_1', NOW);
		expect(atHome.exportOn).toBe(true);
		expect('exportShipment' in atHome).toBe(false);
		const off = await harness(order(abroad), EXPORT_OFF).service.detail('ord_1', NOW);
		expect('exportOn' in off || 'exportShipment' in off).toBe(false);
		// An address kept before countries were: the home country.
		const { country: _country, ...noCountry } = abroad;
		const before = order(abroad);
		const kept = { ...before, addresses: { ...before.addresses, delivery: noCountry } } as unknown as Order;
		const old = await harness(kept, EXPORT_ON).service.detail('ord_1', NOW);
		expect('exportShipment' in old).toBe(false);
		const coded = await harness(order({ ...home, country: 'IN', countryCode: 'GB' }), EXPORT_ON).service.detail(
			'ord_1',
			NOW,
		);
		expect(coded.exportShipment).toBe(true);
	});
});

describe('Shipped › Export', () => {
	const shipped = (extra: object = {}) => ({
		to: 'shipped' as const,
		comment: null,
		shipped: {
			mode: 'manual' as const,
			courierName: 'DHL Express',
			trackingNumber: '4417 0981 22',
			trackingUrl: null,
			shippedOn: '2026-12-05',
			extraDeliveryINR: 0,
			...extra,
		},
		delivered: null,
		cancel: null,
		lineIds: [],
		revision: 0,
	});
	const bill = { shippingBillNumber: '5512309', shippingBillDate: '2026-12-05', portCode: 'INCCU4' };
	// Under the e-way bill's ₹50,000, so Shipped needs none.
	const small = { paymentStatus: 'paid', balance: { ...order().balance, goodsINR: 5_000 } };
	const paid = () => order(abroad, small);

	it('needs the shipping bill and port for a parcel going abroad, and keeps them on the parcel', async () => {
		const missing = harness(paid(), EXPORT_ON);
		const refused = await missing.service.changeStatus('ord_1', shipped(), STAFF, NOW).catch((e) => e);
		expect(issue(refused)).toMatchObject({ code: 'export_details_needed', path: 'export' });
		expect(missing.shipments).toEqual([]);
		const given = harness(paid(), EXPORT_ON);
		await given.service.changeStatus('ord_1', shipped({ export: bill }), STAFF, NOW);
		expect(given.shipments[0]?.export).toEqual(bill);
	});

	it('leaves every other parcel as before, even when the screen sends details', async () => {
		const atHome = harness(order(home, small), EXPORT_ON);
		await atHome.service.changeStatus('ord_1', shipped({ export: bill }), STAFF, NOW);
		expect('export' in (atHome.shipments[0] as object)).toBe(false);
		const off = harness(paid(), EXPORT_OFF);
		await off.service.changeStatus('ord_1', shipped({ export: bill }), STAFF, NOW);
		expect('export' in (off.shipments[0] as object)).toBe(false);
	});
});

describe('money from abroad in the books', () => {
	it('posts the bank’s rupees, the charges with their GST and the exchange gap', async () => {
		const post = vi.fn(async (request: { idempotencyKey: string }) => ({ id: 'jv_1', ...request }));
		const books = new BooksPostingService(
			{ post } as never,
			{ get: async () => ({ receivedByBank: 'led_hdfc' }) } as never,
			{ list: async () => [] } as never,
			{ listForOrder: async () => [] } as never,
			{ listByOrder: async () => [] } as never,
			{ listForOrder: async () => [] } as never,
			{ booksSetUp: async () => true } as never,
		);
		const payment = {
			id: 'pay_1',
			method: 'bankTransfer',
			state: 'received',
			amountINR: 101_076,
			receivedOn: '2026-12-04',
			recordedAt: '2026-12-04T05:00:00.000Z',
			receiptNumber: 'RC/26-27/000001',
			gateway: null,
			abroad: { amountSent: 1_200, bankRate: 84.6125, foreignCharges: 15, ourChargesINR: 590 },
		};
		await books.paymentReceived(
			payment as never,
			{ id: 'ord_1', orderNumber: 'SO/26-27/000188', shipsFromLocationId: 'loc_bar' },
			{} as never,
			null,
		);
		expect(post.mock.calls[0]?.[0]).toMatchObject({
			idempotencyKey: 'receipt:pay_1',
			lines: [
				{ ledger: { id: 'led_hdfc' }, debitPaise: 9_967_581 },
				{ ledger: { role: 'bank_charges' }, debitPaise: 176_919 },
				{ ledger: { role: 'input_cgst' }, debitPaise: 4_500 },
				{ ledger: { role: 'input_sgst' }, debitPaise: 4_500 },
				{ ledger: { role: 'customer_advances' }, creditPaise: 10_107_600 },
				{ ledger: { role: 'exchange_difference' }, creditPaise: 45_900 },
			],
		});
	});
});

describe('export invoices', () => {
	const REG = { id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', stateCode: '19', terms: [] };
	const BARASAT = {
		id: 'loc_bar',
		name: 'Barasat warehouse',
		active: true,
		warehouse: true,
		shipsOnline: true,
		gstRegistrationId: 'reg_wb',
		address: '11/1A K.B. Bose Road',
		city: 'Barasat',
		pin: '700124',
		createdAt: '2026-11-23T00:00:00.000Z',
	};
	const withTax = (o: Order) =>
		({
			...o,
			lines: o.lines.map((l) => ({ ...l, lineTotalINR: 10_500, tax: { hsn: '5007' } })),
			shipping: { chargeINR: 0 },
		}) as Order;
	function invoices(registration: object, settings: object) {
		const stored: TaxInvoice[] = [];
		const service = new InvoicesService(
			{
				findByShipment: async () => null,
				listForOrder: async () => [...stored],
				insert: async (invoice: TaxInvoice) => void stored.push(invoice),
			} as never,
			{
				getFeatures: async () => ({ on: { tax_invoices: true } }),
				getRegistration: async () => registration,
				findRegistrationByGstin: async () => registration,
			} as never,
			{ list: async () => [BARASAT] } as never,
			{ get: async () => ({ tradeName: 'K.R. Marketing', gstin: REG.gstin }) } as never,
			{ findById: async () => ({}) } as never,
			{ issue: async () => 'TI/26-27/000311' } as never,
			{ post: async () => ({ id: 'jv_1' }) } as never,
			{ withTransaction: async <T>(work: (context: never) => Promise<T>) => work({} as never) } as never,
			{ advanceHeldINR: async () => 0 } as never,
			hsnRateTemplates,
			{ getSettings: async () => settings } as never,
		);
		return (o: Order) =>
			service.issueAtDispatch(
				{ order: withTax(o), shipmentId: 'shp_1', lineIds: ['a'], actorId: null, at: NOW.toISOString() },
				{} as never,
			);
	}
	const usd = {
		currency: 'USD',
		currencyRecord: {
			code: 'USD',
			rateFromINR: 1 / 84.23,
			inrPerUnit: null,
			source: 'fetch',
			rateSetAt: null,
			markupPercent: 6,
			pricedAt: '2026-12-01T05:00:00.000Z',
		},
	};

	it('goes out under the LUT in force without IGST, in the order’s currency', async () => {
		const made = await invoices({ ...REG, lut: LUT }, EXPORT_ON)(order(abroad, usd));
		expect(made).toMatchObject({
			placeOfSupply: '96',
			interState: true,
			igstINR: 0,
			taxableINR: 10_500,
			export: { basis: 'lut', lut: LUT, currency: 'USD', rateINR: 84.23 },
		});
		expect(made?.lines[0]).toMatchObject({ ratePercent: 5, igstINR: 0 });
	});

	it('pays IGST when no LUT is in force', async () => {
		const made = await invoices({ ...REG, lut: { ...LUT, validTill: '2026-03-31' } }, EXPORT_ON)(order(abroad));
		expect(made).toMatchObject({
			igstINR: 500,
			export: { basis: 'igst', lut: null, currency: 'INR', rateINR: null },
		});
	});

	it('bills goods staying at home as any sale while export is on, and changes nothing while it is off', async () => {
		const atHome = await invoices(REG, EXPORT_ON)(order(home));
		expect(atHome).toMatchObject({ placeOfSupply: '19', interState: false, cgstINR: 250 });
		expect('export' in (atHome as object)).toBe(false);
		const off = await invoices({ ...REG, lut: LUT }, EXPORT_OFF)(order(home));
		expect('export' in (off as object)).toBe(false);
	});
});

describe('the printed export invoice', () => {
	const base = TaxInvoice.parse({
		id: 'ti_1',
		number: 'TI/26-27/000311',
		date: '2026-12-05',
		gstRegistrationId: 'reg_wb',
		gstin: '19DBYPS6736R1ZZ',
		locationId: 'loc_bar',
		orderId: 'ord_1',
		orderNumber: 'SO/26-27/000188',
		seller: { name: 'K.R. Marketing', gstin: '19DBYPS6736R1ZZ', address: 'Barasat', stateCode: '19' },
		buyer: { name: 'Mira Sen', gstin: null, address: '5 Main St, Austin', stateCode: '96' },
		placeOfSupply: '96',
		interState: true,
		lines: [
			{
				lineId: 'a',
				sku: 'S1',
				title: 'Saree',
				hsn: '5007',
				quantity: 1,
				unitPriceINR: 10_500,
				ratePercent: 5,
				taxableINR: 10_500,
				totalINR: 10_500,
			},
		],
		taxableINR: 10_500,
		cgstINR: 0,
		sgstINR: 0,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: 10_500,
		createdAt: '2026-12-05T06:00:00.000Z',
	});

	it('opens its declaration with the endorsement; any other invoice keeps its own words', () => {
		const exported = { ...base, export: { basis: 'lut' as const, lut: LUT, currency: 'USD', rateINR: 84.23 } };
		expect(taxInvoiceData(exported, { name: 'K.R. Marketing', lines: [] }, 'original', null).signatures).toEqual({
			declaration:
				'Supply meant for export under LUT without payment of IGST (LUT ARN AD190326001234X). We declare that this document shows the actual price of the goods described and that all particulars are true and correct.',
		});
		expect(
			taxInvoiceData(base, { name: 'K.R. Marketing', lines: [] }, 'original', null).signatures?.['declaration'],
		).toBe(
			'We declare that this document shows the actual price of the goods described and that all particulars are true and correct.',
		);
	});
});

describe('GSTR-1 table 6A', () => {
	const invoice = (over: Record<string, unknown>) =>
		TaxInvoice.parse({
			id: 'ti_1',
			number: 'TI/26-27/000311',
			date: '2026-12-05',
			gstRegistrationId: 'reg_wb',
			gstin: '19DBYPS6736R1ZZ',
			locationId: 'loc_bar',
			orderId: 'ord_1',
			orderNumber: 'SO/26-27/000188',
			shipmentId: 'shp_1',
			seller: { name: 'K.R. Marketing', gstin: '19DBYPS6736R1ZZ', address: '', stateCode: '19' },
			buyer: { name: 'Mira Sen', gstin: null, address: '', stateCode: '96' },
			placeOfSupply: '96',
			interState: true,
			lines: [
				{
					lineId: 'a',
					sku: 'S1',
					title: 'Saree',
					hsn: '50072010',
					quantity: 1,
					unitPriceINR: 10_500,
					ratePercent: 5,
					taxableINR: 10_500,
					totalINR: 10_500,
				},
			],
			taxableINR: 10_500,
			cgstINR: 0,
			sgstINR: 0,
			igstINR: 0,
			roundOffINR: 0,
			totalINR: 10_500,
			createdAt: '2026-12-05T06:00:00.000Z',
			...over,
		});
	const exportDetails = { basis: 'lut', lut: LUT, currency: 'USD', rateINR: 84.23 };
	const REGISTRATION = {
		id: 'reg_wb',
		gstin: '19DBYPS6736R1ZZ',
		stateCode: '19',
		terms: [{ from: '2026-04-01', hsnDigits: 6 }],
	} as unknown as GstRegistration;
	function returns(sales: TaxInvoice[], parcels: object[] | null) {
		const findByIds = vi.fn(async () => parcels ?? []);
		const service = new GstReturnsService(
			{} as never,
			{} as never,
			{} as never,
			{ listForGstin: async () => sales, get: async () => null } as never,
			{ listForGstin: async () => [] } as never,
			{ listForGstin: async () => [] } as never,
			{ ruleSetEntries: async () => [...GST_LAW.entries, ...LAW_YEARS.entries] } as never,
			{} as never,
			{} as never,
			{} as never,
			{ branchInvoicesFrom: async () => [] } as never,
			{} as never,
			(parcels ? { findByIds } : null) as never,
		);
		return { work: () => service.gstr1Between(REGISTRATION, '2026-12-01', '2026-12-31', '2026-12'), findByIds };
	}

	it('reports each export’s shipping bill and port from its parcel', async () => {
		const { work, findByIds } = returns(
			[
				invoice({ export: exportDetails }),
				invoice({ id: 'ti_2', number: 'TI/26-27/000312', shipmentId: 'shp_2', export: exportDetails }),
			],
			[
				{
					id: 'shp_1',
					export: { shippingBillNumber: '5512309', shippingBillDate: '2026-12-05', portCode: 'INCCU4' },
				},
				{ id: 'shp_2' },
			],
		);
		const exp = (await work()).portal.exp[0]?.inv ?? [];
		expect(findByIds).toHaveBeenCalledWith(['shp_1', 'shp_2']);
		expect(exp[0]).toMatchObject({ sbpcode: 'INCCU4', sbnum: '5512309', sbdt: '05-12-2026' });
		expect('sbnum' in (exp[1] as object)).toBe(false);
	});

	it('asks for no parcel when no invoice is an export, or when parcels can’t be read', async () => {
		const plain = returns([invoice({})], []);
		await plain.work();
		expect(plain.findByIds).not.toHaveBeenCalled();
		const noParcels = returns([invoice({ export: exportDetails })], null);
		expect('sbnum' in ((await noParcels.work()).portal.exp[0]?.inv[0] as object)).toBe(false);
	});
});

describe('the LUT on a GST registration', () => {
	const GSTIN = '19DBYPS6736R1ZZ';
	const terms = {
		from: '2026-04-01',
		kind: 'regular' as const,
		scheme: 'monthly' as const,
		compositionRatePercent: null,
		lastYearTurnoverINR: 0,
		eInvoice: false,
		eInvoiceThirtyDays: false,
		annualReturn: true,
		reconciliationStatement: false,
		hsnDigits: 6 as const,
	};
	function company(dates: DayChecks | null = null) {
		const regs = new Map<string, GstRegistration>();
		const repo = {
			getRegistration: async (id: string) => regs.get(id) ?? null,
			findRegistrationByGstin: async () => null,
			saveRegistration: async (r: GstRegistration) => void regs.set(r.id, r),
		};
		const service = new CompanyService(
			repo as never,
			{ get: async () => null, nameHome: async () => undefined } as never,
			{ ruleSetEntries: async (code: string) => (code === 'RS-YEARS' ? LAW_YEARS.entries : []) } as never,
			{
				append: async (row: unknown) => row,
			} as never,
			null,
			null,
			null,
			null,
			null,
			dates,
		);
		const save = (id: string | null, lut?: typeof LUT | null) =>
			service.saveRegistration(
				id,
				{
					gstin: GSTIN,
					legalName: '',
					tradeName: '',
					terms,
					active: true,
					...(lut !== undefined ? { lut } : {}),
				},
				true,
				() => 'reg_1',
				null,
				id && (regs.get(id)?.updatedAt ?? null),
			);
		return { save };
	}

	it('is kept when export is on, kept when a save leaves it out, and cleared with null', async () => {
		const { save } = company();
		expect('lut' in (await save(null))).toBe(false);
		expect((await save('reg_1', LUT)).lut).toEqual(LUT);
		expect((await save('reg_1')).lut).toEqual(LUT);
		expect((await save('reg_1', null)).lut).toBeNull();
	});

	it('runs to the last day of this GST year or of the next, and to no other day', async () => {
		const { save } = company(dayChecks());
		const year = String(gstYearOf(LAW_YEARS.entries, istDay(new Date()))?.to);
		const next = addMonths(year, 12);
		await save(null);
		const till = (validTill: string) => save('reg_1', { ...LUT, validTill });
		for (const day of [addDays(year, -1), addDays(year, 1), addDays(next, 1), addMonths(next, 12)])
			await expect(till(day)).rejects.toMatchObject(dayRefusal('date_not_year_end'));
		for (const day of [year, next]) expect((await till(day)).lut?.validTill).toBe(day);
	});
});
