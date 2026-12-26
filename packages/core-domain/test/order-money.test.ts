import { describe, expect, it } from 'vitest';

import { creditLinesFor, moneyTakenBefore, piecesGoneBefore } from '../src/invoicing/credit-note-rules';
import { orderBalance } from '../src/orders/balance';
import {
	type MoneyNote,
	type MoneyVoucher,
	type OrderMoneyInput,
	noteMoney,
	noteRefundableINR,
	orderMoney,
	orderSummary,
} from '../src/orders/order-money';
import {
	payByBankRefusal,
	refundLookup,
	refundVoucherActions,
	statusAfterAsking,
	statusAfterLookup,
} from '../src/orders/refund-steps';

/**
 * The truth table of the one order money rule (audit verdict, 23 Dec 2026): for each case, what the order is worth, what
 * was received, what has gone back, what is on its way, what is held, what is owed back, what is still to refund and
 * what is due.
 */
const line = (lineTotalINR: number, quantity = 1, leftOut = 0, couponINR = 0) => ({
	lineTotalINR,
	quantity,
	couponINR,
	...(leftOut ? { leftOut: [{ quantity: leftOut }] } : {}),
});
const paid = (id: string, amountINR: number, extra: object = {}) => ({
	id,
	amountINR,
	state: 'received' as const,
	...extra,
});
const voucher = (
	paymentId: string,
	amountINR: number,
	status: MoneyVoucher['status'],
	reason: MoneyVoucher['reason'] = 'order_cancelled',
): MoneyVoucher => ({ paymentId, amountINR, status, reason });
const note = (totalINR: number, refund: MoneyNote['refund'], extra: Partial<MoneyNote> = {}): MoneyNote => ({
	status: 'issued',
	undone: false,
	piecesCancelled: false,
	totalINR,
	refund,
	...extra,
});
const base = (input: Partial<OrderMoneyInput>): OrderMoneyInput => ({
	cancelled: false,
	lines: [],
	couponINR: 0,
	shippingINR: 0,
	payments: [],
	...input,
});
/** The eight figures of the table, in one row. */
const row = (input: Partial<OrderMoneyInput>) => {
	const m = orderMoney(base(input));
	return {
		worth: m.worthINR,
		received: m.receivedINR,
		goneBack: m.goneBackINR,
		onItsWay: m.onItsWayINR,
		held: m.heldINR,
		owedBack: m.owedBackINR,
		toRefund: m.toRefundINR,
		due: m.dueINR,
	};
};

