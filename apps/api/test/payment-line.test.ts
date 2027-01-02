import type { InvoicePaid, OrderPayment, PaperPayment } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
	invoicePaymentLine,
	notePaymentLine,
	paidAheadOf,
	paidNow,
	paperPayment,
	supplementaryPaymentLine,
} from '../src/documents/payment-line';

/**
 * The Payment line of a tax invoice and of a supplementary invoice (Order to Invoice brief, pictures 22 and 24; the words
 * of every other case decided 2 Jan 2027).
 */

const UPI_REF = '425519904417';
let nth = 0;
const payment = (over: Partial<OrderPayment> = {}): OrderPayment =>
	({
		id: `pay_${(nth += 1)}`,
		orderId: 'ord_1',
		method: 'upi',
		state: 'received',
		amountINR: 5_000,
		currency: 'INR',
		amount: over.amountINR ?? 5_000,
		reference: UPI_REF,
		gateway: null,
		recordedAt: '2026-12-22T09:00:00.000Z',
		...over,
	}) as OrderPayment;
const upi = (amountINR: number) => paperPayment(payment({ amountINR }));
const cash = (amountINR: number) => paperPayment(payment({ method: 'cash', amountINR, reference: null }));
const paypal = (over: Partial<OrderPayment> = {}) =>
	payment({
		method: 'gateway',
		amountINR: 1_784,
		currency: 'USD',
		amount: 21.4,
		reference: '8AB12345CD678901E',
		gateway: { id: 'paypal', attemptId: 'a1', reference: '8AB12345CD678901E', requestId: null },
		...over,
	});
const credit = { days: 30, dueOn: '2027-01-21' };
const line = (
	payments: PaperPayment[],
	totalINR: number,
	over: Partial<InvoicePaid> = {},
	invoice: { credit?: typeof credit; dueNowINR?: number } = {},
) =>
	invoicePaymentLine(
		{ paid: { payments, dueINR: 0, ...over }, totalINR, credit: invoice.credit },
		invoice.dueNowINR ?? 0,
	);

