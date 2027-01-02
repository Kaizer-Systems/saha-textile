import { Logger } from '@nestjs/common';
import { OrderSettings, type RefundVoucher } from '@saha-textile/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { RefundReask } from '../src/disputes/refund-reask';
import type { JobDefinition } from '../src/infra/cluster/scheduled-jobs';

/**
 * Refunds still waiting for their gateway (audit L-09): which ones the round asks about again, what one failure does to
 * the rest, and who sees an old one on the Worklist. Two copies asking at once: `shop-refund-races-replica-set.test.ts`.
 */
const NOW = new Date('2026-12-22T06:00:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const DAY = 24 * 60;
const settings = OrderSettings.parse({});
/** Older than the setting asks for: due to be asked about again. */
const LONG_AGO = ago(settings.refundReaskAfterMinutes + 1);

const voucher = (id: string, over: Partial<RefundVoucher> = {}): RefundVoucher =>
	({
		id,
		number: `RF/26-27/${id}`,
		orderNumber: 'ST-2612-482190',
		how: 'gateway',
		status: 'waiting_for_gateway',
		amountINR: 2_100,
		locationId: 'loc_shop',
		askedAt: LONG_AGO,
		createdAt: LONG_AGO,
		updatedAt: LONG_AGO,
		...over,
	}) as RefundVoucher;

function setup(vouchers: RefundVoucher[], over: { retry?: (id: string) => unknown; places?: string[] | 'all' } = {}) {
	const asked: string[] = [];
	const lists: Array<{ status: string; page: number; from: string; to: string }> = [];
	const jobs: JobDefinition[] = [];
	const round = new RefundReask(
		{
			list: async (query: { status: string; page: number; pageSize: number; from: string; to: string }) => {
				lists.push({ status: query.status, page: query.page, from: query.from, to: query.to });
				const rows = vouchers.filter((row) => row.status === query.status);
				const start = (query.page - 1) * query.pageSize;
				return { items: rows.slice(start, start + query.pageSize), total: rows.length };
			},
		} as never,
		{ get: async () => settings } as never,
		{
			retry: async (id: string) => {
				asked.push(id);
				return over.retry?.(id) ?? voucher(id, { status: 'refunded' });
			},
			leavesCashBox: async ({ ledgerId }: RefundVoucher) => ledgerId === 'led_till',
		} as never,
		{
			scope: async () =>
				over.places && over.places !== 'all' ? { all: false, ids: over.places } : { all: true, ids: [] },
		} as never,
		{ register: (job: JobDefinition) => void jobs.push(job) } as never,
	);
	return { round, asked, lists, jobs };
}

const warn = vi.spyOn(Logger.prototype, 'warn');
beforeEach(() => {
	warn.mockReset().mockImplementation(() => undefined);
});

describe('the round', () => {
	it('goes on with each refund that is due, unanswered or never sent, and no other', async () => {
		const { round, asked, lists } = setup([
			voucher('due'),
			voucher('fresh', { askedAt: ago(0) }),
			voucher('by_hand', { how: 'bank_transfer' as never }),
			voucher('never_sent', { status: 'to_send', askedAt: null }),
			// The server stopped between the cancel and this refund: it needs no gateway, and is sent all the same.
			voucher('to_wallet', { how: 'wallet', status: 'to_send', askedAt: null }),
			voucher('by_bank', { how: 'bank_transfer', ledgerId: 'led_hdfc', status: 'to_send', askedAt: null }),
			// Only a person at the box knows that this cash was handed over.
			voucher('out_of_a_box', { how: 'cash', ledgerId: 'led_till', status: 'to_send', askedAt: null }),
			voucher('done', { status: 'refunded' }),
		]);
		await expect(round.sweep(NOW)).resolves.toEqual({ asked: 4, answered: 4 });
		expect(asked).toEqual(['due', 'never_sent', 'to_wallet', 'by_bank']);
		// Every day up to tomorrow in India, so none is missed at midnight.
		expect(lists).toEqual([
			{ status: 'waiting_for_gateway', page: 1, from: '1970-01-01', to: '2026-12-23' },
			{ status: 'to_send', page: 1, from: '1970-01-01', to: '2026-12-23' },
		]);
	});

	it('counts an answer only when the gateway gave or refused the refund, and one failure never stops the rest', async () => {
		const answers: Record<string, () => unknown> = {
			refused: () => voucher('refused', { status: 'failed' }),
			silent: () => voucher('silent'),
			down: () => Promise.reject(new Error('gateway down')),
			odd: () => Promise.reject('timed out'),
			made: () => voucher('made', { status: 'refunded' }),
		};
		const { round, asked } = setup(
			Object.keys(answers).map((id) => voucher(id)),
			{ retry: (id) => answers[id]?.() },
		);
		await expect(round.sweep(NOW)).resolves.toEqual({ asked: 3, answered: 2 });
		expect(asked).toEqual(['refused', 'silent', 'down', 'odd', 'made']);
		expect(warn.mock.calls).toEqual([
			['Refund RF/26-27/down could not be asked about: gateway down'],
			['Refund RF/26-27/odd could not be asked about: unknown'],
		]);
	});

	it('reads on to the end, however many refunds wait', async () => {
		const many = (count: number) => Array.from({ length: count }, (_, i) => voucher(`v${i + 1}`));
		const two = setup(many(150));
		await expect(two.round.sweep(NOW)).resolves.toMatchObject({ asked: 150 });
		const most = setup(many(1_100));
		await expect(most.round.sweep(NOW)).resolves.toMatchObject({ asked: 1_100 });
		expect(new Set(most.asked).size).toBe(1_100);
	});

	it('stops between two refunds when it is told to', async () => {
		const stop = new AbortController();
		const { round, asked } = setup([voucher('one'), voucher('two')], {
			retry: () => {
				stop.abort();
				return voucher('one', { status: 'refunded' });
			},
		});
		await expect(round.sweep(NOW, stop.signal)).resolves.toEqual({ asked: 1, answered: 1 });
		expect(asked).toEqual(['one']);
	});

	it('runs every five minutes under its lease, and keeps a run only when a gateway was asked', async () => {
		const { round, jobs } = setup([]);
		round.onModuleInit();
		expect(jobs).toMatchObject([
			{ name: 'refund-reask-round', every: 300_000, leaseMs: 900_000, record: 'work-only' },
		]);
		vi.spyOn(round, 'sweep')
			.mockResolvedValueOnce({ asked: 3, answered: 1 })
			.mockResolvedValueOnce({ asked: 0, answered: 0 });
		const context = { signal: new AbortController().signal } as never;
		expect(await jobs[0]?.run(context)).toBe('3 asked again; 1 answered');
		expect(await jobs[0]?.run(context)).toBeUndefined();
	});
});

describe('the Worklist', () => {
	const mayRefund = { permissions: ['refund.action'] } as unknown as AuthenticatedPrincipal;
	const days = settings.refundWaitingWorklistAfterDays;
	const old = (id: string, over: Partial<RefundVoucher> = {}) => voucher(id, { createdAt: ago(days * DAY), ...over });

	it('shows a refund with no answer for the set days, its amount in Indian digits', async () => {
		const { round } = setup([
			old('whole', { amountINR: 121_000 }),
			old('paise', { amountINR: 1_850.5 }),
			voucher('younger', { createdAt: ago(days * DAY - 1) }),
		]);
		const rows = await round.worklistRows(mayRefund, NOW);
		expect(rows.map((row) => row.params)).toEqual([
			{ number: 'RF/26-27/whole', orderNumber: 'ST-2612-482190', amount: '1,21,000', days },
			{ number: 'RF/26-27/paise', orderNumber: 'ST-2612-482190', amount: '1,850.50', days },
		]);
		expect(rows[0]).toMatchObject({
			id: 'refund_waiting:whole',
			kind: 'refund_waiting',
			needs: 'check',
			area: 'accounts',
			askedBy: null,
			since: ago(days * DAY),
			open: { path: ['/accounts/refund-vouchers', 'whole'], query: {} },
			answerable: false,
		});
	});

	it('shows it only to someone who may refund, and only at the places they work at', async () => {
		const both = [old('here'), old('there', { locationId: 'loc_other' })];
		const at = setup(both, { places: ['loc_shop'] }).round;
		expect((await at.worklistRows(mayRefund, NOW)).map((row) => row.id)).toEqual(['refund_waiting:here']);
		const { round, lists } = setup(both);
		expect(await round.worklistRows(undefined, NOW)).toEqual([]);
		expect(await round.worklistRows({ ...mayRefund, permissions: ['order.index'] }, NOW)).toEqual([]);
		expect(lists).toEqual([]);
	});
});
