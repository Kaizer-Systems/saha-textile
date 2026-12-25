import { Logger } from '@nestjs/common';
import type { NotificationKind } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { bodyLimitFromRouteConfig } from '../src/common/route-body-limit';
import { loadConfig } from '../src/config/app-config';
import { ClusterModule, CLUSTER_HOLDER, copyOf, SHARED_LIMIT_PREFIX, SharedLimit } from '../src/infra/cluster';
import { RedisCounterStore } from '../src/infra/cluster/shared-limit';
import { ConsoleNotificationAdapter } from '../src/infra/console-notification.adapter';
import { FollowedStockMovement } from '../src/infra/followed-stock-movement';
import { PAYPAL_SIGN_IN, ProviderSignIns } from '../src/infra/provider-sign-ins';
import { UnavailableNotificationAdapter } from '../src/infra/unavailable-notification.adapter';
import { PayPalTestRequests } from '../src/sandbox/paypal-test-requests';
import { SandboxNotificationOutbox } from '../src/sandbox/sandbox-outbox.adapters';

/** The small answers of the API's outside connections, and the settings it refuses to start with. */

const container = vi.hoisted(() => ({ is: false }));
vi.mock('node:fs', async (original) => {
	const real = await original<typeof import('node:fs')>();
	return { ...real, existsSync: (path: string) => (path === '/.dockerenv' ? container.is : real.existsSync(path)) };
});
vi.mock('node:dns/promises', () => ({ resolvePtr: async () => [] }));

afterEach(() => {
	container.is = false;
	vi.restoreAllMocks();
});

describe('whether a message can go', () => {
	const kind = { templateKey: 'order_shipped', channel: 'sms', category: 'transactional' } as NotificationKind;
	const gate = (allowed: boolean) => ({ allows: vi.fn(async () => allowed) });

	it('is asked of Settings › Communications here and in the sandbox, and is always no with no provider', async () => {
		expect(await new ConsoleNotificationAdapter(gate(true) as never).canGo(kind)).toBe(true);
		expect(await new ConsoleNotificationAdapter(gate(false) as never).canGo(kind)).toBe(false);
		const outbox = { recordOutbox: vi.fn() };
		expect(await new SandboxNotificationOutbox(outbox as never, gate(true) as never).canGo(kind)).toBe(true);
		expect(await new SandboxNotificationOutbox(outbox as never, gate(false) as never).canGo(kind)).toBe(false);
		expect(await new UnavailableNotificationAdapter({ append: vi.fn() } as never).canGo()).toBe(false);
	});
});

describe('a provider we sign in to', () => {
	it('says when it takes the sign-in again, and with which answer it failed', async () => {
		const logger = { error: vi.fn(), log: vi.fn() };
		const signIns = new ProviderSignIns(logger);
		const report = signIns.reporter(PAYPAL_SIGN_IN);
		report({ result: 'signedIn' });
		report({ result: 'signedIn' });
		expect(logger.log).not.toHaveBeenCalled();
		report({ result: 'unavailable', status: 503 });
		expect((await signIns.probe(PAYPAL_SIGN_IN).check()).detail).toBe(
			'PayPal did not answer our sign-in (503); the next call signs in again',
		);
		report({ result: 'signedIn' });
		expect(logger.log).toHaveBeenCalledExactlyOnceWith('PayPal takes our sign-in again.');
	});

	it('looks up no payment request in the test mode: each is answered as it is made', async () => {
		expect(await new PayPalTestRequests().findPaymentRequest()).toBeNull();
	});
});

describe('stock with no place', () => {
	it('is put at a location by the stock itself: the shop shows the same figures, so search is not told', async () => {
		const inner = { placeUnlocatedStock: vi.fn(async () => 3) };
		const queue = { requestStockMoved: vi.fn() };
		const movement = new FollowedStockMovement(inner as never, queue as never, {} as never);
		expect(await movement.placeUnlocatedStock('loc_1')).toBe(3);
		expect(inner.placeUnlocatedStock).toHaveBeenCalledWith('loc_1');
		expect(queue.requestStockMoved).not.toHaveBeenCalled();
	});
});

