import { OrderSettings, type RefundVoucher } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { RefundReask } from '../src/disputes/refund-reask';

/** However many refunds wait for their gateway, the one that waits the longest is asked about, and shown, like any other. */
const NOW = new Date('2026-12-26T06:00:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const settings = OrderSettings.parse({});
const DAY = 24 * 60;

const voucher = (id: string, minutes: number, over: Partial<RefundVoucher> = {}): RefundVoucher =>
	({
		id,
		number: `RF/26-27/${id}`,
		orderNumber: 'ST-2612-482190',
		how: 'gateway',
		status: 'waiting_for_gateway',
		amountINR: 2_100,
		locationId: 'loc_shop',
		askedAt: ago(minutes),
		createdAt: ago(minutes),
		updatedAt: ago(minutes),
		...over,
	}) as RefundVoucher;

/** The saved vouchers as the register hands them over: newest first, a page at a time. */
function setup(saved: RefundVoucher[], retry: (id: string) => void = () => undefined) {
	const asked: string[] = [];
	const round = new RefundReask(
		{
			list: async ({ status, page, pageSize }: { status: string; page: number; pageSize: number }) => {
				const rows = saved.filter((row) => row.status === status);
				return { items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length };
			},
		} as never,
		{ get: async () => settings } as never,
		{
			retry: async (id: string) => {
				asked.push(id);
				retry(id);
				return { status: 'waiting_for_gateway' };
			},
			leavesCashBox: async () => false,
		} as never,
		{ scope: async () => ({ all: true, ids: [] }) } as never,
	);
	return { round, asked };
}
/** 1,205 refunds, each a day older than the one before it: more than one round used to read. */
const many = Array.from({ length: 1_205 }, (_, i) => voucher(`r${i}`, (i + 1) * DAY));

describe('refunds waiting for their gateway', () => {
	it('are all asked about in one round, the one left alone the longest first', async () => {
		const { round, asked } = setup(many);
		await expect(round.sweep(NOW)).resolves.toEqual({ asked: 1_205, answered: 0 });
		expect(asked[0]).toBe('r1204');
		expect(asked.at(-1)).toBe('r0');
		expect(new Set(asked).size).toBe(1_205);
	});

	it('begin with the longest unasked when the round is stopped after one', async () => {
		const stop = new AbortController();
		const { round, asked } = setup(many, () => stop.abort());
		await round.sweep(NOW, stop.signal);
		expect(asked).toEqual(['r1204']);
	});

	it('are found behind any number of refunds that are still being sent', async () => {
		const justMade = Array.from({ length: 1_100 }, (_, i) =>
			voucher(`new${i}`, 1, { status: 'to_send', how: 'bank_transfer' }),
		);
		const { round, asked } = setup([...justMade, voucher('unsent', 5 * DAY, { status: 'to_send', askedAt: null })]);
		await round.sweep(NOW);
		expect(asked).toEqual(['unsent']);
	});

	it('stand on the Worklist once they are old enough, the oldest too', async () => {
		const { round } = setup(many);
		const mayRefund = { permissions: ['refund.action'] } as unknown as AuthenticatedPrincipal;
		const rows = await round.worklistRows(mayRefund, NOW);
		expect(rows).toHaveLength(1_205 - settings.refundWaitingWorklistAfterDays + 1);
		expect(rows[0]).toMatchObject({ id: 'refund_waiting:r1204', params: { days: 1_205 } });
	});
});
