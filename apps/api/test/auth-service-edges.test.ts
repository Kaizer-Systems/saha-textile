import { HttpException, UnauthorizedException } from '@nestjs/common';
import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../src/auth/auth.service';
import { pendingMessagesInMemory } from './pending-messages-copy';

/** What a step hands to the saves made in it. */
const STEP = { step: 'one' };

const harness = (overrides: { csrfSecret?: string; csrfSecretPrevious?: string; fixedCode?: string } = {}) => {
	const authPort = {
		verifyPassword: vi.fn(async () => true),
		hashPassword: vi.fn(async () => 'hashed'),
	};
	const customerAuth = {
		findAuthStateByIdentifier: vi.fn(async () => null as unknown),
		findAuthStateByEmail: vi.fn(async () => 'by-email' as unknown),
		findAuthStateById: vi.fn(async () => null as unknown),
		setPasswordHash: vi.fn(async () => {}),
		activatePending: vi.fn(async () => true),
		markEmailVerified: vi.fn(async () => true),
	};
	const adminAuth = {
		findAuthStateByIdentifier: vi.fn(async () => 'admin-state' as unknown),
		findAuthStateById: vi.fn(async () => 'admin-state' as unknown),
		setPasswordHash: vi.fn(async () => {}),
		setPinRevalidationRequired: vi.fn(async () => {}),
		clearPinLock: vi.fn(async () => {}),
		reservePinAttempt: vi.fn(async () => 1 as number | null),
	};
	const customers = {
		findById: vi.fn(async () => ({ id: 'cus_1', email: 'a@example.test', phone: '+919830012345' }) as unknown),
	};
	const adminUsers = { findById: vi.fn(async () => ({ id: 'adm_1' }) as unknown) };
	const otps = {
		upsertActive: vi.fn(async () => {}),
		findActive: vi.fn(async () => null as unknown),
		incrementAttempts: vi.fn(async () => 1),
		consume: vi.fn(async () => true),
	};
	const resets = {
		create: vi.fn(async () => {}),
		consume: vi.fn(async () => null as unknown),
		findByHash: vi.fn(async () => null as unknown),
	};
	const verifications = { create: vi.fn(async () => {}), consume: vi.fn(async () => null as unknown) };
	const rateLimits = {
		peek: vi.fn(async () => 0),
		hit: vi.fn(async () => 1),
		reset: vi.fn(async () => {}),
		take: vi.fn(async () => ({ allowed: true, count: 1 })),
		giveBack: vi.fn(async () => {}),
	};
	const notifications = { send: vi.fn(async () => ({ status: 'sent' })) };
	const audit = { append: vi.fn(async (entry: { action: string }) => entry) };
	const pendingMessages = pendingMessagesInMemory();
	const transactions = { withTransaction: vi.fn(async (work: (context: object) => Promise<unknown>) => work(STEP)) };
	const sessions = { revokeAllForUser: vi.fn(async () => 1) };
	const service = new AuthService(
		{
			jwt: { refreshSecret: 'refresh-pepper' },
			cookies: { csrfSecret: overrides.csrfSecret, csrfSecretPrevious: overrides.csrfSecretPrevious },
			otp: { ttlSeconds: 600, maxAttempts: 2, localFixedCode: overrides.fixedCode },
			auth: {},
			media: { shopOrigin: 'https://shop.test/', adminOrigin: 'https://admin.test' },
		} as never,
		authPort as never,
		customerAuth as never,
		adminAuth as never,
		customers as never,
		adminUsers as never,
		otps as never,
		resets as never,
		verifications as never,
		rateLimits as never,
		notifications as never,
		pendingMessages.repository,
		transactions as never,
		sessions as never,
		new LibphonenumberPhoneCodes(),
		audit as never,
	);
	return {
		service,
		audit,
		authPort,
		customerAuth,
		adminAuth,
		customers,
		adminUsers,
		otps,
		resets,
		verifications,
		rateLimits,
		notifications,
		pendingMessages,
		transactions,
		sessions,
	};
};

let h: ReturnType<typeof harness>;

beforeEach(() => {
	h = harness({ csrfSecret: 'pepper' });
});

describe('hashing', () => {
	it('falls back to the refresh secret as pepper', () => {
		expect(harness().service.hash('x')).not.toBe(h.service.hash('x'));
		expect(harness().service.hash('x')).toBe(harness().service.hash('x'));
	});
});

