import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import { AccountMessageRound } from '../src/auth/account-message-round';
import { AuthService } from '../src/auth/auth.service';
import { pendingMessagesInMemory } from './pending-messages-copy';

/**
 * The codes and reset links a stopped copy left behind, taken over by another one (the database's side of it is in
 * `pending-account-messages-replica-set.test.ts`), and the limits that count one person or one network alone.
 */

const ADDRESS = 'shopper@example.test';
const active = { id: 'cus_1', status: 'active', email: 'Shopper@example.test' };

interface Challenge {
	codeHash: string;
	createdAt: string;
	userId: string | null;
}
interface Link {
	tokenHash: string;
	consumedAt: string | null;
}

const harness = (refreshSecret = 'refresh-pepper', messages = pendingMessagesInMemory()) => {
	const codes = new Map<string, Challenge>();
	const links = new Map<string, Link>();
	const customerAuth = {
		findAuthStateByIdentifier: vi.fn(async () => active as unknown),
		findAuthStateById: vi.fn(async () => active as unknown),
		setPasswordHash: vi.fn(async () => undefined),
	};
	const adminAuth = { findAuthStateByIdentifier: vi.fn(async () => null as unknown), reservePinAttempt: vi.fn() };
	const authPort = { verifyPassword: vi.fn(async () => true), hashPassword: vi.fn(async () => 'hashed') };
	const otps = {
		upsertActive: vi.fn(async (row: Challenge) => void codes.set('login', row)),
		findActive: vi.fn(async () => codes.get('login') ?? null),
	};
	const resets = {
		create: vi.fn(async (row: Link) => void links.set(row.tokenHash, row)),
		findByHash: vi.fn(async (hash: string) => links.get(hash) ?? null),
		consume: vi.fn(async () => null as unknown),
	};
	const rateLimits = {
		take: vi.fn(async (_key: string) => ({ allowed: true, count: 1 })),
		giveBack: vi.fn(async (_key: string) => undefined),
		reset: vi.fn(async (_key: string) => undefined),
	};
	const notifications = { send: vi.fn(async (_message: Record<string, unknown>) => ({ status: 'sent' }) as unknown) };
	const service = new AuthService(
		{
			jwt: { refreshSecret },
			cookies: { csrfSecret: refreshSecret },
			otp: { ttlSeconds: 600, maxAttempts: 2 },
			auth: {},
			media: { shopOrigin: 'https://shop.test', adminOrigin: 'https://admin.test' },
		} as never,
		authPort as never,
		customerAuth as never,
		adminAuth as never,
		{} as never,
		{} as never,
		otps as never,
		resets as never,
		{} as never,
		rateLimits as never,
		notifications as never,
		messages.repository,
		{} as never,
		{} as never,
		new LibphonenumberPhoneCodes(),
		null,
	);
	const logger = { warn: vi.fn(), error: vi.fn() };
	Object.assign(service, { logger });
	return {
		service,
		messages,
		codes,
		links,
		customerAuth,
		adminAuth,
		authPort,
		otps,
		resets,
		rateLimits,
		notifications,
		logger,
	};
};
type Harness = ReturnType<typeof harness>;

/** Asked of a copy that stops right after it answered: what it kept for after the answer never runs, and its hold lapses. */
const left = async (h: Harness, ask: (auth: AuthService) => Promise<void>) => {
	vi.useFakeTimers({ toFake: ['setImmediate'] });
	await ask(h.service);
	vi.clearAllTimers();
	vi.useRealTimers();
	for (const row of h.messages.rows.values()) row.heldUntil = 0;
};

let h: Harness;
beforeEach(() => {
	h = harness();
});
afterEach(() => {
	vi.useRealTimers();
});

