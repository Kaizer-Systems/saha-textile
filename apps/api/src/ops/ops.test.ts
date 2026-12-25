import { HttpException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { OpsSaleEvents } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { SharedLimit } from '../infra/cluster/shared-limit';
import { OpsCaller, OpsTokenGuard } from './ops-token.guard';
import { OpsService } from './ops.service';

const TOKEN = 'a'.repeat(64);
const CONSOLE_TOKEN = 'c'.repeat(64);
/** Three routes as the controllers mark theirs: one for the console, one for the servers, one with no mark. */
const forConsole = () => undefined;
const forServers = () => undefined;
const unmarked = () => undefined;
OpsCaller('console')(forConsole);
OpsCaller('servers')(forServers);
class Routes {}
const context = (
	authorization?: string,
	ip = '10.0.0.1',
	handler: () => undefined = forConsole,
	more: Record<string, unknown> = {},
) =>
	({
		getHandler: () => handler,
		getClass: () => Routes,
		switchToHttp: () => ({
			getRequest: () => ({ headers: { ...(authorization ? { authorization } : {}), ...more }, ip }),
		}),
	}) as never;

/** One shared fixed-window count for every guard made here, as two API copies share one Redis. */
const sharedCounts = () => {
	const counts = new Map<string, number>();
	return new SharedLimit({
		hit: async (key: string) => {
			counts.set(key, (counts.get(key) ?? 0) + 1);
			return { count: counts.get(key) ?? 0, resetInMs: 30_000 };
		},
		back: async (key: string) => void counts.set(key, (counts.get(key) ?? 1) - 1),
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

	it('has a key for the console that opens only the console’s routes, and the servers’ key for every route', async () => {
		const limit = sharedCounts();
		const both = new OpsTokenGuard({ ops: { token: TOKEN, consoleToken: CONSOLE_TOKEN } }, limit);
		const asked = (guard: OpsTokenGuard, key: string, handler: () => undefined) =>
			guard.canActivate(context(`Bearer ${key}`, '10.0.0.2', handler));
		await expect(asked(both, CONSOLE_TOKEN, forConsole)).resolves.toBe(true);
		// What the servers do (locks, watchers' reports, the certificate) is not the console's: its key is a wrong key there.
		await expect(asked(both, CONSOLE_TOKEN, forServers)).rejects.toThrow(UnauthorizedException);
		// A route nobody marked is the servers' own.
		await expect(asked(both, CONSOLE_TOKEN, unmarked)).rejects.toThrow(UnauthorizedException);
		for (const handler of [forConsole, forServers, unmarked])
			await expect(asked(both, TOKEN, handler)).resolves.toBe(true);
		// Only the console's key set: its routes answer, the servers' routes do not exist.
		const consoleOnly = new OpsTokenGuard({ ops: { consoleToken: CONSOLE_TOKEN } }, limit);
		await expect(asked(consoleOnly, CONSOLE_TOKEN, forConsole)).resolves.toBe(true);
		await expect(asked(consoleOnly, CONSOLE_TOKEN, forServers)).rejects.toThrow(NotFoundException);
		// Only the servers' key set: the console's key is unknown everywhere.
		const serversOnly = new OpsTokenGuard({ ops: { token: TOKEN } }, limit);
		await expect(asked(serversOnly, CONSOLE_TOKEN, forConsole)).rejects.toThrow(UnauthorizedException);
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
				getHandler: () => forConsole,
				getClass: () => Routes,
				switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: `Bearer ${TOKEN}` } }) }),
			} as never),
		).resolves.toBe(true);
		expect(take).toHaveBeenLastCalledWith('ops:unknown', 60, 60_000);
	});

	/** One call to a guard: what it answered. */
	const answered = (guard: OpsTokenGuard, ...call: Parameters<typeof context>) =>
		guard.canActivate(context(...call)).then(
			() => 200,
			(error: HttpException) => error.getStatus(),
		);
	/** The private address every server's scaler calls from. */
	const SCALERS = '172.30.0.254';

	it('counts each server on its own once its key has matched: three healthy servers pass the old limit together', async () => {
		const limit = sharedCounts();
		const copies = [1, 2].map(
			() => new OpsTokenGuard({ ops: { token: TOKEN, consoleToken: CONSOLE_TOKEN } }, limit),
		);
		const from = (server: string, index: number) =>
			answered(copies[index % 2] as OpsTokenGuard, `Bearer ${TOKEN}`, SCALERS, forServers, {
				'x-ops-server': server,
			});
		// A minute of three servers: 22 calls each is 66, above the 60 one address may make.
		const minute = [];
		for (let i = 0; i < 22; i++)
			for (const server of ['web-1', 'web-2', 'db-1']) minute.push(await from(server, i));
		expect(minute).toEqual(Array(66).fill(200));
		// Each has a limit of its own still: web-1's 61st call is refused, on either copy, and web-2 is not touched by it.
		for (let i = 22; i < 60; i++) expect(await from('web-1', i)).toBe(200);
		expect([await from('web-1', 0), await from('web-1', 1), await from('web-2', 0)]).toEqual([429, 429, 200]);
	});

	it('gives a visitor nothing for typing a server’s name: refused, and counted under its own address', async () => {
		const limit = sharedCounts();
		const take = vi.spyOn(limit, 'take');
		const guard = new OpsTokenGuard({ ops: { token: TOKEN, consoleToken: CONSOLE_TOKEN } }, limit);
		const stranger = '203.0.113.9';
		const answers = [];
		// A new made-up name each time, with a wrong key, no key, or the console's key on a servers' route.
		for (let i = 0; i < 63; i++)
			answers.push(
				await answered(
					guard,
					[`Bearer guess-${i}`, undefined, `Bearer ${CONSOLE_TOKEN}`][i % 3],
					stranger,
					forServers,
					{
						'x-ops-server': `web-${i}`,
					},
				),
			);
		expect(answers).toEqual([...Array(60).fill(401), 429, 429, 429]);
		expect(new Set(take.mock.calls.map(([key]) => key))).toEqual(new Set([`ops:${stranger}`]));
		// The console, on its own route with its own key, is counted by its address too, whatever name it types.
		expect(
			await answered(guard, `Bearer ${CONSOLE_TOKEN}`, '203.0.113.10', forConsole, { 'x-ops-server': 'web-1' }),
		).toBe(200);
		expect(take).toHaveBeenLastCalledWith('ops:203.0.113.10', 60, 60_000);
		// None of it used up web-1's own calls.
		expect(await answered(guard, `Bearer ${TOKEN}`, SCALERS, forServers, { 'x-ops-server': 'web-1' })).toBe(200);
		expect(take).toHaveBeenLastCalledWith('ops:server:web-1', 60, 60_000);
		// Past its limit a guess learns nothing: the right key itself is refused there, whatever server it names.
		expect(await answered(guard, `Bearer ${TOKEN}`, stranger, forServers, { 'x-ops-server': 'web-1' })).toBe(429);
	});

	it('counts the servers’ key by address when it names no server, or something that is no server’s name', async () => {
		const limit = sharedCounts();
		const take = vi.spyOn(limit, 'take');
		const guard = new OpsTokenGuard({ ops: { token: TOKEN } }, limit);
		for (const name of [undefined, '', 'Web 1', 'a'.repeat(41), ['web-1', 'web-2']]) {
			expect(await answered(guard, `Bearer ${TOKEN}`, SCALERS, forServers, { 'x-ops-server': name })).toBe(200);
			expect(take).toHaveBeenLastCalledWith(`ops:${SCALERS}`, 60, 60_000);
		}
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