describe('rate limits', () => {
	it('takes one from each scope, and stops at the first that is spent', async () => {
		const scopes = { identifier: 'a@example.test', ip: '1.2.3.4' };
		expect(await h.service.consumeRateLimit('otp_request', scopes)).toEqual({ allowed: true });
		expect(h.rateLimits.take).toHaveBeenCalledTimes(2);
		h.rateLimits.take.mockResolvedValueOnce({ allowed: false, count: 5 });
		expect(await h.service.consumeRateLimit('otp_request', scopes)).toMatchObject({
			allowed: false,
			scope: 'identifier',
		});
		expect(h.rateLimits.take).toHaveBeenCalledTimes(3);
		h.rateLimits.take.mockResolvedValueOnce({ allowed: true, count: 1 });
		h.rateLimits.take.mockResolvedValueOnce({ allowed: false, count: 60 });
		expect(await h.service.consumeRateLimit('otp_request', scopes)).toMatchObject({ allowed: false, scope: 'ip' });
	});

	it('skips the identifier when there is none, or the action has no such budget', async () => {
		await h.service.checkRateLimit('otp_request', { ip: '1.2.3.4' });
		expect(h.rateLimits.peek).toHaveBeenCalledTimes(1);
		h.rateLimits.peek.mockClear();
		await h.service.checkRateLimit('admin_pin_login', { identifier: 'x', ip: '1.2.3.4' });
		expect(h.rateLimits.peek).toHaveBeenCalledTimes(1);
		await h.service.recordRateLimitFailure('otp_request', { ip: '1.2.3.4' });
		await h.service.recordRateLimitFailure('admin_pin_login', { identifier: 'x', ip: '1.2.3.4' });
		expect(h.rateLimits.hit).toHaveBeenCalledTimes(2);
	});

	it('handles an action with no address budget', async () => {
		const policy = (await import('@saha-textile/core-domain')).AUTH_RATE_LIMIT_POLICY;
		const action = Object.keys(policy).find((key) => !policy[key as keyof typeof policy].ip);
		if (action) {
			await h.service.checkRateLimit(action as never, { identifier: 'x', ip: '1.2.3.4' });
			await h.service.recordRateLimitFailure(action as never, { identifier: 'x', ip: '1.2.3.4' });
		}
		const original = policy.otp_request;
		(policy as Record<string, unknown>)['otp_request'] = { ...original, ip: undefined };
		await h.service.checkRateLimit('otp_request', { identifier: 'x', ip: '1.2.3.4' });
		await h.service.recordRateLimitFailure('otp_request', { identifier: 'x', ip: '1.2.3.4' });
		(policy as Record<string, unknown>)['otp_request'] = original;
		expect(h.rateLimits.hit).toHaveBeenCalled();
	});

	it('clears only a budget that exists', async () => {
		await h.service.clearRateLimitIdentifier('admin_pin_login', 'x');
		expect(h.rateLimits.reset).not.toHaveBeenCalled();
		await h.service.clearRateLimitIdentifier('otp_request', 'x');
		expect(h.rateLimits.reset).toHaveBeenCalledTimes(1);
	});
});

describe('what a code costs before it is sent', () => {
	const send = { destination: '+91 98300-12345', ip: '1.2.3.4' };
	const keys = (mock: { mock: { calls: unknown[][] } }) => mock.mock.calls.map((call) => call[0] as string);

	it('counts the address however it is typed, the account that asks, the caller and the shop', async () => {
		const reservation = await h.service.reserveCodeSend({ ...send, accountId: 'cus_1', signUpChannel: 'sms' });
		expect(reservation.decision).toEqual({ allowed: true });
		const taken = keys(h.rateLimits.take);
		expect(taken).toEqual([
			`identifier:otp_request:${h.service.hash('919830012345')}`,
			`identifier:otp_request:${h.service.hash('cus_1')}`,
			expect.stringMatching(/^ip:otp_request:/),
			`shop:signup_code:${h.service.hash('sms')}`,
		]);
		// Given back whole, and only once.
		await reservation.giveBack();
		await reservation.giveBack();
		expect(keys(h.rateLimits.giveBack)).toEqual(taken);
	});

	it('gives back what was taken when a later limit refuses, so nobody uses up another’s address', async () => {
		h.rateLimits.take.mockResolvedValueOnce({ allowed: true, count: 1 });
		h.rateLimits.take.mockResolvedValueOnce({ allowed: false, count: 60 });
		expect((await h.service.reserveCodeSend(send)).decision).toMatchObject({ allowed: false, scope: 'ip' });
		expect(keys(h.rateLimits.giveBack)).toEqual([`identifier:otp_request:${h.service.hash('919830012345')}`]);
	});

	it('refuses a sign-up’s code at the shop’s ceiling', async () => {
		h.rateLimits.take.mockResolvedValueOnce({ allowed: true, count: 1 });
		h.rateLimits.take.mockResolvedValueOnce({ allowed: true, count: 1 });
		h.rateLimits.take.mockResolvedValueOnce({ allowed: false, count: 200 });
		const { decision } = await h.service.reserveCodeSend({ ...send, signUpChannel: 'sms' });
		expect(decision).toMatchObject({ allowed: false, scope: 'shop' });
		expect(h.rateLimits.giveBack).toHaveBeenCalledTimes(2);
	});

	it('takes nothing for a limit the policy does not name', async () => {
		const policy = (await import('@saha-textile/core-domain')).AUTH_RATE_LIMIT_POLICY as Record<string, unknown>;
		const original = policy['otp_request'];
		policy['otp_request'] = { counting: 'attempts' };
		expect((await h.service.reserveCodeSend(send)).decision).toEqual({ allowed: true });
		policy['otp_request'] = original;
		expect(h.rateLimits.take).not.toHaveBeenCalled();
	});
});