describe('order money: the truth table', () => {
	it('a paid order nobody touched owes nothing either way', () => {
		expect(row({ lines: [line(3_700, 2)], shippingINR: 100, payments: [paid('p1', 3_800)] })).toEqual({
			worth: 3_800,
			received: 3_800,
			goneBack: 0,
			onItsWay: 0,
			held: 0,
			owedBack: 0,
			toRefund: 0,
			due: 0,
		});
	});

	it('an unpaid and a part-paid order owe the rest; coupons and a free-delivery coupon come off', () => {
		expect(row({ lines: [line(5_000)], payments: [] }).due).toBe(5_000);
		expect(row({ lines: [line(5_000)], payments: [paid('p1', 2_000)] }).due).toBe(3_000);
		expect(
			row({ lines: [line(5_000)], couponINR: 500, shippingINR: 120, deliveryCouponINR: 120, payments: [] }),
		).toMatchObject({ worth: 4_500, due: 4_500 });
		// A pending or failed payment is not money received.
		expect(
			row({
				lines: [line(5_000)],
				payments: [{ id: 'p1', amountINR: 5_000, state: 'pending' }],
			}),
		).toMatchObject({ received: 0, due: 5_000 });
	});

	describe('full cancel before the invoice', () => {
		const order = { cancelled: true, lines: [line(3_700, 2)], shippingINR: 100, payments: [paid('p1', 3_800)] };

		it('before any voucher: everything is owed back, nothing has a document yet', () => {
			expect(row(order)).toEqual({
				worth: 0,
				received: 3_800,
				goneBack: 0,
				onItsWay: 0,
				held: 0,
				owedBack: 3_800,
				toRefund: 3_800,
				due: 0,
			});
		});

		it('with its voucher saved to send, waiting or refused: on its way, nothing more to refund', () => {
			for (const status of ['to_send', 'waiting_for_gateway', 'failed'] as const)
				expect(row({ ...order, refundVouchers: [voucher('p1', 3_800, status)] })).toMatchObject({
					goneBack: 0,
					onItsWay: 3_800,
					owedBack: 3_800,
					toRefund: 0,
				});
		});

		it('once refunded: gone back, nothing owed', () => {
			expect(row({ ...order, refundVouchers: [voucher('p1', 3_800, 'refunded')] })).toMatchObject({
				goneBack: 3_800,
				onItsWay: 0,
				owedBack: 0,
				toRefund: 0,
				due: 0,
			});
		});

		it('the stored summary of a cancelled order shows nothing due and nothing paid ahead', () => {
			const summary = orderSummary(orderMoney(base(order)), true);
			expect(summary).toMatchObject({ paidINR: 3_800, dueINR: 0, paidAheadINR: 0, refundedINR: 0 });
		});
	});

	describe('cancel pieces, once and twice (RR-05)', () => {
		// Three pieces at ₹1,850, paid in full. Each press cancels one piece that was not invoiced.
		const payments = [paid('p1', 5_550)];

		it('first press: one piece off the lines, its money to refund', () => {
			expect(row({ lines: [line(3_700, 2)], payments })).toMatchObject({
				worth: 3_700,
				owedBack: 1_850,
				toRefund: 1_850,
			});
		});

		it('second press while the first refund was refused: only the second piece is refunded now', () => {
			expect(
				row({
					lines: [line(1_850, 1)],
					payments,
					refundVouchers: [voucher('p1', 1_850, 'failed', 'line_cancelled')],
				}),
			).toMatchObject({ worth: 1_850, owedBack: 3_700, onItsWay: 1_850, toRefund: 1_850 });
		});

		it('second press after the first piece was on an invoice: its draft note holds its money, never a voucher', () => {
			const draft = note(1_850, null, { status: 'draft', piecesCancelled: true });
			expect(row({ lines: [line(1_850, 1)], payments, creditNotes: [draft] })).toMatchObject({
				worth: 1_850,
				owedBack: 3_700,
				onItsWay: 1_850,
				toRefund: 1_850,
			});
			// The note issued and refunded: gone back; it never lowers the order's worth a second time.
			const refunded = note(1_850, 'paid', { piecesCancelled: true });
			expect(row({ lines: [line(1_850, 1)], payments, creditNotes: [refunded] })).toMatchObject({
				worth: 1_850,
				goneBack: 1_850,
				owedBack: 1_850,
				toRefund: 1_850,
			});
		});
	});

	it('a goods return, then another line cancelled: the whole cancelled line comes back (A-38)', () => {
		// Line A ₹1,850 delivered, returned and refunded by credit note; line B ₹2,700 cancelled (off the lines).
		expect(
			row({ lines: [line(1_850)], payments: [paid('p1', 4_550)], creditNotes: [note(1_850, 'paid')] }),
		).toEqual({
			worth: 0,
			received: 4_550,
			goneBack: 1_850,
			onItsWay: 0,
			held: 0,
			owedBack: 2_700,
			toRefund: 2_700,
			due: 0,
		});
	});

	it('a price cut, then a return: each note lowers the worth; the return waits on its own note', () => {
		expect(
			row({
				lines: [line(4_000, 2)],
				payments: [paid('p1', 4_000)],
				creditNotes: [note(400, 'paid'), note(1_800, 'due')],
			}),
		).toEqual({
			worth: 1_800,
			received: 4_000,
			goneBack: 400,
			onItsWay: 1_800,
			held: 0,
			owedBack: 1_800,
			toRefund: 0,
			due: 0,
		});
	});

	it('a note undone by a debit note, cancelled, or still a draft changes nothing', () => {
		for (const dead of [
			note(1_000, 'due', { undone: true }),
			note(1_000, null, { status: 'cancelled' }),
			note(1_000, null, { status: 'draft' }),
		])
			expect(row({ lines: [line(4_000)], payments: [paid('p1', 4_000)], creditNotes: [dead] })).toMatchObject({
				worth: 4_000,
				owedBack: 0,
				due: 0,
			});
	});

	describe('a credit note on an order that still owes money (A-58)', () => {
		it('unpaid, on account: the note lowers what is due and nothing can be refunded', () => {
			const m = orderMoney(base({ lines: [line(5_000)], payments: [], creditNotes: [note(2_000, 'kept')] }));
			expect(m).toMatchObject({ worthINR: 3_000, goneBackINR: 0, owedBackINR: 0, dueINR: 3_000 });
			expect(noteRefundableINR(m, 2_000)).toBe(0);
		});

		it('part paid: only what was received above the new worth can be refunded', () => {
			const m = orderMoney(
				base({ lines: [line(5_000)], payments: [paid('p1', 4_000)], creditNotes: [note(2_000, 'due')] }),
			);
			expect(m).toMatchObject({
				worthINR: 3_000,
				owedBackINR: 1_000,
				onItsWayINR: 1_000,
				notesRefundableINR: 1_000,
				toRefundINR: 0,
				dueINR: 0,
			});
			expect(noteRefundableINR(m, 2_000)).toBe(1_000);
		});

		it('paid in full: the whole note can be refunded, less a refund voucher already on its way', () => {
			const order = { lines: [line(5_000)], payments: [paid('p1', 5_000)], creditNotes: [note(2_000, 'due')] };
			expect(noteRefundableINR(orderMoney(base(order)), 2_000)).toBe(2_000);
			const withVoucher = { ...order, payments: [paid('p1', 5_500)] };
			const m = orderMoney(base({ ...withVoucher, refundVouchers: [voucher('p1', 500, 'to_send')] }));
			expect(m).toMatchObject({ owedBackINR: 2_500, onItsWayINR: 2_500 });
			expect(noteRefundableINR(m, 2_000)).toBe(2_000);
		});
	});

	it('wallet, gateway and gift card together: each payment keeps its own figures', () => {
		const m = orderMoney(
			base({
				cancelled: true,
				lines: [line(3_500)],
				payments: [paid('wallet', 1_000), paid('gateway', 2_000), paid('card', 500)],
				refundVouchers: [
					voucher('wallet', 1_000, 'refunded'),
					voucher('gateway', 2_000, 'waiting_for_gateway'),
					voucher('card', 500, 'refunded'),
				],
			}),
		);
		expect(m).toMatchObject({ receivedINR: 3_500, goneBackINR: 1_500, onItsWayINR: 2_000, owedBackINR: 2_000 });
		expect(m.payments).toEqual([
			{ id: 'wallet', receivedINR: 1_000, goneBackINR: 1_000, claimedINR: 1_000, leftINR: 0 },
			{ id: 'gateway', receivedINR: 2_000, goneBackINR: 0, claimedINR: 2_000, leftINR: 0 },
			{ id: 'card', receivedINR: 500, goneBackINR: 500, claimedINR: 500, leftINR: 0 },
		]);
	});

	it('a payment is never left with less than the database has claimed of it', () => {
		const m = orderMoney(
			base({
				lines: [line(2_000)],
				payments: [paid('p1', 2_000, { refundClaimedINR: 800 })],
				refundVouchers: [],
			}),
		);
		expect(m.payments[0]).toMatchObject({ claimedINR: 800, leftINR: 1_200 });
	});

	describe('a gift card bought on the order (OS-01, A-74)', () => {
		it('is part of what the order is worth, never held money', () => {
			expect(row({ lines: [line(3_000)], giftCardsINR: 1_000, payments: [paid('p1', 4_000)] })).toMatchObject({
				worth: 4_000,
				held: 0,
				owedBack: 0,
			});
		});

		it('with a piece left out: only the piece is held', () => {
			expect(
				row({ lines: [line(3_000, 2, 1)], giftCardsINR: 1_000, payments: [paid('p1', 4_000)] }),
			).toMatchObject({ worth: 2_500, held: 1_500, owedBack: 1_500, toRefund: 0 });
		});

		it('on a cancelled order a card already spent is kept; the rest is owed back', () => {
			expect(
				row({ cancelled: true, lines: [line(3_000)], giftCardsINR: 1_000, payments: [paid('p1', 4_000)] }),
			).toMatchObject({ worth: 1_000, owedBack: 3_000, toRefund: 3_000 });
		});
	});

	it('a lost dispute takes the payment; the buyer owes the order again', () => {
		expect(
			row({
				lines: [line(2_000)],
				payments: [paid('p1', 2_000)],
				disputesLost: [{ paymentId: 'p1', advanceINR: 2_000 }],
			}),
		).toMatchObject({ received: 2_000, goneBack: 2_000, owedBack: 0, due: 2_000 });
		// The payment's own counter says the same thing: it is never counted twice.
		expect(
			row({
				lines: [line(2_000)],
				payments: [{ id: 'p1', amountINR: 2_000, state: 'refunded' }],
				disputesLost: [{ paymentId: 'p1', advanceINR: 2_000 }],
			}),
		).toMatchObject({ goneBack: 2_000, due: 2_000 });
	});

	describe('held money (OS-07, OS-08, NA-31)', () => {
		// Three pieces at ₹1,000 with a ₹60 coupon on the line and ₹90 delivery, paid ₹3,030; one piece left out.
		const order = { lines: [line(3_000, 3, 1, 60)], couponINR: 60, shippingINR: 90, payments: [paid('p1', 3_030)] };

		it('is the left-out piece at what was paid for it: delivery is not held', () => {
			expect(row(order)).toEqual({
				worth: 2_050,
				received: 3_030,
				goneBack: 0,
				onItsWay: 0,
				held: 980,
				owedBack: 980,
				toRefund: 0,
				due: 0,
			});
		});

		it('an earlier part refund is not held again (NA-31)', () => {
			// Paid ₹5,550 for three at ₹1,850; one cancelled and refunded, one left out, one invoiced.
			expect(
				row({
					lines: [line(3_700, 2, 1)],
					payments: [paid('p1', 5_550)],
					refundVouchers: [voucher('p1', 1_850, 'refunded', 'line_cancelled')],
				}),
			).toMatchObject({ worth: 1_850, goneBack: 1_850, held: 1_850, owedBack: 1_850 });
		});

		it('used on a new order: what is left stays held', () => {
			expect(row({ ...order, heldUsedINR: 400 })).toMatchObject({ held: 580, owedBack: 580, due: 0 });
		});

		it('being given back, then given back: no longer held, then no longer owed', () => {
			const sending = voucher('p1', 580, 'to_send', 'pieces_left_out');
			expect(row({ ...order, heldUsedINR: 400, refundVouchers: [sending] })).toMatchObject({
				held: 0,
				onItsWay: 580,
				owedBack: 580,
				toRefund: 0,
			});
			const done = voucher('p1', 580, 'refunded', 'pieces_left_out');
			expect(row({ ...order, heldUsedINR: 400, refundVouchers: [done] })).toMatchObject({
				held: 0,
				onItsWay: 0,
				owedBack: 0,
				goneBack: 580,
				due: 0,
			});
		});

		it('a cancelled order holds nothing', () => {
			expect(row({ ...order, cancelled: true })).toMatchObject({ held: 0, owedBack: 3_030, toRefund: 3_030 });
		});
	});

	it('the plain balance of an order with only lines and payments is the same rule', () => {
		expect(
			orderBalance({
				lineTotalsINR: [1_850, 1_850],
				couponINR: 200,
				shippingINR: 100,
				giftCardsINR: 500,
				payments: [
					{ amountINR: 3_000, state: 'received' },
					{ amountINR: 2_000, state: 'received', refundedINR: 500 },
					{ amountINR: 900, state: 'failed' },
				],
			}),
		).toEqual({
			goodsINR: 3_700,
			couponINR: 200,
			shippingINR: 100,
			totalINR: 4_100,
			paidINR: 5_000,
			dueINR: 0,
			paidAheadINR: 400,
			refundedINR: 500,
			giftCardsINR: 500,
		});
	});
});