describe('a tax invoice’s Payment line', () => {
	it('names one payment with its reference, by the printed name of its method', () => {
		expect(line([upi(8_000)], 8_000)).toBe('Paid · UPI · ref 425519904417');
		const transfer = payment({ method: 'bankTransfer', reference: 'UTR99', amountINR: 8_000 });
		expect(line([paperPayment(transfer)], 8_000)).toBe('Paid · Bank transfer · ref UTR99');
		const named = payment({ method: 'card', reference: '004512', methodName: { en: 'Card machine', bn: 'কার্ড' } });
		expect(line([paperPayment(named)], 5_000)).toBe('Paid · Card machine · ref 004512');
		const online = payment({
			method: 'gateway',
			reference: '310422119012',
			gateway: { id: 'ccavenue', attemptId: 'a1', reference: '310422119012', requestId: null },
		});
		expect(line([paperPayment(online)], 5_000)).toBe('Paid · Online · ref 310422119012');
		expect(line([cash(1_784)], 1_784)).toBe('Paid · Cash');
		// A counter bill is made before its payments are saved: they have no id yet.
		const counter = { method: 'cash' as const, amountINR: 900, currency: 'INR', amount: 900, reference: null };
		expect(paperPayment(counter)).toEqual({ method: 'cash', amountINR: 900 });
	});

	it('lists several payments with their amounts, and without them where they do not come to the paper’s total', () => {
		expect(line([upi(5_000), cash(3_000)], 8_000)).toBe('Paid · UPI ₹5,000.00 (ref 425519904417), Cash ₹3,000.00');
		// An order with two invoices, or with money held for a piece left out: the payments are the order's.
		expect(line([upi(5_000), cash(3_000)], 5_500)).toBe('Paid · UPI (ref 425519904417), Cash');
		const paise = [upi(0.1), upi(0.2)];
		expect(line(paise, 0.3)).toBe('Paid · UPI ₹0.10 (ref 425519904417), UPI ₹0.20 (ref 425519904417)');
	});

	it('names the wallet, a gift card and held money without a reference', () => {
		const own = (method: OrderPayment['method'], amountINR: number, reference: string) =>
			paperPayment(payment({ method, amountINR, reference }));
		expect(line([own('giftCard', 500, '4411'), upi(1_284)], 1_784)).toBe(
			'Paid · Gift card balance ₹500.00, UPI ₹1,284.00 (ref 425519904417)',
		);
		expect(line([own('wallet', 900, 'w')], 900)).toBe('Paid · Wallet');
		expect(line([own('heldMoney', 900, 'ST-2612-257560')], 900)).toBe('Paid · Money held on an earlier order');
		expect(own('giftCard', 500, '4411')).not.toHaveProperty('reference');
	});

	it('says money that moved in another currency as it moved', () => {
		const dollars = paperPayment(paypal());
		expect(line([dollars], 1_784)).toBe('Paid · PayPal · US$21.40 · ref 8AB12345CD678901E');
		expect(line([dollars], 900)).toBe('Paid · PayPal · ref 8AB12345CD678901E');
		expect(line([dollars, cash(216)], 2_000)).toBe('Paid · PayPal US$21.40 (ref 8AB12345CD678901E), Cash ₹216.00');
		const dirhams = payment({ method: 'bankTransfer', currency: 'AED', amount: 75, reference: null });
		expect(line([paperPayment(dirhams)], 5_000)).toBe('Paid · Bank transfer · AED 75.00');
	});

	it('says what is still to come on credit, and nothing once nothing is due', () => {
		const owing = (payments: PaperPayment[], dueNowINR: number) =>
			line(payments, 11_548, { dueINR: 6_548 }, { credit, dueNowINR });
		expect(line([], 11_548, { dueINR: 11_548 }, { credit, dueNowINR: 11_548 })).toBe(
			'Not paid yet · on 30 days’ credit · payment due by 21 Jan 2027',
		);
		expect(owing([upi(5_000)], 6_548)).toBe(
			'Part paid · UPI ₹5,000.00 (ref 425519904417) · the rest not paid yet · on 30 days’ credit · payment due by 21 Jan 2027',
		);
		expect(owing([upi(5_000)], 0)).toBeNull();
		// An invoice made before its payments were kept says what it always said.
		const older = { credit: { days: 1, dueOn: '2026-12-23' }, paid: undefined, totalINR: 900 };
		expect(invoicePaymentLine(older, 900)).toBe('Not paid yet · on 1 day’s credit · payment due by 23 Dec 2026');
		expect(invoicePaymentLine(older, 0)).toBeNull();
		// Paid in full before it was made: nothing was on credit.
		expect(line([upi(900)], 900, {}, { credit, dueNowINR: 0 })).toBe('Paid · UPI · ref 425519904417');
	});

	it('names cash on delivery with the amount to collect', () => {
		const open = { dueINR: 1_784, cashOnDelivery: true as const };
		expect(line([], 1_784, open)).toBe('Cash on delivery · ₹1,784.00');
		expect(line([], 900, open)).toBe('Cash on delivery');
		const wallet = paperPayment(payment({ method: 'wallet', amountINR: 500, reference: null }));
		expect(line([wallet], 1_784, { ...open, dueINR: 1_284 })).toBe(
			'Part paid · Wallet ₹500.00 · Cash on delivery · ₹1,284.00',
		);
		const collected = paperPayment(payment({ method: 'cashOnDelivery', reference: 'R-18' }));
		expect(line([collected], 5_000, { cashOnDelivery: true })).toBe('Paid · Cash on delivery · ref R-18');
	});

	it('says that there is nothing to pay, and prints no line where there is nothing to say', () => {
		expect(line([], 0)).toBe('Nothing to pay: the discounts cover the whole order');
		expect(line([], 900)).toBeNull();
		expect(line([upi(500)], 900, { dueINR: 400 })).toBeNull();
		expect(invoicePaymentLine({ paid: undefined, credit: undefined, totalINR: 900 }, 0)).toBeNull();
	});
});

