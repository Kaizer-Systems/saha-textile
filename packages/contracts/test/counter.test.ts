import { describe, expect, it } from 'vitest';

import {
	CounterBill,
	CounterBuyerWrite,
	CounterExchange,
	CounterExchangeWrite,
	CounterHere,
	CounterQuote,
	CounterQuoteWrite,
	CounterSaleWrite,
	CounterScan,
	CounterScanQuery,
	CounterSummaryQuery,
} from '../src/counter';
import { OrderPayment, PaymentMethod } from '../src/order-payment';
import { CreditNoteRefundWrite } from '../src/returns';

/** Counter mode (accounts brief P): what a counter sale, an exchange and the day's summary take. */

describe('counter contracts', () => {
	it('takes the price written on the leaf for a sale from a paper book, and a price for no other sale', () => {
		const line = { productId: 'p1', quantity: 1 };
		const paper = { bookId: 'pb_1', leaf: '0041', day: '2026-11-28', booksOn: '2026-12-01' };
		const read = (over: object) =>
			CounterSaleWrite.safeParse({
				locationId: 'loc_hati',
				lines: [line],
				buyer: {},
				payments: [{ method: 'cash', amountINR: 5250 }],
				expectedTotalINR: 5250,
				salesmanEmployeeId: 'emp_sohini',
				requestKey: 'counter-9b1c',
				...over,
			});
		const problems = (over: object) =>
			read(over).error?.issues.map(({ path, message }) => [path.join('.'), message]);
		expect(read({ paper, lines: [{ ...line, priceINR: 5250 }] }).success).toBe(true);
		// A free piece is a price too: nought, written down.
		expect(read({ paper, lines: [{ ...line, priceINR: 0 }] }).success).toBe(true);
		expect(problems({ paper, lines: [{ ...line, priceINR: 5250 }, line] })).toEqual([
			['lines.1.priceINR', 'leaf_price_needed'],
		]);
		expect(problems({ lines: [{ ...line, priceINR: 1 }] })).toEqual([['lines.0.priceINR', 'price_only_on_a_leaf']]);
		expect(problems({ paper: { ...paper, leaf: 'HB/0041' }, lines: [{ ...line, priceINR: 1 }] })?.[0]?.[0]).toBe(
			'paper.leaf',
		);
		expect(problems({ paper: { ...paper, day: '28-11-2026' }, lines: [{ ...line, priceINR: 1 }] })?.[0]?.[0]).toBe(
			'paper.day',
		);
		// An exchange sells at today's price: one sent with its lines is dropped.
		expect(
			CounterExchangeWrite.parse({
				back: [{ lineId: 'l1', quantity: 1, goes: 'stock' }],
				out: [{ ...line, priceINR: 1 }],
				settle: 'cash',
				expectedBackINR: 0,
				expectedOutINR: 0,
				requestKey: 'counter-exchange-7f3a',
			}).out[0],
		).not.toHaveProperty('priceINR');
	});

	it('takes a sale with an optional address and GSTIN, printed on the roll unless A4 is asked for', () => {
		const sale = CounterSaleWrite.parse({
			locationId: 'loc_gar',
			lines: [{ productId: 'p1', quantity: 1 }],
			buyer: {},
			payments: [{ method: 'cash', amountINR: 100 }],
			expectedTotalINR: 100,
			salesmanEmployeeId: 'emp_sohini',
			requestKey: 'counter-9b1c',
		});
		// A bill with no key of its own could be made twice by a second press.
		expect(CounterSaleWrite.safeParse({ ...sale, requestKey: undefined }).success).toBe(false);
		expect(sale).toMatchObject({ print: 'roll80', cashHandedINR: 0, buyer: { gstin: '', address: '' } });
		expect(CounterBuyerWrite.parse({ gstin: '19aaaaa0000a1z5' }).gstin).toBe('19AAAAA0000A1Z5');
		expect(CounterBuyerWrite.safeParse({ gstin: 'nope' }).success).toBe(false);
		expect(CounterSaleWrite.safeParse({ ...sale, print: 'a5' }).success).toBe(false);
		// Sold by: the server refuses a sale without it (Salesman and commission brief, R3-2); the shape takes it.
		expect(sale.salesmanEmployeeId).toBe('emp_sohini');
		const exchange = CounterExchangeWrite.parse({
			back: [{ lineId: 'l1', quantity: 1, goes: 'stock' }],
			settle: 'cash',
			expectedBackINR: 1250,
			expectedOutINR: 650,
			requestKey: 'counter-exchange-7f3a',
		});
		expect(CounterExchangeWrite.safeParse({ ...exchange, requestKey: undefined }).success).toBe(false);
		expect([exchange.out, exchange.reason, exchange.salesmanEmployeeId]).toEqual([[], 'changed_mind', undefined]);
		expect(CounterExchangeWrite.safeParse({ ...exchange, settle: 'store_credit' }).success).toBe(false);
		expect(
			CounterExchange.parse({
				creditNoteId: 'cn1',
				creditNoteNumber: 'CN/26-27/000014',
				backINR: 1250,
				outINR: 650,
				differenceINR: -600,
				sale: null,
			}).differenceINR,
		).toBe(-600);
		expect(
			CounterBill.parse({
				orderId: 'o1',
				orderNumber: 'ST-1',
				locationId: 'loc_gar',
				buyerName: 'Shreya',
				buyerPhone: '',
				invoiceNumber: 'TI/26-27/000153',
				deliveredOn: '2026-11-23',
				windowOpen: true,
				lines: [],
			}).lines,
		).toEqual([]);
		expect(
			CreditNoteRefundWrite.parse({ how: 'by_hand', method: 'cash', ledgerId: 'led_till', reference: 'CASH 1' }),
		).toMatchObject({ method: 'cash' });
		expect(CounterSummaryQuery.parse({ date: '2026-11-23', locationId: 'loc_gar' }).date).toBe('2026-11-23');
	});

	it('knows cash and card payments, and where a payment landed', () => {
		expect(PaymentMethod.options).toContain('cash');
		expect(PaymentMethod.options).toContain('card');
		const shape = OrderPayment.shape.ledgerId;
		expect(shape.parse(undefined)).toBeUndefined();
		expect(shape.parse('led_till')).toBe('led_till');
	});

	it('says where a person sells, what a scan found, and prices a counter cart with its tax', () => {
		expect(
			CounterHere.parse({
				current: null,
				stores: [
					{ locationId: 'loc_gar', name: 'Gariahat store', place: 'Kolkata, West Bengal', sheetOpen: true },
				],
			}).stores,
		).toHaveLength(1);
		expect(CounterScanQuery.parse({ code: ' TNT-WHT ' }).code).toBe('TNT-WHT');
		expect(CounterScanQuery.safeParse({ code: '' }).success).toBe(false);
		expect(
			CounterScan.parse({ productId: 'p1', variationId: null, sku: 'TNT-WHT', title: 'Tant', soldBy: 'piece' })
				.sku,
		).toBe('TNT-WHT');
		expect(CounterQuoteWrite.parse({ locationId: 'loc_gar', lines: [] }).lines).toEqual([]);
		expect(
			CounterQuote.parse({
				lines: [],
				taxableINR: 0,
				cgstINR: 0,
				sgstINR: 0,
				totalINR: 0,
				problems: [{ sku: 'X', problem: 'hsn_missing' }],
			}).problems,
		).toHaveLength(1);
	});
});