describe('a code or link left by a stopped copy', () => {
	it('is sent by the next round, once, and the run says how many', async () => {
		await left(h, async (auth) => {
			await auth.queueSignInCode(ADDRESS);
			await auth.queuePasswordReset(ADDRESS);
		});
		const register = vi.fn();
		const round = new AccountMessageRound(h.service, { register } as never);
		round.onModuleInit();
		const job = register.mock.calls[0]?.[0] as { name: string; run: (context: unknown) => Promise<unknown> };
		expect(job.name).toBe('account-message-round');
		const context = { signal: new AbortController().signal };
		expect(await job.run(context)).toBe('finished 2');
		expect(h.notifications.send.mock.calls.map(([message]) => message['templateKey'])).toEqual([
			'otp_login',
			'password_reset',
		]);
		expect(h.messages.rows.size).toBe(0);
		// Nothing left: nothing to say of the run.
		expect(await job.run(context)).toBeUndefined();
		// A process with no timed jobs registers none.
		expect(() => new AccountMessageRound(h.service).onModuleInit()).not.toThrow();
	});

	it('waits for the next copy when this one is stopping', async () => {
		await left(h, (auth) => auth.queueSignInCode(ADDRESS));
		const stopping = new AbortController();
		stopping.abort();
		expect(await new AccountMessageRound(h.service).round({ signal: stopping.signal })).toBeUndefined();
		expect(h.messages.rows.size).toBe(1);
		expect(h.notifications.send).not.toHaveBeenCalled();
	});

	it('is the very code the stopped copy wrote down, while that code still counts', async () => {
		await left(h, (auth) => auth.queueSignInCode(ADDRESS));
		// It got as far as writing the code down, and stopped before the provider was asked.
		h.notifications.send.mockRejectedValueOnce(new Error('stopped'));
		expect(await h.service.sendPendingMessages()).toBe(0);
		const kept = h.codes.get('login');
		expect(h.otps.upsertActive).toHaveBeenCalledTimes(1);
		const [message] = [...h.messages.rows.values()];
		expect(message?.preparedAt).not.toBeNull();

		for (const row of h.messages.rows.values()) row.heldUntil = 0;
		expect(await h.service.sendPendingMessages()).toBe(1);
		const sent = h.notifications.send.mock.lastCall?.[0] as { variables: { code: string } };
		expect(h.service.hashMatches(sent.variables.code, kept?.codeHash)).toBe(true);
		expect(h.otps.upsertActive).toHaveBeenCalledTimes(1);
	});

	it.each([
		['was used', () => undefined],
		['was replaced by a newer one', () => ({ codeHash: 'another', createdAt: '', userId: 'cus_1' })],
	])('is not sent again once its code %s', async (_why, now) => {
		await left(h, (auth) => auth.queueSignInCode(ADDRESS));
		h.notifications.send.mockRejectedValueOnce(new Error('stopped'));
		await h.service.sendPendingMessages();
		const after = now();
		if (after) h.codes.set('login', after);
		else h.codes.clear();
		for (const row of h.messages.rows.values()) row.heldUntil = 0;
		expect(await h.service.sendPendingMessages()).toBe(1);
		expect(h.notifications.send).toHaveBeenCalledTimes(1);
		expect(h.messages.rows.size).toBe(0);
	});

	it('makes no code for somebody who asked again meanwhile and has a newer one', async () => {
		await left(h, (auth) => auth.queueSignInCode(ADDRESS));
		h.codes.set('login', { codeHash: 'newer', createdAt: '9999-01-01T00:00:00.000Z', userId: 'cus_1' });
		expect(await h.service.sendPendingMessages()).toBe(1);
		expect(h.otps.upsertActive).not.toHaveBeenCalled();
		expect(h.notifications.send).not.toHaveBeenCalled();
	});

	it('sends the same reset link again, or none once it was used', async () => {
		await left(h, (auth) => auth.queuePasswordReset(ADDRESS));
		h.notifications.send.mockRejectedValueOnce('the line went dead');
		expect(await h.service.sendPendingMessages()).toBe(0);
		// Whatever is thrown is kept in the log, and the message waits for the next round.
		expect(h.logger.error).toHaveBeenCalledWith(expect.stringContaining('password_reset'), 'the line went dead');
		for (const row of h.messages.rows.values()) row.heldUntil = 0;
		const again = [...h.messages.rows.values()][0];
		await h.service.sendPendingMessages();
		expect(h.resets.create).toHaveBeenCalledTimes(1);
		const links = h.notifications.send.mock.calls.map(
			([message]) => (message['variables'] as { token: string }).token,
		);
		expect(new Set(links).size).toBe(1);

		if (again) h.messages.rows.set(again.id, { ...again, heldUntil: 0 });
		const [link] = [...h.links.values()];
		if (link) link.consumedAt = '2026-12-26T00:00:00.000Z';
		expect(await h.service.sendPendingMessages()).toBe(1);
		expect(h.notifications.send).toHaveBeenCalledTimes(2);
	});

	it('stays while another copy is sending it, and is over when the provider refused it', async () => {
		await left(h, (auth) => auth.queueSignInCode(ADDRESS));
		h.notifications.send.mockResolvedValueOnce({ status: 'queued' });
		expect(await h.service.sendPendingMessages()).toBe(0);
		expect(h.messages.rows.size).toBe(1);
		for (const row of h.messages.rows.values()) row.heldUntil = 0;
		h.notifications.send.mockResolvedValueOnce({ status: 'failed' });
		expect(await h.service.sendPendingMessages()).toBe(1);
		expect(h.logger.warn).toHaveBeenCalledWith(expect.stringContaining('could not be sent'));
		expect(h.messages.rows.size).toBe(0);
	});

	it('is dropped when its address was sealed with a key this server no longer has', async () => {
		await left(h, (auth) => auth.queueSignInCode(ADDRESS));
		const after = harness('another-secret', h.messages);
		expect(await after.service.sendPendingMessages()).toBe(1);
		expect(after.customerAuth.findAuthStateByIdentifier).not.toHaveBeenCalled();
		expect(h.messages.rows.size).toBe(0);
	});
});

