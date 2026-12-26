import type { Order } from '@saha-textile/contracts';
import { financialYearOfDay } from '@saha-textile/core-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InvoicesService } from '../src/invoicing/invoices.service';
import { BooksPostingService } from '../src/ledger/books-posting';
import { hsnRateTemplates } from './hsn-rates-memory';

/**
 * What is done at a moment stands in the books on India's day of that moment, whatever clock the computer keeps: at a
 * year's, a month's and a day's end, on 29 February, on Boxing Day, and while clocks elsewhere are put forward or back.
 */
const ZONES = ['UTC', 'Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Australia/Lord_Howe'];

const MOMENTS: readonly [what: string, at: string, day: string, year: string][] = [
	['the last minute of a financial year', '2027-03-31T18:29:59.999Z', '2027-03-31', '2026-27'],
	['the first of the next', '2027-03-31T18:30:00.000Z', '2027-04-01', '2027-28'],
	['05:29 in India, the day before in UTC', '2027-03-31T23:59:59.999Z', '2027-04-01', '2027-28'],
	['05:30 in India, the same day in UTC', '2027-04-01T00:00:00.000Z', '2027-04-01', '2027-28'],
	['the last minute of a February of 28 days', '2027-02-28T18:29:59.999Z', '2027-02-28', '2026-27'],
	['the first after it', '2027-02-28T18:30:00.000Z', '2027-03-01', '2026-27'],
	['the first minute of 29 February', '2028-02-28T18:30:00.000Z', '2028-02-29', '2027-28'],
	['its last', '2028-02-29T18:29:59.999Z', '2028-02-29', '2027-28'],
	['the first minute of 26 December', '2026-12-25T18:30:00.000Z', '2026-12-26', '2026-27'],
	['its last', '2026-12-26T18:29:59.999Z', '2026-12-26', '2026-27'],
	['the last minute of a calendar year', '2026-12-31T18:29:59.999Z', '2026-12-31', '2026-27'],
	['the first of the next', '2026-12-31T18:30:00.000Z', '2027-01-01', '2026-27'],
	['the hour New York leaves out', '2027-03-14T07:00:00.000Z', '2027-03-14', '2026-27'],
	['the hour New York has twice', '2027-11-07T06:30:00.000Z', '2027-11-07', '2027-28'],
	['the hour London leaves out', '2027-03-28T01:00:00.000Z', '2027-03-28', '2026-27'],
	['the hour London has twice', '2027-10-31T01:30:00.000Z', '2027-10-31', '2027-28'],
	['the hour Sydney has twice', '2027-04-03T16:30:00.000Z', '2027-04-03', '2027-28'],
	['the hour Sydney leaves out', '2027-10-02T16:00:00.000Z', '2027-10-02', '2027-28'],
];