describe('passwords', () => {
	it('spends the same effort for an unknown account', async () => {
		expect(await h.service.verifyPassword(null, 'p')).toBe(false);
		h.authPort.verifyPassword.mockRejectedValueOnce(new Error('bad hash'));
		expect(await h.service.verifyPassword({ passwordHash: null } as never, 'p')).toBe(false);
		expect(h.authPort.verifyPassword).toHaveBeenCalledTimes(2);
	});

	it('checks a real hash', async () => {
		expect(await h.service.verifyPassword({ passwordHash: 'h' } as never, 'p')).toBe(true);
		expect(await h.service.hashPassword('p')).toBe('hashed');
	});
});

describe('one-time codes', () => {
	it('stores only a hash and sends the code', async () => {
		await h.service.issueOtp({ identifier: 'a@example.test', purpose: 'login', channel: 'email', userId: 'cus_1' });
		const stored = (h.otps.upsertActive.mock.calls[0] as unknown as [{ codeHash: string; userId: string }])[0];
		const sent = (h.notifications.send.mock.calls[0] as unknown as [{ variables: { code: string } }])[0];
		expect(sent.variables.code).toMatch(/^\d{6}$/);
		expect(stored.codeHash).toBe(h.service.hash(sent.variables.code));
		expect(stored.userId).toBe('cus_1');
	});

	it.each([
		[{ status: 'sent' }, 'sent'],
		// The provider was asked and refused it, or never answered: it may have cost, and may still arrive.
		[{ status: 'failed', providerAsked: true }, 'refused'],
		// No template on the channel, so nobody was asked.
		[{ status: 'failed' }, 'notTried'],
		[{ status: 'suppressed_use_disabled' }, 'notTried'],
	])('says what became of a message: %o', async (result, outcome) => {
		h.notifications.send.mockResolvedValue(result);
		expect(await h.service.issueOtp({ identifier: 'a@example.test', purpose: 'register', channel: 'email' })).toBe(
			outcome,
		);
	});

	it('sends a sign-in code only to an account that may sign in, after answering', async () => {
		const queue = async (state: unknown) => {
			h.customerAuth.findAuthStateByIdentifier.mockResolvedValue(state as never);
			const before = h.customerAuth.findAuthStateByIdentifier.mock.calls.length;
			await h.service.queueSignInCode(' +919830012345 ');
			await vi.waitFor(() =>
				expect(h.customerAuth.findAuthStateByIdentifier.mock.calls.length).toBeGreaterThan(before),
			);
		};
		await queue(null);
		await queue({ id: 'cus_1', status: 'disabled' });
		expect(h.otps.upsertActive).not.toHaveBeenCalled();
		await queue({ id: 'cus_1', status: 'active' });
		await vi.waitFor(() => expect(h.notifications.send).toHaveBeenCalledTimes(1));
		expect(h.notifications.send).toHaveBeenLastCalledWith(
			expect.objectContaining({ channel: 'sms', templateKey: 'otp_login' }),
		);
	});

	/** What became of a sign-in code asked for with `typed`, by an active account that holds `phone`. */
	const signInCode = async (typed: string, phone: string | null) => {
		const asked = harness({ fixedCode: '123456' });
		asked.customerAuth.findAuthStateByIdentifier.mockResolvedValue({ id: 'cus_1', status: 'active' });
		asked.customers.findById.mockResolvedValue({ id: 'cus_1', email: 'a@example.test', phone });
		await asked.service.queueSignInCode(typed);
		await vi.waitFor(() => expect(asked.pendingMessages.rows.size).toBe(0));
		const keptUnder = (asked.otps.upsertActive.mock.calls as unknown as [{ identifier: string }][])[0]?.[0];
		const sent = (asked.notifications.send.mock.calls as unknown as [{ destination: string }][])[0]?.[0];
		return { sentTo: sent?.destination ?? null, keptUnder: keptUnder?.identifier ?? null, asked };
	};

	it('sends a sign-in code to the number as the account holds it, and takes it however that number is typed', async () => {
		const usual = await signInCode('+44 07700 900123', '+447700900123');
		expect(usual.sentTo).toBe('+447700900123');
		const savedAsTyped = await signInCode('+4407700900123', '+4407700900123');
		expect(savedAsTyped.sentTo).toBe('+4407700900123');
		const name = usual.asked.service.hash('+447700900123');
		expect([usual.keptUnder, savedAsTyped.keptUnder]).toEqual([name, name]);
		await savedAsTyped.asked.service.verifyOtp({
			identifier: '+44 7700 900123',
			purpose: 'login',
			code: '123456',
		});
		expect(savedAsTyped.asked.otps.findActive).toHaveBeenLastCalledWith(name, 'login');
		expect((await signInCode('a@example.test', null)).sentTo).toBe('a@example.test');
	});

	it('sends no sign-in code to a number the account left since it was found', async () => {
		expect((await signInCode('+447700900123', '+447700900999')).sentTo).toBeNull();
		expect((await signInCode('+447700900123', null)).sentTo).toBeNull();
	});

	it('counts one phone once, however it is typed', async () => {
		const spellings = ['+447700900123', '+4407700900123', '+44 (0)7700 900-123', '+৪৪ ৭৭০০ ৯০০১২৩'];
		expect(new Set(spellings.map((typed) => h.service.countedName(typed)))).toEqual(new Set(['447700900123']));
		for (const destination of spellings) await h.service.reserveCodeSend({ destination, ip: '1.2.3.4' });
		for (const identifier of spellings)
			await h.service.tryOtp({ identifier, purpose: 'login', code: '111111', ip: '1.2.3.4' });
		const keys = (h.rateLimits.take.mock.calls as unknown as [string][]).map(([key]) => key);
		expect(new Set(keys.filter((key) => key.startsWith('identifier:')))).toEqual(
			new Set(
				['otp_request', 'otp_verify'].map((rule) => `identifier:${rule}:${h.service.hash('447700900123')}`),
			),
		);
		// What can't be read as a number is counted as it was typed, and refused no earlier than one that can.
		expect(h.service.countedName(' +12 ')).toBe('12');
	});

	it('saves the number read, and refuses at its box what is no number', () => {
		expect(h.service.phoneToSave('+44 (0)7700 900-123', 'phone')).toBe('+447700900123');
		const issue = expect.objectContaining({ code: 'phone_number_is_invalid', path: 'newPhone' });
		expect(() => h.service.phoneToSave('+12', 'newPhone')).toThrow(
			expect.objectContaining({ response: expect.objectContaining({ issues: [issue] }) }),
		);
	});

	it('uses the fixed local code and no user', async () => {
		const local = harness({ fixedCode: '123456' });
		await local.service.issueOtp({ identifier: 'a', purpose: 'login', channel: 'email' });
		expect(
			(local.notifications.send.mock.calls[0] as unknown as [{ variables: { code: string } }])[0].variables.code,
		).toBe('123456');
		expect((local.otps.upsertActive.mock.calls[0] as unknown as [{ userId: unknown }])[0].userId).toBeNull();
	});

	const challenge = (overrides: Record<string, unknown> = {}) => ({
		id: 'o1',
		userId: 'cus_1',
		attempts: 0,
		maxAttempts: 2,
		codeHash: harness({ csrfSecret: 'pepper' }).service.hash('111111'),
		...overrides,
	});
	const verify = (code = '111111') => h.service.verifyOtp({ identifier: 'a', purpose: 'login', code });

	it('refuses with no challenge, or too many attempts', async () => {
		expect(await verify()).toBeNull();
		h.otps.findActive.mockResolvedValue(challenge({ attempts: 2 }));
		expect(await verify()).toBeNull();
		h.otps.findActive.mockResolvedValue(challenge());
		h.otps.incrementAttempts.mockResolvedValue(3);
		expect(await verify()).toBeNull();
	});

	it('refuses a wrong code, and a code that lost the race', async () => {
		h.otps.findActive.mockResolvedValue(challenge());
		expect(await verify('222222')).toBeNull();
		h.otps.consume.mockResolvedValue(false);
		expect(await verify()).toBeNull();
		// Spent as the code that was checked, so a newer one sent meanwhile stays unspent.
		expect(h.otps.consume).toHaveBeenLastCalledWith('o1', challenge().codeHash, expect.any(String));
	});

	it('accepts the right code', async () => {
		h.otps.findActive.mockResolvedValue(challenge());
		expect(await verify()).toEqual({ userId: 'cus_1' });
	});

	it('tries a code within the address’s budget: reserved first, given back when it is right', async () => {
		const attempt = (code: string) =>
			h.service.tryOtp({ identifier: 'A@example.test', purpose: 'login', code, ip: '1.2.3.4' });
		h.otps.findActive.mockResolvedValue(challenge());
		expect(await attempt('222222')).toBeNull();
		// The wrong one counts against the caller as well; the address's was reserved.
		expect(h.rateLimits.hit).toHaveBeenCalledExactlyOnceWith(
			expect.stringMatching(/^ip:otp_verify:/),
			expect.any(Number),
			expect.any(String),
		);
		expect(await attempt('111111')).toEqual({ userId: 'cus_1' });
		expect(h.rateLimits.reset).toHaveBeenCalledExactlyOnceWith(
			`identifier:otp_verify:${h.service.hash('a@example.test')}`,
		);
		h.rateLimits.take.mockResolvedValue({ allowed: false, count: 10 });
		h.otps.findActive.mockClear();
		expect(await attempt('111111')).toBeNull();
		expect(h.otps.findActive).not.toHaveBeenCalled();
	});
});