describe('a use taken back from a shared limit', () => {
	it('comes off the one count, and nothing is taken back while Redis is away or by a store that cannot', async () => {
		const client = { status: 'ready', eval: vi.fn(async () => 0), connect: vi.fn(), disconnect: vi.fn() };
		await new SharedLimit(new RedisCounterStore(client)).giveBack('search:1.2.3.4');
		expect(client.eval).toHaveBeenCalledWith(
			expect.stringContaining('DECR'),
			1,
			`${SHARED_LIMIT_PREFIX}search:1.2.3.4`,
		);
		client.eval.mockRejectedValueOnce(new Error('Redis is away'));
		await expect(
			new SharedLimit(new RedisCounterStore(client)).giveBack('search:1.2.3.4'),
		).resolves.toBeUndefined();
		await expect(new SharedLimit({ hit: vi.fn() }).giveBack('search:1.2.3.4')).resolves.toBeUndefined();
	});
});

describe('the name a copy goes by', () => {
	it('is the whole holder when nothing random follows its process id', () => {
		expect(copyOf('api-1:42')).toBe('api-1:42');
	});

	it('warns in the server log when a container finds no name for itself', async () => {
		const provider = ClusterModule.forRoot({ background: false }).providers?.find(
			(entry) => (entry as { provide?: unknown }).provide === CLUSTER_HOLDER,
		) as { useFactory: () => Promise<string> };
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		await provider.useFactory();
		expect(warn).not.toHaveBeenCalled();
		container.is = true;
		expect(await provider.useFactory()).toContain(`:${process.pid}:`);
		expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('found no container name for itself'));
	});
});

describe('settings the API refuses to start with', () => {
	const load = (over: Record<string, string>) => () =>
		loadConfig({ JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32), ...over });

	it('reads a switch as on or off, in any letter case, and refuses any other word', () => {
		expect(load({ COOKIE_SECURE: '0' })().cookies.secure).toBe(false);
		expect(load({ COOKIE_SECURE: 'False' })().cookies.secure).toBe(false);
		expect(load({ COOKIE_SECURE: ' 1 ' })().cookies.secure).toBe(true);
		expect(load({ COOKIE_SECURE: 'yes' })).toThrow('COOKIE_SECURE must be true or false');
	});

	it('refuses half a TLS pair, naming the other half', () => {
		expect(load({ TLS_CERT_FILE: 'cert.pem' })).toThrow('TLS_KEY_FILE is missing');
		expect(load({ TLS_KEY_FILE: 'key.pem' })).toThrow('TLS_CERT_FILE is missing');
		expect(load({ TLS_CERT_FILE: 'cert.pem', TLS_KEY_FILE: 'key.pem' })().tls).toEqual({
			certFile: 'cert.pem',
			keyFile: 'key.pem',
		});
	});

	it('refuses one key for the servers and the Release Console', () => {
		const [servers, console] = ['s'.repeat(64), 'c'.repeat(64)];
		expect(load({ OPS_TOKEN: servers, OPS_CONSOLE_TOKEN: servers })).toThrow('must not be the same value');
		expect(load({ OPS_TOKEN: servers, OPS_CONSOLE_TOKEN: console })().ops.consoleToken).toBe(console);
	});
});

describe('a route that names its own request limit', () => {
	it.each([
		['its own', { config: { bodyLimit: 5_000 } }, 5_000],
		['the ordinary one for no limit', { config: {} }, undefined],
		['the ordinary one for a limit of nothing', { config: { bodyLimit: 0 } }, undefined],
		['the ordinary one with no config', {}, undefined],
	])('keeps %s', (_which, route: { config?: unknown; bodyLimit?: number }, limit) => {
		bodyLimitFromRouteConfig(route);
		expect(route.bodyLimit).toBe(limit);
	});
});