type Request = { date: string };
const place = { id: 'loc_bar', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' };

function books() {
	const dates: string[] = [];
	const landing = { receivedByBank: 'led_hdfc', paidByBank: 'led_hdfc', updatedAt: null, updatedBy: null };
	const service = new BooksPostingService(
		{
			post: async (request: Request) => (dates.push(request.date), { id: 'jv_1' }),
			reverseByKey: async (_key: string, write: Request) => (dates.push(write.date), { id: 'jv_2' }),
			voucherByKey: async () => null,
			ensureRoleLedger: async (role: string) => `led_${role}`,
			beforeBooks: async () => false,
			chart: async () => ({
				groups: [],
				ledgers: [{ id: 'led_adv', systemKey: 'customer_advances', active: true }],
			}),
		} as never,
		{ get: async () => landing } as never,
		{ list: async () => [place] } as never,
		{ listForOrder: async () => [] } as never,
		{ listByOrder: async () => [] } as never,
		{ listForOrder: async () => [] } as never,
		{ booksSetUp: async () => true } as never,
	);
	return { service, dates };
}

const CTX = {} as never;
const TAX = { taxableINR: 200, cgstINR: 5, sgstINR: 5, igstINR: 0, totalINR: 210 };
type Books = ReturnType<typeof books>['service'];
/** One posting of each kind whose day is read from a moment; a day a person picks is posted as it was picked. */
const KINDS: Readonly<Record<string, (service: Books, at: string) => Promise<unknown>>> = {
	'money received': (service, at) =>
		service.paymentReceived(
			{ id: 'pay_1', method: 'bankTransfer', state: 'received', amountINR: 4_680, recordedAt: at } as never,
			{ id: 'ord_1', orderNumber: 'ST-1', shipsFromLocationId: 'loc_bar' },
			CTX,
			null,
		),
	'a payment to a supplier taken back': (service, at) =>
		service.supplierPaymentReversed({ id: 'pay_9', reversedAt: at } as never, CTX, null),
	'a purchase entry voided': (service, at) =>
		service.purchaseEntryVoided({ id: 'pe_1', number: 'PE/1', totals: TAX, voidedAt: at } as never, CTX, null),
	'goods sent back to a supplier': (service, at) =>
		service.purchaseReturnSent({ id: 'prt_1', number: 'DN/1', ...TAX, sentAt: at } as never, true, CTX, null),
	'stock written off': (service, at) =>
		service.stockAdjusted(
			{
				id: 'sa_1',
				number: 'SA/1',
				action: 'remove',
				outcome: 'writtenOff',
				reasonCode: 'damage',
				valueINR: 100,
				inputTaxINR: 5,
				at,
				locationId: 'loc_bar',
			} as never,
			CTX,
			null,
		),
	'a gift card sold': (service) =>
		service.giftCardSold(
			{ id: 'gc_1', last4: '7Q4R', amountINR: 5_000, orderNumber: 'ST-1' },
			'loc_bar',
			{ id: 'led_gc' },
			CTX,
		),
};

/** A tax invoice made as the parcel leaves: its own day, the day it is numbered by and the day it is posted on. */
async function invoiceDays(at: string) {
	const numbered: Date[] = [];
	const posted: string[] = [];
	const address = { fullName: 'Asha', line1: 'Main Road', city: 'Barasat', postalCode: '700124', country: 'IN' };
	const service = new InvoicesService(
		{ findByShipment: async () => null, listForOrder: async () => [], insert: async () => undefined } as never,
		{
			getFeatures: async () => ({ on: { tax_invoices: true } }),
			getRegistration: async () => ({ id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', stateCode: '19', terms: [] }),
			findRegistrationByGstin: async () => null,
		} as never,
		{
			list: async () => [{ ...place, gstRegistrationId: 'reg_wb', address: 'K.B. Bose Road', city: 'Barasat' }],
		} as never,
		{ get: async () => ({ tradeName: 'K.R. Marketing', legalName: 'Proprietor' }) } as never,
		{ findById: async () => ({ hsnCode: null }) } as never,
		{
			issue: async (_kind: string, on: { date: Date }) => (numbered.push(on.date), 'TI/1'),
			previousInSeries: async () => '',
		} as never,
		{ post: async (request: Request) => (posted.push(request.date), { id: 'jv_1' }) } as never,
		{ withTransaction: async <T>(work: (context: never) => Promise<T>) => work(CTX) } as never,
		{ advanceHeldINR: async () => 10_000_000 } as never,
		hsnRateTemplates,
	);
	const line = { quantity: 1, unitPriceINR: 1_050, unitPricePaid: 1_050, lineTotalINR: 1_050, lineTotalPaid: 1_050 };
	const order = {
		id: 'ord_1',
		orderNumber: 'ST-1',
		currency: 'INR',
		status: 'packed',
		paymentStatus: 'paid',
		shipsFromLocationId: 'loc_bar',
		buyer: { kind: 'person', name: 'Asha' },
		addresses: { billing: { ...address, gstStateCode: '19' }, delivery: { ...address, gstStateCode: '19' } },
		shipping: { chargeINR: 0 },
		lines: [
			{
				lineId: 'a',
				productId: 'p1',
				variationId: 'v1',
				title: { en: 'Saree' },
				sku: 'S',
				tax: { hsn: '5007' },
				...line,
			},
		],
		subtotalINR: 1_050,
		subtotalPaid: 1_050,
		totalINR: 1_050,
		totalPaid: 1_050,
	} as unknown as Order;
	const invoice = await service.issueAtDispatch(
		{ order, shipmentId: 'shp_1', lineIds: ['a'], actorId: null, at },
		CTX,
	);
	return { own: invoice?.date, numbered, posted };
}

describe.each(ZONES)('on a computer in %s', (zone) => {
	beforeEach(() => void vi.stubEnv('TZ', zone));
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllEnvs();
	});

	it.each(MOMENTS)('%s, %s, is %s in the books', async (_what, at, day, year) => {
		// Nothing but the clock is held still.
		vi.useFakeTimers({ now: new Date(at), toFake: ['Date'] });
		for (const [kind, post] of Object.entries(KINDS)) {
			const { service, dates } = books();
			await post(service, at);
			// An entry voided takes back two postings: its own, and its credit written off before.
			expect([...new Set(dates)], kind).toEqual([day]);
		}
		expect(await invoiceDays(at)).toEqual({ own: day, numbered: [new Date(at)], posted: [day] });
		expect(financialYearOfDay(day, 4).label).toBe(year);
	});
});