describe('how an order has been paid when its invoice is made', () => {
	const order = { history: [], placedWith: 'paymentLink' as const };
	const now = (payments: OrderPayment[], back: Record<string, number> = {}, dueINR = 0) => ({
		money: {
			dueINR,
			payments: payments.map(({ id, amountINR }) => ({
				id,
				receivedINR: amountINR,
				goneBackINR: back[id] ?? 0,
				claimedINR: 0,
				leftINR: 0,
			})),
		},
		payments,
	});

	it('keeps the payments whose money is still here, oldest first', () => {
		const late = payment({ id: 'late', reference: 'B', recordedAt: '2026-12-23T09:00:00.000Z' });
		const early = payment({ id: 'early', reference: 'A' });
		const gone = payment({ id: 'gone', state: 'refunded' });
		const bounced = payment({ id: 'bounced', state: 'void' });
		const waiting = payment({ id: 'waiting', state: 'pending' });
		const paid = paidNow(order, now([late, gone, early, bounced, waiting], { gone: 5_000 }));
		expect(paid).toEqual({
			payments: [
				{ paymentId: 'early', method: 'upi', amountINR: 5_000, reference: 'A' },
				{ paymentId: 'late', method: 'upi', amountINR: 5_000, reference: 'B' },
			],
			dueINR: 0,
		});
		const same = [payment({ id: 'one', reference: 'A' }), payment({ id: 'two', reference: 'B' })];
		expect(paidNow(order, now(same)).payments.map((p) => p.reference)).toEqual(['A', 'B']);
	});

	it('counts one given back in part with what is left of it, in rupees', () => {
		const paid = paidNow(order, now([paypal({ id: 'pp' })], { pp: 784 }));
		expect(paid.payments).toEqual([
			{ paymentId: 'pp', method: 'gateway', gateway: 'paypal', amountINR: 1_000, reference: '8AB12345CD678901E' },
		]);
	});

	it('takes a transfer recorded earlier at the moment it was marked received, and knows cash on delivery', () => {
		const transfer = payment({ id: 'neft', method: 'bankTransfer', reference: 'UTR99' });
		const mine = payment({ id: 'upi', recordedAt: '2026-12-23T09:00:00.000Z' });
		const history = [
			{ kind: 'payment', at: '2026-12-22T09:00:00.000Z', detail: { paymentId: 'neft', received: false } },
			{ kind: 'payment', at: '2026-12-24T09:00:00.000Z', detail: { paymentId: 'neft', received: true } },
		] as never;
		const paid = paidNow({ history, placedWith: 'cashOnDelivery' }, now([transfer, mine], {}, 300));
		expect(paid.payments.map((p) => p.method)).toEqual(['upi', 'bankTransfer']);
		expect(paid).toMatchObject({ dueINR: 300, cashOnDelivery: true });
	});
});

