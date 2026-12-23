import { HttpException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { OpsSaleEvents } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { SharedLimit } from '../infra/cluster/shared-limit';
import { OpsTokenGuard } from './ops-token.guard';
import { OpsService } from './ops.service';

const TOKEN = 'a'.repeat(64);
const context = (authorization?: string, ip = '10.0.0.1') =>
	({
		switchToHttp: () => ({ getRequest: () => ({ headers: authorization ? { authorization } : {}, ip }) }),
	}) as never;

/** One shared fixed-window count for every guard made here, as two API copies share one Redis. */
const sharedCounts = () => {
	const counts = new Map<string, number>();
	return new SharedLimit({
		hit: async (key: string) => {
			counts.set(key, (counts.get(key) ?? 0) + 1);
			return { count: counts.get(key) ?? 0, resetInMs: 30_000 };
		},
	});
};

describe('operations address', () => {
	it('is off without a key, refuses a wrong key, and lets the right key through', async () => {
		const limit = sharedCounts();
		await expect(new OpsTokenGuard({ ops: {} }, limit).canActivate(context(`Bearer ${TOKEN}`))).rejects.toThrow(
			NotFoundException,
		);
		const guard = new OpsTokenGuard({ ops: { token: TOKEN } }, limit);
		await expect(guard.canActivate(context('Bearer wrong'))).rejects.toThrow(UnauthorizedException);
		await expect(guard.canActivate(context())).rejects.toThrow(UnauthorizedException);
		await expect(guard.canActivate(context(`Bearer ${TOKEN}`))).resolves.toBe(true);
	});

	it('answers at most 60 a minute per address across every API copy (N-13)', async () => {
		const limit = sharedCounts();
		const take = vi.spyOn(limit, 'take');
		const [one, two] = [
			new OpsTokenGuard({ ops: { token: TOKEN } }, limit),
			new OpsTokenGuard({ ops: { token: TOKEN } }, limit),
		];
		for (let i = 0; i < 30; i++) {
			await one.canActivate(context(`Bearer ${TOKEN}`, '10.0.0.9'));
			await two.canActivate(context(`Bearer ${TOKEN}`, '10.0.0.9'));
		}
		await expect(one.canActivate(context(`Bearer ${TOKEN}`, '10.0.0.9'))).rejects.toThrow(HttpException);
		await expect(two.canActivate(context(`Bearer ${TOKEN}`, '10.0.0.10'))).resolves.toBe(true);
		expect(take).toHaveBeenLastCalledWith('ops:10.0.0.10', 60, 60_000);
		// A client with no address shares one count.
		await expect(
			one.canActivate({
				switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: `Bearer ${TOKEN}` } }) }),
			} as never),
		).resolves.toBe(true);
		expect(take).toHaveBeenLastCalledWith('ops:unknown', 60, 60_000);
	});

	it('summarises messages per channel without any destination, and reads queue counts', async () => {
		const totals: Record<string, number> = {
			'sms:': 5,
			'sms:sent': 3,
			'sms:delivered': 0,
			'sms:failed': 1,
			'sms:queued': 0,
		};
		const list = vi.fn(async (f: { channel?: string; status?: string; pageSize: number }) => ({
			items:
				f.pageSize === 20
					? [
							{
								id: 'm1',
								channel: 'sms',
								category: 'transactional',
								templateKey: 'sign-in-code',
								destinationHash: 'hash',
								status: 'sent',
								createdAt: '2026-11-21T00:00:00.000Z',
							},
						]
					: [],
			total: f.channel ? (totals[`${f.channel}:${f.status ?? ''}`] ?? 0) : 1,
			page: 1,
			pageSize: f.pageSize,
		}));
		const queues = {
			counts: vi.fn(async () => [
				{ queue: 'saha-textile-media', waiting: 1, active: 0, delayed: 0, failed: 0, completed: 9 },
			]),
		};
		const ops = new OpsService(queues, { list } as never, { listPublished: async () => [] });
		const m = await ops.messages(24, new Date('2026-11-21T01:00:00Z'));
		expect(m.channels).toEqual([
			{ channel: 'sms', total: 5, sent: 3, delivered: 0, failed: 1, queued: 0, suppressed: 1 },
		]);
		expect(m.recent).toEqual([
			{
				at: '2026-11-21T00:00:00.000Z',
				channel: 'sms',
				category: 'transactional',
				template: 'sign-in-code',
				status: 'sent',
			},
		]);
		expect(JSON.stringify(m)).not.toContain('hash');
		expect((await ops.jobs()).queues[0]?.queue).toBe('saha-textile-media');
	});

	it('lists upcoming and running sale events with their times only, soonest first, for the scaler (SC7)', async () => {
		const event = (id: string, type: string, startsAt: string | null, endsAt: string | null) =>
			({ id, type, name: `Event ${id}`, startsAt, endsAt, sale: { products: [{ salePriceINR: 1 }] } }) as never;
		const ops = new OpsService({} as never, {} as never, {
			listPublished: async () => [
				event('later', 'sale', '2026-12-20T04:30:00.000Z', '2026-12-21T18:30:00.000Z'),
				event('running', 'sale', '2026-12-15T04:30:00.000Z', '2026-12-17T18:30:00.000Z'),
				event('over', 'sale', '2026-12-10T04:30:00.000Z', '2026-12-16T00:00:00.000Z'),
				event('launch', 'launch', '2026-12-18T04:30:00.000Z', null),
				event('unset', 'sale', null, null),
			],
		});
		const answer = await ops.saleEvents(new Date('2026-12-16T06:00:00.000Z'));
		expect(answer).toEqual({
			at: '2026-12-16T06:00:00.000Z',
			events: [
				{ id: 'running', startsAt: '2026-12-15T04:30:00.000Z', endsAt: '2026-12-17T18:30:00.000Z' },
				{ id: 'later', startsAt: '2026-12-20T04:30:00.000Z', endsAt: '2026-12-21T18:30:00.000Z' },
			],
		});
		expect(OpsSaleEvents.parse(answer)).toEqual(answer);
		expect(JSON.stringify(answer)).not.toContain('Event');
		expect((await ops.saleEvents()).at).toEqual(expect.any(String));
	});
});