describe('password reset', () => {
	const ok = 'Strong-Pass-123!';
	/** The account is looked up after the request has been answered, so a test waits for the lookup itself. */
	const reset = async (identifier: string) => {
		const before = h.customerAuth.findAuthStateByIdentifier.mock.calls.length;
		await h.service.queuePasswordReset(identifier);
		await vi.waitFor(() => expect(h.customerAuth.findAuthStateByIdentifier).toHaveBeenCalledTimes(before + 1));
	};

	/** The link of this token is on record. */
	const sent = () => h.resets.findByHash.mockResolvedValue({ id: 'prt_1' });

	it('starts only for an active account with an email', async () => {
		await reset('a');
		h.customerAuth.findAuthStateByIdentifier.mockResolvedValue({ status: 'disabled', email: 'a@example.test' });
		await reset('a');
		h.customerAuth.findAuthStateByIdentifier.mockResolvedValue({ status: 'active', email: null });
		await reset('a');
		expect(h.resets.create).not.toHaveBeenCalled();
		h.customerAuth.findAuthStateByIdentifier.mockResolvedValue({
			id: 'cus_1',
			status: 'active',
			email: 'A@Example.test',
		});
		await reset(' a ');
		await vi.waitFor(() => expect(h.notifications.send).toHaveBeenCalledTimes(1));
		expect(h.resets.create).toHaveBeenCalledTimes(1);
		// The code sends the whole link on this deployment's shop (owner, 23 Dec 2026), and the token alone for the
		// MSG91 version that still builds the link itself.
		const sent = (h.notifications.send.mock.calls[0] as unknown as [{ variables: Record<string, string> }])[0];
		expect(sent.variables.reset_url).toBe(`https://shop.test/auth/update-password?token=${sent.variables.token}`);
		expect(sent.variables.token).toMatch(/^[0-9a-f]{64}$/);
	});

	it('refuses a token it cannot use', async () => {
		// One nobody sent costs no password hash.
		expect(await h.service.completePasswordReset('unknown', ok, 'storefront')).toBeNull();
		expect(h.authPort.hashPassword).not.toHaveBeenCalled();
		sent();
		expect(await h.service.completePasswordReset('t', ok, 'storefront')).toBeNull();
		h.resets.consume.mockResolvedValue({ userId: 'cus_1', audience: 'storefront' });
		expect(await h.service.completePasswordReset('t', ok, 'admin')).toBeNull();
		expect(h.sessions.revokeAllForUser).not.toHaveBeenCalled();
	});

	it('sets the password for the right kind of account, ends its sessions and holds back a staff PIN', async () => {
		const at = expect.any(String);
		sent();
		h.resets.consume.mockResolvedValue({ userId: 'cus_1', audience: 'storefront' });
		await h.service.completePasswordReset('t', ok, 'storefront');
		expect(h.customerAuth.setPasswordHash).toHaveBeenCalledExactlyOnceWith('cus_1', 'hashed');
		expect(h.adminAuth.setPinRevalidationRequired).not.toHaveBeenCalled();
		h.resets.consume.mockResolvedValue({ userId: 'adm_1', audience: 'admin' });
		await h.service.completePasswordReset('t', ok, 'admin');
		expect(h.adminAuth.setPasswordHash).toHaveBeenCalledExactlyOnceWith('adm_1', 'hashed', STEP);
		expect(h.adminAuth.setPinRevalidationRequired).toHaveBeenCalledExactlyOnceWith('adm_1', at);
		expect(h.sessions.revokeAllForUser.mock.calls).toEqual([
			['cus_1', 'password_changed', at],
			['adm_1', 'password_changed', at],
		]);
	});

	it.each(['storefront', 'admin'] as const)(
		'sets no %s password from a link sent to an address left since',
		async (audience) => {
			const accounts = audience === 'admin' ? h.adminAuth : h.customerAuth;
			sent();
			h.resets.consume.mockResolvedValue({ userId: 'u_1', audience, sentTo: 'old@example.test' });
			for (const holder of [null, { email: null }, { email: 'new@example.test' }]) {
				accounts.findAuthStateById.mockResolvedValue(holder);
				expect(await h.service.completePasswordReset('t', ok, audience)).toBeNull();
			}
			expect(accounts.setPasswordHash).not.toHaveBeenCalled();
			accounts.findAuthStateById.mockResolvedValue({ email: 'Old@example.test' });
			expect(await h.service.completePasswordReset('t', ok, audience)).toEqual({ userId: 'u_1' });
		},
	);
});