describe('limits that count one scope alone', () => {
	it('an action counted per person takes nothing from the network, and one counted per network nothing from a person', async () => {
		expect(await h.service.consumeRateLimit('step_up', { identifier: 'cus_1', ip: '1.2.3.4' })).toEqual({
			allowed: true,
		});
		expect(h.rateLimits.take.mock.calls.map(([key]) => key.split(':')[0])).toEqual(['identifier']);
		h.rateLimits.take.mockClear();
		expect(await h.service.reserveRateLimitAttempt('admin_pin_login', 'adm_1')).toBe(true);
		await h.service.returnRateLimitAttempt('admin_pin_login', 'adm_1');
		expect(h.rateLimits.take).not.toHaveBeenCalled();
		expect(h.rateLimits.giveBack).not.toHaveBeenCalled();
		await h.service.returnRateLimitAttempt('step_up', 'cus_1');
		expect(h.rateLimits.giveBack).toHaveBeenCalledTimes(1);
	});
});

describe('a PIN that cannot be checked', () => {
	it('is refused as a wrong one, even when the check that spends the same time fails', async () => {
		h.authPort.verifyPassword.mockRejectedValueOnce(new Error('out of memory'));
		expect(await h.service.verifyAdminPin(null, '123456')).toBe('invalid');
		expect(h.authPort.verifyPassword).toHaveBeenCalledTimes(1);
	});
});

describe('proving it is still you', () => {
	it('takes one of the account’s tries, and gives them all back once the password is right', async () => {
		h.customerAuth.findAuthStateById.mockResolvedValue({ ...active, passwordHash: 'stored' });
		h.authPort.verifyPassword.mockResolvedValueOnce(false);
		await expect(h.service.assertStepUp('cus_1', { password: 'wrong' })).rejects.toMatchObject({
			response: { issues: [{ code: 'step_up_required' }] },
		});
		expect(h.rateLimits.reset).not.toHaveBeenCalled();
		await expect(h.service.assertStepUp('cus_1', { password: 'right' })).resolves.toBeUndefined();
		expect(h.rateLimits.take).toHaveBeenCalledTimes(2);
		// The very count the tries were taken from.
		expect(h.rateLimits.reset.mock.calls).toEqual([[h.rateLimits.take.mock.calls[0]?.[0]]]);
	});
});