describe('a return after cancelled pieces (NA-30)', () => {
	const invoiceLine = {
		lineId: 'a',
		sku: 'BAN-3',
		title: 'Banarasi Silk Saree',
		hsn: '5007',
		quantity: 3,
		unit: 'PCS',
		unitPriceINR: 1_850,
		ratePercent: 5,
		taxableINR: 5_285.71,
		cgstINR: 132.15,
		sgstINR: 132.14,
		igstINR: 0,
		totalINR: 5_550,
	} as never;

	it('credits the delivered piece in full: 3 at ₹1,850, 2 cancelled, the third returned gives ₹1,850', () => {
		const cancelled = {
			kind: 'price_adjustment' as const,
			lines: [
				{
					lineId: 'a',
					quantity: 3,
					delivery: false,
					piecesCancelled: 2,
					taxableINR: 3_523.81,
					cgstINR: 88.1,
					sgstINR: 88.09,
					igstINR: 0,
					totalINR: 3_700,
				},
			],
		};
		const gone = piecesGoneBefore([cancelled]);
		expect(gone.get('a')).toBe(2);
		const [credit] = creditLinesFor(
			[invoiceLine],
			[{ lineId: 'a', quantity: 1 }],
			gone,
			moneyTakenBefore([cancelled]),
		);
		expect(credit?.totalINR).toBe(1_850);
		expect(credit?.taxableINR).toBe(1_761.9);
	});

	it('a plain price cut takes no pieces: a return still shares what is left over the pieces out', () => {
		const cut = {
			kind: 'price_adjustment' as const,
			lines: [
				{
					lineId: 'a',
					quantity: 3,
					delivery: false,
					taxableINR: 285.71,
					cgstINR: 7.15,
					sgstINR: 7.14,
					igstINR: 0,
					totalINR: 300,
				},
			],
		};
		expect(piecesGoneBefore([cut]).size).toBe(0);
		const [credit] = creditLinesFor(
			[invoiceLine],
			[{ lineId: 'a', quantity: 1 }],
			piecesGoneBefore([cut]),
			moneyTakenBefore([cut]),
		);
		expect(credit?.totalINR).toBe(1_750);
	});
});

