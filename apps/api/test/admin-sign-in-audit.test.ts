import { HttpException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { AccessService } from '../src/access/access.service';
import { AdminAuthController } from '../src/auth/admin-auth.controller';
import { AuthModule } from '../src/auth/auth.module';
import { SignInAuditService } from '../src/auth/sign-in-audit';

/**
 * Brief 26 N10: every admin sign-in, failure, lock-out and sign-out recorded with the browser and the address, the
 * reason a failure failed, and the person when known; and nothing breaks without the record.
 */

const user = { id: 'adm_1', role: 'admin', status: 'active', tokenVersion: 1, permissionsVersion: 1 };
const session = { audience: 'admin', expiresAt: 'e', absoluteExpiresAt: 'a' };

const harness = (withAudit = true) => {
	const auth = {
		checkRateLimit: vi.fn(async () => ({ allowed: true }) as unknown),
		recordRateLimitFailure: vi.fn(async () => {}),
		clearRateLimitIdentifier: vi.fn(async () => {}),
		findAuthUserByIdentifier: vi.fn(async () => user as unknown),
		verifyPassword: vi.fn(async () => true),
		verifyAdminPin: vi.fn(async () => 'ok' as string),
		adminAuthRepository: { recordSuccessfulLogin: vi.fn(async () => {}) },
		publicAdminUser: vi.fn(async () => ({ id: 'adm_1' })),
	};
	const sessions = {
		establish: vi.fn(async () => ({ session })),
		revoke: vi.fn(async () => 'adm_1' as string | null),
	};
	const signIns = { record: vi.fn(async () => {}) };
	const controller = new AdminAuthController(
		auth as never,
		sessions as never,
		{} as never,
		{} as never,
		new AccessService(
			{} as never,
			{} as never,
			{ listLiveForUser: async () => [] } as never,
			{} as never,
			{} as never,
		),
		{} as never,
		{ withTransaction: async (work: (context: object) => unknown) => work({}) } as never,
		{ append: async () => ({}) } as never,
		withAudit ? (signIns as never) : null,
	);
	return { controller, auth, sessions, signIns };
};

const request = { ip: '1.2.3.4', headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/131' } } as never;
const reply = () => ({ setCookie: vi.fn(), header: vi.fn() }) as never;
const login = { identifier: 'owner@saha-textile.test', password: 'secret-password' };
const pin = { identifier: 'owner@saha-textile.test', pin: '482913' };
const seen = { userAgent: 'Mozilla/5.0 (Macintosh) Chrome/131', ip: '1.2.3.4' };

describe('password sign-in records', () => {
	it('records a lock-out with no person, whether the address or the login was limited', async () => {
		const h = harness();
		h.auth.checkRateLimit.mockResolvedValueOnce({ allowed: false, scope: 'ip', retryAfterSeconds: 60 });
		await expect(h.controller.login(login as never, request, reply())).rejects.toBeInstanceOf(HttpException);
		h.auth.checkRateLimit.mockResolvedValueOnce({ allowed: false, scope: 'identifier', retryAfterSeconds: 60 });
		await expect(h.controller.login(login as never, request, reply())).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		expect(h.signIns.record.mock.calls).toEqual([
			['locked', { userId: null, method: 'password', reason: 'too_many_attempts', ...seen }],
			['locked', { userId: null, method: 'password', reason: 'too_many_attempts', ...seen }],
		]);
	});

	it('records why a sign-in failed: no such login, a wrong password, or an account switched off', async () => {
		const h = harness();
		h.auth.findAuthUserByIdentifier.mockResolvedValueOnce(null);
		h.auth.verifyPassword.mockResolvedValueOnce(false);
		await expect(h.controller.login(login as never, request, reply())).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		h.auth.verifyPassword.mockResolvedValueOnce(false);
		await expect(h.controller.login(login as never, request, reply())).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		h.auth.findAuthUserByIdentifier.mockResolvedValueOnce({ ...user, status: 'disabled' });
		await expect(h.controller.login(login as never, request, reply())).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		expect(h.signIns.record.mock.calls).toEqual([
			['failed', { userId: null, method: 'password', reason: 'no_such_login', ...seen }],
			['failed', { userId: 'adm_1', method: 'password', reason: 'wrong_password', ...seen }],
			['failed', { userId: 'adm_1', method: 'password', reason: 'account_off', ...seen }],
		]);
		expect(h.auth.recordRateLimitFailure).toHaveBeenCalledTimes(3);
	});

	it('records a sign-in by password, with no reason, before the session opens', async () => {
		const h = harness();
		await h.controller.login(login as never, request, reply());
		expect(h.signIns.record.mock.calls).toEqual([['success', { userId: 'adm_1', method: 'password', ...seen }]]);
		expect(h.signIns.record.mock.invocationCallOrder[0]).toBeLessThan(
			h.sessions.establish.mock.invocationCallOrder[0] as number,
		);
	});
});

describe('PIN sign-in records', () => {
	it('records a suspended PIN, a locked PIN and a wrong PIN as the person’s', async () => {
		const h = harness();
		for (const outcome of ['revalidation_required', 'locked', 'wrong']) {
			h.auth.verifyAdminPin.mockResolvedValueOnce(outcome);
			await expect(h.controller.pinLogin(pin as never, request, reply())).rejects.toBeInstanceOf(
				UnauthorizedException,
			);
		}
		expect(h.signIns.record.mock.calls).toEqual([
			['failed', { userId: 'adm_1', method: 'pin', reason: 'pin_suspended', ...seen }],
			['locked', { userId: 'adm_1', method: 'pin', reason: 'pin_locked', ...seen }],
			['failed', { userId: 'adm_1', method: 'pin', reason: 'wrong_pin', ...seen }],
		]);
		// Only a wrong PIN is a fresh guess the address bucket counts.
		expect(h.auth.recordRateLimitFailure).toHaveBeenCalledTimes(1);
	});

	it('records a sign-in by PIN', async () => {
		const h = harness();
		await h.controller.pinLogin(pin as never, request, reply());
		expect(h.signIns.record.mock.calls).toEqual([['success', { userId: 'adm_1', method: 'pin', ...seen }]]);
	});

	it('records an unknown or switched-off login, and an address over its limit, by PIN too', async () => {
		const h = harness();
		h.auth.findAuthUserByIdentifier.mockResolvedValueOnce(null);
		await expect(h.controller.pinLogin(pin as never, request, reply())).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		h.auth.findAuthUserByIdentifier.mockResolvedValueOnce({ ...user, status: 'disabled' });
		await expect(h.controller.pinLogin(pin as never, request, reply())).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		h.auth.checkRateLimit.mockResolvedValueOnce({ allowed: false, scope: 'ip', retryAfterSeconds: 60 });
		await expect(h.controller.pinLogin(pin as never, request, reply())).rejects.toBeInstanceOf(HttpException);
		// Brief 26 N10: PIN sign-ins leave the same trace as password ones.
		expect(h.signIns.record.mock.calls).toEqual([
			['failed', { userId: null, method: 'pin', reason: 'no_such_login', ...seen }],
			['failed', { userId: user.id, method: 'pin', reason: 'account_off', ...seen }],
			['locked', { userId: null, method: 'pin', reason: 'too_many_attempts', ...seen }],
		]);
	});
});

describe('sign-out records', () => {
	it('records a sign-out as the person whose session ended, or nobody when it is not known', async () => {
		const h = harness();
		await h.controller.logout(request, reply());
		h.sessions.revoke.mockResolvedValueOnce(null);
		await h.controller.logout(request, reply());
		expect(h.signIns.record.mock.calls).toEqual([
			['signout', { userId: 'adm_1', method: null, ...seen }],
			['signout', { userId: null, method: null, ...seen }],
		]);
		expect(h.sessions.revoke).toHaveBeenCalledWith(request, expect.anything(), 'logout');
	});

	it('passes on no browser or address when the request has none', async () => {
		const h = harness();
		await h.controller.logout({ headers: {} } as never, reply());
		expect(h.signIns.record).toHaveBeenCalledWith('signout', {
			userId: 'adm_1',
			method: null,
			userAgent: undefined,
			ip: undefined,
		});
	});
});

describe('without sign-in records', () => {
	it('signs in, fails, locks out and signs out as before', async () => {
		const h = harness(false);
		await expect(h.controller.login(login as never, request, reply())).resolves.toMatchObject({
			user: { id: 'adm_1' },
		});
		await expect(h.controller.pinLogin(pin as never, request, reply())).resolves.toMatchObject({
			user: { id: 'adm_1' },
		});
		h.auth.verifyPassword.mockResolvedValueOnce(false);
		await expect(h.controller.login(login as never, request, reply())).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		h.auth.verifyAdminPin.mockResolvedValueOnce('locked');
		await expect(h.controller.pinLogin(pin as never, request, reply())).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		await expect(h.controller.logout(request, reply())).resolves.toBeUndefined();
		expect(h.signIns.record).not.toHaveBeenCalled();
	});

	it('is provided by the auth module', () => {
		const providers = Reflect.getMetadata('providers', AuthModule) as unknown[];
		expect(providers).toContain(SignInAuditService);
	});
});
