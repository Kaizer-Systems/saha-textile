import { describe, expect, it } from 'vitest';

import {
	daysWithoutAnswer,
	refundEvent,
	refundReaskDue,
	refundUnfinished,
	refundVoucherActions,
	waitsForGateway,
} from '../src/orders/refund-steps';

/** Refunds whose gateway owes an answer (audit L-09), and one event per refund decision. */

const now = new Date('2026-12-20T10:00:00.000Z');
const voucher = {
	how: 'gateway' as const,
	status: 'waiting_for_gateway' as const,
	askedAt: '2026-12-20T09:30:00.000Z',
	createdAt: '2026-12-18T09:00:00.000Z',
	updatedAt: '2026-12-20T09:50:00.000Z',
};

describe('a refund’s event', () => {
	it('is its own for every way money goes back, so one decision makes one voucher', () => {
		const events = [
			refundEvent.cancel('ord_1'),
			refundEvent.cancelSetOff('ord_1'),
			refundEvent.pieces('ord_1', 4),
			refundEvent.pieces('ord_1', 5),
			refundEvent.held('ord_1', '2026-12-18T09:00:00.000Z'),
			refundEvent.giftCard('gc_1'),
			refundEvent.automatic('RF-1'),
		];
		expect(new Set(events).size).toBe(events.length);
		expect(refundEvent.pieces('ord_1', 4)).toBe('pieces:ord_1~4');
	});
});

describe('a refund waiting for its gateway', () => {
	it('was asked and not answered, or saved to send and never sent; money paid by hand waits for nobody', () => {
		expect(waitsForGateway(voucher)).toBe(true);
		expect(waitsForGateway({ how: 'gateway', status: 'to_send' })).toBe(true);
		expect(waitsForGateway({ how: 'gateway', status: 'refunded' })).toBe(false);
		expect(waitsForGateway({ how: 'upi', status: 'to_send' })).toBe(false);
	});

	it('is asked again once the set minutes have passed since it was last asked', () => {
		expect(refundReaskDue(voucher, now, 30)).toBe(true);
		expect(refundReaskDue(voucher, now, 31)).toBe(false);
		// Asked before the time was kept: counted from when the voucher was made.
		expect(refundReaskDue({ ...voucher, askedAt: null }, now, 60)).toBe(true);
		// Never sent: counted from its last save.
		const unsent = { ...voucher, status: 'to_send' as const };
		expect([refundReaskDue(unsent, now, 10), refundReaskDue(unsent, now, 11)]).toEqual([true, false]);
		expect(refundReaskDue({ ...voucher, status: 'refunded' }, now, 0)).toBe(false);
	});

	it('is gone on with too when it was saved to send and never sent, whichever way its money goes', () => {
		const stopped = { ...voucher, how: 'wallet' as const, status: 'to_send' as const };
		expect(refundUnfinished(stopped)).toBe(true);
		expect([refundReaskDue(stopped, now, 10), refundReaskDue(stopped, now, 11)]).toEqual([true, false]);
		expect(refundUnfinished({ ...stopped, status: 'refunded' })).toBe(false);
		expect(refundUnfinished(voucher)).toBe(true);
	});

	it('counts whole days without an answer, never less than none', () => {
		expect(daysWithoutAnswer(voucher, now)).toBe(2);
		expect(daysWithoutAnswer({ createdAt: '2026-12-21T09:00:00.000Z' }, now)).toBe(0);
	});

	it('offers no action on a hand-paid refund once it is on its way', () => {
		expect(refundVoucherActions({ how: 'upi', status: 'to_send' })).toEqual(['send', 'pay_by_bank']);
		expect(refundVoucherActions({ how: 'upi', status: 'waiting_for_gateway' })).toEqual([]);
	});
});
