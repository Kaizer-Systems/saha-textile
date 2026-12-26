import { OrderSettings, type RefundVoucher } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { RefundReask } from '../src/disputes/refund-reask';
import { RefundVouchersService } from '../src/returns/refund-vouchers.service';

/**
 * One gateway can't be reached at all while the other answers. The round goes by the longest wait, so the refunds of the
 * gateway that is down stand first; the real step behind "Ask the gateway again" keeps for each when it was asked, so
 * they go to the back, and a refund at the other gateway is reached however many of them there are.
 */
const NOW = new Date('2026-12-26T06:00:00.000Z');
const LATER = new Date('2026-12-26T06:05:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const DAY = 24 * 60;
/** How many refunds a round asked about before its copy was told to stop. */
const STOPPED_AFTER = 30;

const voucher = (id: string, minutes: number, over: Partial<RefundVoucher> = {}): RefundVoucher =>
	({
		id,
		number: `RF/26-27/${id}`,
		orderId: 'ord_1',
		orderNumber: 'ST-2612-482190',
		paymentId: 'pay_down',
		reference: `RF${id}`,
		how: 'gateway',
		status: 'waiting_for_gateway',
		amountINR: 2_100,
		amount: 2_100,
		currency: 'INR',
		locationId: 'loc_shop',
		askedAt: ago(minutes),
		createdAt: ago(minutes),
		updatedAt: ago(minutes),
		...over,
	}) as RefundVoucher;

function setup() {
	// Forty at the gateway that is down, one of them never sent; the one at the other gateway waits the shortest.
	const saved = [
		...Array.from({ length: 40 }, (_, i) =>
			voucher(`down${i}`, (i + 2) * DAY, i === 39 ? { status: 'to_send', askedAt: null } : {}),
		),
		voucher('other', DAY, { paymentId: 'pay_other' }),
	];
	const stop = new AbortController();
	const calls: string[] = [];
	let stopping = true;
	const asked = () => [...new Set(calls)];
	const gateway = (id: string, answers: boolean) => {
		const answer = <T>(reference: string, value: T) => {
			calls.push(reference);
			if (stopping && asked().length === STOPPED_AFTER) stop.abort();
			if (!answers) throw new Error('The operation was aborted due to timeout');
			return value;
		};
		return {
			gateway: id,
			refundPayment: async (input: { refundReference: string }) =>
				answer(input.refundReference, { outcome: 'accepted', refusalReason: null }),
			fetchRefunds: async (reference: string) => answer(reference === 'at_other' ? 'RFother' : 'list', []),
		};
	};
	const payment = (id: string, gatewayId: string) => ({
		id,
		orderId: 'ord_1',
		method: 'gateway',
		currency: 'INR',
		gateway: { id: gatewayId, attemptId: 'att_1', reference: id.replace('pay_', 'at_'), requestId: null },
	});
	const payments = [payment('pay_down', 'ccavenue'), payment('pay_other', 'paypal')];
	const vouchers = {
		get: async (id: string) => saved.find((row) => row.id === id) ?? null,
		list: async ({ status, page, pageSize }: { status: string; page: number; pageSize: number }) => {
			const rows = saved.filter((row) => row.status === status);
			return { items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length };
		},
		save: async (next: RefundVoucher, read: string) => {
			const at = saved.findIndex((row) => row.id === next.id);
			if (saved[at]?.updatedAt !== read) throw new Error('refund_voucher_changed');
			saved[at] = next;
		},
	};
	const refunds = new RefundVouchersService(
		{ moneyMoved: async () => undefined } as never,
		{ findById: async () => ({ id: 'ord_1', orderNumber: 'ST-2612-482190', lines: [] }) } as never,
		{
			findById: async (id: string) => payments.find((row) => row.id === id) ?? null,
			settleRefund: async () => undefined,
		} as never,
		{} as never,
		vouchers as never,
		{} as never,
		{ inr: gateway('ccavenue', false), paypal: gateway('paypal', true) } as never,
		{ withTransaction: async <T>(work: (context: never) => Promise<T>) => work({} as never) } as never,
		{} as never,
		{ post: async () => ({ id: 'jv_1' }) } as never,
		{ append: async () => undefined } as never,
	);
	const round = new RefundReask(vouchers as never, { get: async () => OrderSettings.parse({}) } as never, refunds, {
		scope: async () => ({ all: true, ids: [] }),
	} as never);
	const row = (id: string) => saved.find((one) => one.id === id) as RefundVoucher;
	return { round, saved, row, stop, goOn: () => void (stopping = false) };
}

describe('a gateway that can’t be reached', () => {
	it('keeps when each of its refunds was asked about, so the next round begins with the others', async () => {
		const { round, saved, row, stop, goOn } = setup();
		const first = await round.sweep(NOW, stop.signal);
		expect(first.answered).toBe(0);
		const askedFirst = saved.filter((one) => one.askedAt === NOW.toISOString());
		expect(askedFirst).toHaveLength(first.asked);
		expect(first.asked).toBeLessThan(40);
		expect(row('down39')).toMatchObject({ status: 'waiting_for_gateway', askedAt: NOW.toISOString() });
		expect(row('other').status).toBe('waiting_for_gateway');

		goOn();
		await expect(round.sweep(LATER)).resolves.toEqual({ asked: 41 - first.asked, answered: 1 });
		expect(row('other').status).toBe('refunded');
		// Those of the first round wait for their own hour: none is asked twice before the others were asked once.
		expect(saved.filter((one) => one.askedAt === NOW.toISOString())).toHaveLength(first.asked);
	});

	it('holds up no other gateway’s refund when the round isn’t stopped', async () => {
		const { round, saved, row, goOn } = setup();
		goOn();
		await expect(round.sweep(NOW)).resolves.toEqual({ asked: 41, answered: 1 });
		expect(row('other').status).toBe('refunded');
		expect(saved.filter((one) => one.status === 'waiting_for_gateway')).toHaveLength(40);
	});
});