describe('a supplementary invoice’s Payment line', () => {
	const MADE = '2026-12-23T10:00:00.000Z';
	const after = (minutes: number) => new Date(Date.parse(MADE) + minutes * 60_000).toISOString();
	const unpaid = { amountINR: 0, payments: [], owedBeforeINR: 0 };
	const note = (paidAhead: ReturnType<typeof paidAheadOf> = unpaid) => ({
		paidAhead,
		totalINR: 80,
		createdAt: MADE,
	});
	const before = payment({ id: 'order', amountINR: 5_000, reference: 'FIRST' });
	const extra = payment({ id: 'extra', amountINR: 80, recordedAt: after(5) });
	/** The payment as it stands once the bank returned it, or it was found entered wrongly, this long after the note. */
	const takenBack = (one: OrderPayment, minutes: number, why: 'bounced' | 'entered_wrongly' = 'bounced') =>
		({
			...one,
			state: 'void',
			voided: { why, on: '2026-12-26', reason: 'Returned unpaid', at: after(minutes), by: null, voucherId: null },
		}) satisfies OrderPayment;

	it('names the payment that came after it', () => {
		expect(supplementaryPaymentLine(note(), null, [before])).toBeNull();
		expect(supplementaryPaymentLine(note(), null, [before, extra])).toBe('Paid · UPI · ref 425519904417');
	});

	it('takes the payments in the order they came until they cover it, and none that was taken back before that', () => {
		const half = payment({ id: 'half', amountINR: 30, reference: 'HALF', recordedAt: after(1) });
		const rest = payment({ id: 'rest', method: 'cash', amountINR: 50, reference: null, recordedAt: after(9) });
		// A cheque for ₹45, back from the bank before the rest came.
		const cheque = takenBack(payment({ id: 'cheque', amountINR: 45, reference: 'CHQ', recordedAt: after(2) }), 5);
		expect(supplementaryPaymentLine(note(), null, [half, cheque])).toBeNull();
		expect(supplementaryPaymentLine(note(), null, [rest, half, cheque])).toBe(
			'Paid · UPI ₹30.00 (ref HALF), Cash ₹50.00',
		);
		// The gift card money of an order nobody paid goes back to its card without a mark: it never counted.
		const given = payment({ id: 'card', method: 'giftCard', state: 'void', amountINR: 80, recordedAt: after(1) });
		expect(supplementaryPaymentLine(note(), null, [given])).toBeNull();
	});

	it('reads the same for good once it stands, whatever happens to the order afterwards', () => {
		const said = 'Paid · UPI · ref 425519904417';
		const third = payment({ id: 'third', amountINR: 120, reference: 'THIRD', recordedAt: after(90) });
		const afterwards: Record<string, OrderPayment[]> = {
			'a later payment': [before, extra, third],
			'the payment given back': [before, { ...extra, state: 'refunded', refundedINR: 80 }],
			'a part of it given back': [before, { ...extra, state: 'partRefunded', refundedINR: 30 }],
			'the payment bounced': [before, takenBack(extra, 2_880)],
			'found entered wrongly': [before, takenBack(extra, 2_880, 'entered_wrongly')],
			'bounced, and paid again': [before, takenBack(extra, 2_880), third],
			'an older payment bounced': [takenBack(before, 2_880), extra],
		};
		for (const [what, payments] of Object.entries(afterwards))
			expect(supplementaryPaymentLine(note(), null, payments), what).toBe(said);
		// One already paid when it was made keeps that line too.
		const ahead = note(paidAheadOf({ payments: [paperPayment(extra)], dueINR: 0 }, 80));
		const early = { ...extra, recordedAt: '2026-12-22T09:00:00.000Z' };
		expect(supplementaryPaymentLine(ahead, null, [takenBack(early, 2_880), third])).toBe(said);
	});

	it('leaves the first note’s line alone when a second note follows, and lets the money pay the first one first', () => {
		const first = note();
		// The second, ₹60, is made while the first is open: the order owes ₹140 by then.
		const second = {
			...note(paidAheadOf({ payments: [paperPayment(before)], dueINR: 140 }, 60)),
			totalINR: 60,
			createdAt: after(10),
		};
		const one = payment({ id: 'one', amountINR: 80, reference: 'ONE', recordedAt: after(20) });
		const two = payment({ id: 'two', amountINR: 60, reference: 'TWO', recordedAt: after(30) });
		const lines = (payments: OrderPayment[]) =>
			[first, second].map((each) => supplementaryPaymentLine(each, null, payments));
		expect(lines([before])).toEqual([null, null]);
		expect(lines([before, one])).toEqual(['Paid · UPI · ref ONE', null]);
		expect(lines([before, one, two])).toEqual(['Paid · UPI · ref ONE', 'Paid · UPI · ref TWO']);
		expect(lines([before, takenBack(one, 40), two])).toEqual(['Paid · UPI · ref ONE', 'Paid · UPI · ref TWO']);
	});

	it('asks for more when money from before it is taken back before it is covered', () => {
		const cheque = payment({ id: 'cheque', amountINR: 5_000, reference: 'CHQ' });
		const small = payment({
			id: 'small',
			amountINR: 40,
			reference: 'SMALL',
			recordedAt: '2026-12-22T10:00:00.000Z',
		});
		const half = note(paidAheadOf({ payments: [cheque, small].map((one) => paperPayment(one)), dueINR: 40 }, 80));
		const rest = payment({ id: 'rest', amountINR: 40, reference: 'REST', recordedAt: after(60) });
		const all = payment({ id: 'all', amountINR: 5_000, reference: 'ALL', recordedAt: after(90) });
		expect(supplementaryPaymentLine(half, null, [cheque, small, rest])).toBe(
			'Paid · UPI ₹40.00 (ref SMALL), UPI ₹40.00 (ref REST)',
		);
		// The small one came back first: the ₹40 that follows leaves as much open.
		expect(supplementaryPaymentLine(half, null, [cheque, takenBack(small, 30), rest])).toBeNull();
		expect(supplementaryPaymentLine(half, null, [cheque, takenBack(small, 30), rest, all])).toBe(
			'Paid · UPI (ref REST), UPI (ref ALL)',
		);
		// The large one came back: the older bill is open again, and the next money is for that.
		expect(supplementaryPaymentLine(half, null, [takenBack(cheque, 30), small, rest])).toBeNull();
		expect(supplementaryPaymentLine(half, null, [takenBack(cheque, 30), small, rest, all])).toBe(
			'Paid · UPI · ref ALL',
		);
		const partly = note({ amountINR: 50, payments: [paperPayment(cheque), paperPayment(small)], owedBeforeINR: 0 });
		const thirty = { ...rest, amountINR: 70 };
		expect(supplementaryPaymentLine(partly, null, [cheque, takenBack(small, 30), thirty])).toBe(
			'Paid · UPI (ref CHQ), UPI (ref REST)',
		);
	});

	it('counts the money the order held when it was made first', () => {
		const old = paperPayment(before);
		const recent = paperPayment(payment({ amountINR: 50, reference: 'RECENT' }));
		// What the order owes by then, its ₹80 charge included.
		const ahead = (dueINR: number) => paidAheadOf({ payments: [old, recent], dueINR }, 80);
		expect(ahead(80)).toEqual(unpaid);
		expect(ahead(40)).toEqual({ amountINR: 40, payments: [recent], owedBeforeINR: 0 });
		expect(ahead(0)).toEqual({ amountINR: 80, payments: [old, recent], owedBeforeINR: 0 });
		expect(supplementaryPaymentLine(note(ahead(0)), null, [before, extra])).toBe(
			'Paid · UPI (ref FIRST), UPI (ref RECENT)',
		);
		expect(supplementaryPaymentLine(note(ahead(40)), null, [before])).toBeNull();
		expect(supplementaryPaymentLine(note({ ...unpaid, amountINR: 80 }), null, [])).toBeNull();
	});

	it('leaves later money to what the order owed before it', () => {
		const owing = paidAheadOf({ payments: [], dueINR: 200 }, 80);
		expect(owing).toEqual({ amountINR: 0, payments: [], owedBeforeINR: 120 });
		const later = (id: string, amountINR: number, minutes: number) =>
			payment({ id, amountINR, reference: id, recordedAt: after(minutes) });
		const [first, second, third] = [later('A', 100, 1), later('B', 50, 2), later('C', 50, 3)];
		expect(supplementaryPaymentLine(note(owing), null, [first])).toBeNull();
		expect(supplementaryPaymentLine(note(owing), null, [first, second])).toBeNull();
		// ₹120 went to the older bill, the last ₹20 of it out of B: the rest of B and C paid this one.
		expect(supplementaryPaymentLine(note(owing), null, [first, second, third])).toBe(
			'Paid · UPI (ref B), UPI (ref C)',
		);
	});

	it('is read from its order as it prints, and nothing is read for another note', async () => {
		const stores = {
			orders: { findById: vi.fn(async () => ({ history: [] }) as never) },
			payments: { listByOrder: vi.fn(async () => [extra]) },
		};
		const debit = { ...note(), orderId: 'ord_1' } as never;
		expect(await notePaymentLine(debit, stores)).toBe('Paid · UPI · ref 425519904417');
		expect(stores.orders.findById).toHaveBeenCalledWith('ord_1');
		expect(await notePaymentLine({ orderId: 'ord_1', totalINR: 80 } as never, stores)).toBeNull();
		expect(stores.payments.listByOrder).toHaveBeenCalledTimes(1);
	});
});