describe('activation', () => {
	const ok = 'Strong-Pass-123!';
	const token = () => {
		h.resets.findByHash.mockResolvedValue({ id: 'prt_1' });
		h.resets.consume.mockResolvedValue({ userId: 'cus_1', audience: 'storefront' });
	};

	it('refuses a bad token, and an account that is missing, deleted, switched off or locked', async () => {
		expect(await h.service.activateCustomer('t', ok)).toBeNull();
		token();
		expect(await h.service.activateCustomer('t', ok)).toBeNull();
		for (const status of ['deleted', 'disabled', 'locked']) {
			h.customerAuth.findAuthStateById.mockResolvedValue({ status, email: 'a@example.test' });
			expect(await h.service.activateCustomer('t', ok)).toBeNull();
		}
		expect(h.customerAuth.activatePending).not.toHaveBeenCalled();
		expect(h.customerAuth.markEmailVerified).not.toHaveBeenCalled();
	});

	it('activates a pending account and verifies its email', async () => {
		token();
		h.customerAuth.findAuthStateById.mockResolvedValue({ status: 'pending', email: 'A@Example.test' });
		expect(await h.service.activateCustomer('t', ok)).toEqual({ userId: 'cus_1' });
		expect(h.customerAuth.activatePending).toHaveBeenCalledWith('cus_1', expect.any(String));
		expect(h.customerAuth.markEmailVerified).toHaveBeenCalledWith('cus_1', 'a@example.test');
	});

	it('leaves an active account as it is, and skips a missing email', async () => {
		token();
		h.customerAuth.findAuthStateById.mockResolvedValue({ status: 'active', email: null });
		await h.service.activateCustomer('t', ok);
		expect(h.customerAuth.activatePending).not.toHaveBeenCalled();
		expect(h.customerAuth.markEmailVerified).not.toHaveBeenCalled();
	});
});