describe('what a refund voucher may be asked to do', () => {
	it('offers each action only in the states that allow it', () => {
		const actions = (how: string, status: string) => refundVoucherActions({ how, status } as never);
		expect(actions('gateway', 'to_send')).toEqual(['send']);
		expect(actions('gateway', 'waiting_for_gateway')).toEqual(['ask_gateway']);
		expect(actions('gateway', 'failed')).toEqual(['ask_gateway', 'pay_by_bank']);
		expect(actions('gateway', 'refunded')).toEqual([]);
		expect(actions('upi', 'to_send')).toEqual(['send', 'pay_by_bank']);
		expect(actions('bank_transfer', 'refunded')).toEqual([]);
		for (const how of ['wallet', 'gift_card', 'set_off']) {
			expect(actions(how, 'to_send')).toEqual(['send']);
			expect(actions(how, 'failed')).toEqual([]);
		}
		expect(actions('set_off', 'kept')).toEqual([]);
	});

	it('a bank transfer is never taken on an unanswered gateway refund, or on a set-off voucher (RR-03, RR-04)', () => {
		const refusal = (how: string, status: string, lookup: Parameters<typeof payByBankRefusal>[1] = null) =>
			payByBankRefusal({ how, status } as never, lookup);
		expect(refusal('gateway', 'failed')).toBeNull();
		expect(refusal('gateway', 'waiting_for_gateway')).toBe('refund_voucher_gateway_unanswered');
		expect(refusal('gateway', 'waiting_for_gateway', 'unknown')).toBe('refund_voucher_gateway_unanswered');
		expect(refusal('gateway', 'waiting_for_gateway', 'undecided')).toBe('refund_voucher_gateway_unanswered');
		expect(refusal('gateway', 'waiting_for_gateway', 'made')).toBe('refund_voucher_gateway_refunded');
		expect(refusal('gateway', 'waiting_for_gateway', 'none')).toBeNull();
		expect(refusal('gateway', 'to_send', 'not_made')).toBeNull();
		expect(refusal('gateway', 'to_send')).toBe('refund_voucher_gateway_unanswered');
		expect(refusal('gateway', 'refunded')).toBe('refund_voucher_already_refunded');
		expect(refusal('set_off', 'kept')).toBe('refund_voucher_already_refunded');
		expect(refusal('set_off', 'to_send')).toBe('refund_voucher_set_off');
		expect(refusal('wallet', 'to_send')).toBe('refund_voucher_to_balance');
		expect(refusal('gift_card', 'to_send')).toBe('refund_voucher_to_balance');
		expect(refusal('cash', 'to_send')).toBeNull();
		expect(refusal('cash', 'failed')).toBe('refund_voucher_already_refunded');
	});

	it('reads the gateway’s refund list for our own reference only', () => {
		const record = (refundReference: string | null, state: string) =>
			({ refundReference, amountMinor: 100, state, auditRecord: {} }) as never;
		expect(refundLookup(null, 'rf1')).toBe('unknown');
		expect(refundLookup([], 'rf1')).toBe('none');
		expect(refundLookup([record('other', 'completed'), record(null, 'completed')], 'rf1')).toBe('none');
		expect(refundLookup([record('rf1', 'completed')], 'rf1')).toBe('made');
		expect(refundLookup([record('rf1', 'pending')], 'rf1')).toBe('made');
		expect(refundLookup([record('rf1', 'review')], 'rf1')).toBe('undecided');
		expect(refundLookup([record('rf1', 'failed')], 'rf1')).toBe('not_made');
		expect(refundLookup([record('rf1', 'declined')], 'rf1')).toBe('not_made');
	});

	it('no answer is never a refusal, and "duplicate" is read from the gateway’s own list', () => {
		expect(statusAfterAsking('accepted', null)).toBe('refunded');
		expect(statusAfterAsking('refused', null)).toBe('failed');
		expect(statusAfterAsking(null, null)).toBe('waiting_for_gateway');
		expect(statusAfterAsking('duplicate', 'made')).toBe('refunded');
		expect(statusAfterAsking('duplicate', 'not_made')).toBe('failed');
		expect(statusAfterAsking('duplicate', 'none')).toBe('waiting_for_gateway');
		expect(statusAfterAsking('duplicate', null)).toBe('waiting_for_gateway');
		expect(statusAfterLookup('made')).toBe('refunded');
		expect(statusAfterLookup('not_made')).toBe('failed');
		expect(statusAfterLookup('none')).toBeNull();
		expect(statusAfterLookup('undecided')).toBe('waiting_for_gateway');
		expect(statusAfterLookup('unknown')).toBe('waiting_for_gateway');
	});
});