describe('email verification', () => {
	it('sends a link', async () => {
		await h.service.issueEmailVerification('cus_1', 'A@Example.test');
		expect(
			(h.verifications.create.mock.calls[0] as unknown as [{ emailNormalized: string }])[0].emailNormalized,
		).toBe('a@example.test');
		expect(h.notifications.send).toHaveBeenCalledTimes(1);
		const sent = (h.notifications.send.mock.calls[0] as unknown as [{ variables: Record<string, string> }])[0];
		expect(sent.variables.verify_url).toBe(`https://shop.test/auth/verify-email?token=${sent.variables.token}`);
	});

	it('names the admin or the shop page on this deployment', () => {
		expect(h.service.accountLink('admin', '/auth/accept-invite', 'a b')).toBe(
			'https://admin.test/auth/accept-invite?token=a%20b',
		);
		expect(h.service.accountLink('storefront', '/auth/activate', 't')).toBe(
			'https://shop.test/auth/activate?token=t',
		);
	});

	it('refuses a bad token and an admin token', async () => {
		expect(await h.service.completeEmailVerification('t')).toBe('used');
		h.verifications.consume.mockResolvedValue({ userId: 'adm_1', emailNormalized: 'a@example.test' });
		expect(await h.service.completeEmailVerification('t')).toBe('not_held');
		expect(h.customerAuth.markEmailVerified).not.toHaveBeenCalled();
	});

	it('marks a customer verified, only while the account holds the address the link went to', async () => {
		h.verifications.consume.mockResolvedValue({ userId: 'cus_1', emailNormalized: 'a@example.test' });
		expect(await h.service.completeEmailVerification('t')).toBe('verified');
		expect(h.customerAuth.markEmailVerified).toHaveBeenLastCalledWith('cus_1', 'a@example.test');
		h.customerAuth.markEmailVerified.mockResolvedValue(false);
		expect(await h.service.completeEmailVerification('t')).toBe('not_held');
	});
});

describe('admin PIN', () => {
	const user = (overrides: Record<string, unknown> = {}) =>
		({ id: 'adm_1', pinHash: 'h', pinLockedUntil: null, pinRevalidationRequiredAt: null, ...overrides }) as never;

	it('explains why a PIN cannot be used', async () => {
		expect(await h.service.verifyAdminPin(user({ pinRevalidationRequiredAt: 'x' }), '1')).toBe(
			'revalidation_required',
		);
		// The store reserves no attempt while PIN use is locked; the right PIN then opens nothing.
		h.adminAuth.reservePinAttempt.mockResolvedValue(null);
		expect(await h.service.verifyAdminPin(user(), '1')).toBe('locked');
		h.adminAuth.reservePinAttempt.mockClear();
		expect(await h.service.verifyAdminPin(user({ pinHash: null }), '1')).toBe('invalid');
		expect(await h.service.verifyAdminPin(null, '1')).toBe('invalid');
		expect(await h.service.verifyAdminPin(user(), '1', false)).toBe('invalid');
		expect(h.adminAuth.reservePinAttempt).not.toHaveBeenCalled();
	});

	it('clears the count on a right PIN', async () => {
		expect(await h.service.verifyAdminPin(user(), '1')).toBe('ok');
		expect(h.adminAuth.clearPinLock).toHaveBeenCalledWith('adm_1');
	});

	it('counts a wrong PIN and locks at the limit', async () => {
		h.authPort.verifyPassword.mockResolvedValue(false);
		expect(await h.service.verifyAdminPin(user(), '1')).toBe('invalid');
		h.adminAuth.reservePinAttempt.mockResolvedValue(5);
		expect(await h.service.verifyAdminPin(user(), '1')).toBe('locked');
		expect(h.adminAuth.clearPinLock).not.toHaveBeenCalled();
	});

	it('counts a browser the person has signed in on by itself, with a lock of its own', async () => {
		expect(await h.service.verifyAdminPin(user(), '1', true, 'dev_1')).toBe('ok');
		// Its count and its lock are cleared; the shared count is neither read nor cleared.
		expect(h.rateLimits.reset).toHaveBeenCalledTimes(2);
		h.authPort.verifyPassword.mockResolvedValue(false);
		expect(await h.service.verifyAdminPin(user(), '1', true, 'dev_1')).toBe('invalid');
		h.rateLimits.take.mockClear();
		h.rateLimits.take.mockResolvedValueOnce({ allowed: true, count: 5 });
		expect(await h.service.verifyAdminPin(user(), '1', true, 'dev_1')).toBe('locked');
		// The fifth try, and the lock it starts.
		expect(h.rateLimits.take).toHaveBeenCalledTimes(2);
		h.rateLimits.peek.mockResolvedValue(1);
		h.authPort.verifyPassword.mockResolvedValue(true);
		expect(await h.service.verifyAdminPin(user(), '1', true, 'dev_1')).toBe('locked');
		expect(h.rateLimits.take).toHaveBeenCalledTimes(2);
		expect(h.adminAuth.reservePinAttempt).not.toHaveBeenCalled();
		expect(h.adminAuth.clearPinLock).not.toHaveBeenCalled();
	});
});

describe('lookups', () => {
	it('normalises what it looks up', async () => {
		expect(await h.service.findAuthUserByEmail(' A@Example.test ')).toBe('by-email');
		expect(h.customerAuth.findAuthStateByEmail).toHaveBeenCalledWith('a@example.test');
		await h.service.findCustomerByIdentifier(' +91 ');
		expect(h.customerAuth.findAuthStateByIdentifier).toHaveBeenCalledWith('+91', '+91');
		await h.service.findCustomerByIdentifier(' +44 07700 900123 ');
		expect(h.customerAuth.findAuthStateByIdentifier).toHaveBeenLastCalledWith('+447700900123', '+44 07700 900123');
		await h.service.findCustomerByIdentifier(' A@Example.test ');
		expect(h.customerAuth.findAuthStateByIdentifier).toHaveBeenLastCalledWith('a@example.test', 'A@Example.test');
		await h.service.findAuthUserByIdentifier(' Admin ');
		expect(h.adminAuth.findAuthStateByIdentifier).toHaveBeenCalledWith('admin');
	});

	it('reads the right population by id', async () => {
		expect(await h.service.findAuthUserById('adm_1')).toBe('admin-state');
		await h.service.findAuthUserById('cus_1');
		expect(h.customerAuth.findAuthStateById).toHaveBeenCalledWith('cus_1');
		expect(await h.service.publicUser('adm_1')).toEqual({ id: 'adm_1' });
		expect(((await h.service.publicUser('cus_1')) as { id: string }).id).toBe('cus_1');
	});

	it('refuses an account that is gone', async () => {
		h.customers.findById.mockResolvedValue(null);
		await expect(h.service.publicCustomer('x')).rejects.toBeInstanceOf(UnauthorizedException);
		h.adminUsers.findById.mockResolvedValue(null);
		await expect(h.service.publicAdminUser('x')).rejects.toBeInstanceOf(UnauthorizedException);
	});

	it('exposes its repositories', () => {
		expect(h.service.customerRepository).toBe(h.customers);
		expect(h.service.customerAuthRepository).toBe(h.customerAuth);
		expect(h.service.adminAuthRepository).toBe(h.adminAuth);
		expect(h.service.adminUserRepository).toBe(h.adminUsers);
	});
});