describe('a credit note as the rule reads it', () => {
	const stored = (over: object) =>
		noteMoney({ status: 'issued', kind: 'goods', reason: 'return', totalINR: 1_000, lines: [], ...over } as never);

	it('with no refund yet has none, and gave nothing back', () => {
		expect(stored({})).toMatchObject({ refund: null, gaveBackINR: 0, onAccountINR: 0 });
		expect(stored({ roundOffINR: 0.4 }).exactINR).toBe(999.6);
	});

	it('"kept on the account" is settled for a business, and still due to a person, who has no account (F-17)', () => {
		const note = { refund: { status: 'kept' } };
		expect(noteMoney({ status: 'issued', lines: [], totalINR: 1_000, ...note } as never).refund).toBe('kept');
		const person = noteMoney({ status: 'issued', lines: [], totalINR: 1_000, ...note } as never, false);
		expect(person).toMatchObject({ refund: 'due', gaveBackINR: 0, onAccountINR: 0 });
		// Kept by a way that is named went somewhere: it stays settled for a person too.
		const named = noteMoney(
			{ status: 'issued', lines: [], totalINR: 1_000, refund: { status: 'kept', method: 'wallet' } } as never,
			false,
		);
		expect(named.refund).toBe('kept');
	});

	it('says apart what went back and what was kept on the account', () => {
		const gaveBack = [
			{ way: 'account', amountINR: 300 },
			{ way: 'cash', amountINR: 200 },
		];
		expect(stored({ refund: { status: 'due', gaveBack } })).toMatchObject({ gaveBackINR: 200, onAccountINR: 300 });
	});
});

describe('the summary kept on an order', () => {
	it('names left-out pieces, held money and what was used on another order, only when there is some', () => {
		const money = orderMoney(base({ lines: [line(3_000, 3, 1)], payments: [paid('p1', 3_000)], heldUsedINR: 400 }));
		expect(orderSummary(money, false)).toMatchObject({ leftOutINR: 1_000, usedElsewhereINR: 400, heldINR: 600 });
		const plain = orderSummary(orderMoney(base({ lines: [line(3_000)], payments: [paid('p1', 3_000)] })), false);
		for (const key of ['leftOutINR', 'usedElsewhereINR', 'heldINR']) expect(plain).not.toHaveProperty(key);
	});

	it('rounds a whole-rupee order whose note for cancelled pieces kept no exact figure on its total', () => {
		const cancelled = note(500, null, { piecesCancelled: true });
		const money = orderMoney(base({ wholeRupees: true, lines: [line(1_000)], creditNotes: [cancelled] }));
		expect([money.totalINR, money.worthINR]).toEqual([1_000, 1_000]);
	});
});