describe('step-up', () => {
	it('uses a password when one is set', async () => {
		h.customerAuth.findAuthStateById.mockResolvedValue({ passwordHash: 'h' });
		await expect(h.service.assertStepUp('cus_1', {})).rejects.toBeInstanceOf(HttpException);
		await expect(h.service.assertStepUp('cus_1', { password: 'p' })).resolves.toBeUndefined();
		h.authPort.verifyPassword.mockResolvedValue(false);
		await expect(h.service.assertStepUp('cus_1', { password: 'p' })).rejects.toBeInstanceOf(HttpException);
	});

	it('uses a code otherwise, trying each channel', async () => {
		await expect(h.service.assertStepUp('cus_1', {})).rejects.toBeInstanceOf(HttpException);
		await expect(h.service.assertStepUp('cus_1', { otpCode: '1' })).rejects.toBeInstanceOf(HttpException);
		expect(h.otps.findActive).toHaveBeenCalledTimes(2);
		h.customers.findById.mockResolvedValue({ email: null, phone: '+91' });
		const sentFor = (userId: string | null) => ({
			id: 'o',
			userId,
			attempts: 0,
			maxAttempts: 2,
			codeHash: h.service.hash('1'),
		});
		// A code sent for the number's last holder is not this account's proof.
		h.otps.findActive.mockResolvedValue(sentFor('cus_2'));
		await expect(h.service.assertStepUp('cus_1', { otpCode: '1' })).rejects.toBeInstanceOf(HttpException);
		h.otps.findActive.mockResolvedValue(sentFor('cus_1'));
		await expect(h.service.assertStepUp('cus_1', { otpCode: '1' })).resolves.toBeUndefined();
	});

	it('takes a try before the password is looked at, records a wrong one, and gives them back for a right one', async () => {
		h.customerAuth.findAuthStateById.mockResolvedValue({ passwordHash: 'h' });
		// Nothing offered: this is how the screen learns what to ask for, so nothing is counted.
		await expect(h.service.assertStepUp('cus_1', {})).rejects.toBeInstanceOf(HttpException);
		expect(h.rateLimits.take).not.toHaveBeenCalled();
		expect(h.audit.append).not.toHaveBeenCalled();
		h.authPort.verifyPassword.mockResolvedValueOnce(false);
		await expect(h.service.assertStepUp('cus_1', { password: 'guess-1' })).rejects.toBeInstanceOf(HttpException);
		expect(h.rateLimits.take).toHaveBeenCalledTimes(1);
		expect(h.rateLimits.reset).not.toHaveBeenCalled();
		expect(h.audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'customer.step_up.refused',
				entityId: 'cus_1',
				metadata: { reason: 'wrong_password' },
			}),
		);
		expect(JSON.stringify(h.audit.append.mock.calls)).not.toContain('guess-1');
		await h.service.assertStepUp('cus_1', { password: 'p' });
		expect(h.rateLimits.reset).toHaveBeenCalledTimes(1);
	});

	it('looks at nothing once the tries are spent, and writes one row for the window', async () => {
		h.customerAuth.findAuthStateById.mockResolvedValue({ passwordHash: 'h' });
		const spent = { allowed: false, count: 10 };
		// Each refused try asks twice: for a try, and whether it is the window's first refusal.
		h.rateLimits.take
			.mockResolvedValueOnce(spent)
			.mockResolvedValueOnce({ allowed: true, count: 1 })
			.mockResolvedValue(spent);
		for (let i = 0; i < 3; i += 1) {
			const refused = await h.service
				.assertStepUp('cus_1', { password: 'p' })
				.catch((caught: unknown) => caught as HttpException);
			expect((refused as HttpException).getStatus()).toBe(429);
		}
		expect(h.authPort.verifyPassword).not.toHaveBeenCalled();
		expect(h.audit.append).toHaveBeenCalledTimes(1);
	});
});

describe('the secret a message carries', () => {
	it('is the same on every copy, and is found again after a planned key change', () => {
		const before = harness({ csrfSecret: 'old key' }).service.messageSecrets('inv_1');
		expect(before).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
		expect(harness({ csrfSecret: 'old key' }).service.messageSecrets('inv_1')).toEqual(before);
		expect(harness({ csrfSecret: 'old key' }).service.messageSecrets('inv_2')).not.toEqual(before);
		const after = harness({ csrfSecret: 'new key', csrfSecretPrevious: 'old key' }).service.messageSecrets('inv_1');
		expect([after.length, after[1]]).toEqual([2, before[0]]);
		expect(after[0]).not.toBe(before[0]);
	});
});
