import { HttpException, UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AccessService } from '../src/access/access.service';
import { STAFF_NAMES_TOPIC } from '../src/common/change-topics';
import { PurchasingSupport } from '../src/purchasing/purchasing-support';
import { AdminAuthController } from '../src/auth/admin-auth.controller';
import { rememberDevice } from '../src/auth/known-device';
import { loadConfig } from '../src/config/app-config';
import { clusterHarness } from './cluster-harness';

const config = loadConfig({ JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32) });
const principal = { userId: 'adm_1', sessionId: 's1' } as never;
const session = { audience: 'admin', expiresAt: 'e', absoluteExpiresAt: 'a', userId: 'adm_1' };
const user = {
	id: 'adm_1',
	role: 'admin',
	status: 'active',
	tokenVersion: 1,
	permissionsVersion: 1,
	displayName: 'Old',
};

const harness = () => {
	const adminRepo = {
		recordSuccessfulLogin: vi.fn(async () => {}),
		findAuthStateById: vi.fn(async () => user as unknown),
		findStanding: vi.fn(async () => user as unknown),
	};
	const auth = {
		checkRateLimit: vi.fn(async () => ({ allowed: true }) as unknown),
		consumeRateLimit: vi.fn(async () => ({ allowed: true }) as unknown),
		recordRateLimitFailure: vi.fn(async () => {}),
		clearRateLimitIdentifier: vi.fn(async () => {}),
		reserveRateLimitAttempt: vi.fn(async (_action: string, _identifier: string) => true),
		firstRefusalOf: vi.fn(async () => true),
		clearDevicePinTries: vi.fn(async () => {}),
		findAuthUserByIdentifier: vi.fn(async () => user as unknown),
		verifyPassword: vi.fn(async () => true),
		verifyAdminPin: vi.fn(async () => 'ok' as string),
		adminAuthRepository: adminRepo,
		adminUserRepository: {
			// The two profile fields only, over the record as it is.
			setProfile: vi.fn(
				async (id: string, change: object) =>
					({ id, status: 'active', displayName: 'Old', phone: '1', ...change }) as unknown,
			),
		},
		publicAdminUser: vi.fn(async () => ({ id: 'adm_1' })),
		queueAdminPasswordReset: vi.fn(),
		canSend: vi.fn(async () => true),
		completePasswordReset: vi.fn(async () => ({ userId: 'adm_1' }) as unknown),
	};
	const sessions = {
		issueCsrfToken: vi.fn(async () => 'token'),
		establish: vi.fn(async (input: { alongside?: () => Promise<void> }) => {
			await input.alongside?.();
			return { session };
		}),
		refresh: vi.fn(async () => ({ session })),
		revoke: vi.fn(async () => {}),
		revokeAllForUser: vi.fn(async () => {}),
		clearCookies: vi.fn(),
		findLiveById: vi.fn(async () => ({ expiresAt: 'live-e', absoluteExpiresAt: 'live-a' }) as unknown),
		listOwnSessions: vi.fn(async () => ({ items: [] })),
		revokeOwnSession: vi.fn(async () => ({ wasCurrent: false })),
		revokeOtherSessions: vi.fn(async () => 1),
		lockAdminSession: vi.fn(async () => {}),
		unlockAdminSession: vi.fn(async () => {}),
		markAdminActive: vi.fn(async () => {}),
	};
	const invites = {
		create: vi.fn(async () => ({
			id: 'i',
			emailNormalized: 'a@example.test',
			role: 'staff',
			expiresAt: 'x',
			tokenHash: 'secret',
			emailStatus: 'failed',
		})),
		// The service's own view, which never carries the token (admin-invite.test.ts).
		listPending: vi.fn(async () => [{ id: 'i', emailNormalized: 'a@example.test', role: 'staff', expiresAt: 'x' }]),
		revoke: vi.fn(async () => {}),
		resend: vi.fn(
			async () =>
				({
					id: 'i2',
					emailNormalized: 'a@example.test',
					expiresAt: 'y',
					tokenHash: 'secret',
					emailStatus: 'waiting',
				}) as unknown,
		),
		accept: vi.fn(async () => ({ id: 'adm_2', role: 'staff' })),
	};
	const security = {
		setPin: vi.fn(async () => {}),
		settings: vi.fn(async () => 'settings'),
		removePin: vi.fn(async () => {}),
		changePassword: vi.fn(async () => {}),
	};
	const roles = { listAll: vi.fn(async () => [] as unknown[]) };
	const audit = { append: vi.fn(async (_row: unknown) => ({})) };
	const assignments = { listActiveForUser: vi.fn(async () => [] as unknown[]) };
	const controller = new AdminAuthController(
		auth as never,
		sessions as never,
		invites as never,
		security as never,
		new AccessService(
			roles as never,
			assignments as never,
			{ listLiveForUser: async () => [] } as never,
			{} as never,
			{} as never,
		),
		config,
		{ withTransaction: async (work: (context: object) => unknown) => work({}) } as never,
		audit as never,
	);
	return { controller, auth, adminRepo, sessions, invites, security, roles, assignments, audit };
};

const request = (id: unknown = 'req-1', cookies: Record<string, string> = {}) =>
	({ ip: '1.2.3.4', id, headers: {}, cookies }) as never;
/** The cookie a browser holds after a real sign-in as the person, and its own id in it. */
const signedInBefore = (as = 'adm_1') => {
	const setCookie = vi.fn();
	rememberDevice(request(), { setCookie } as never, config, as);
	const [name, value] = setCookie.mock.calls[0] as [string, string];
	return { name, cookies: { [name]: value }, device: value.split('.')[1] as string };
};
const reply = () => ({ setCookie: vi.fn(), header: vi.fn() }) as never;
const statusOf = async (work: Promise<unknown>) =>
	((await work.catch((caught: unknown) => caught)) as HttpException).getStatus();

let h: ReturnType<typeof harness>;

beforeEach(() => {
	h = harness();
});

describe('needs a session', () => {
	it('refuses every signed-in route without one', async () => {
		const calls: Array<() => unknown> = [
			() => h.controller.setPin({} as never, undefined, request()),
			() => h.controller.securitySettings(undefined),
			() => h.controller.removePin({} as never, undefined, request()),
			() => h.controller.changePassword({} as never, undefined, request(), reply()),
			() => h.controller.me(undefined),
			() => h.controller.updateProfile(undefined, {} as never),
			() => h.controller.listSessions(undefined),
			() => h.controller.revokeSession('s', undefined, reply()),
			() => h.controller.revokeOtherSessions(undefined),
			() => h.controller.createInvite({} as never, undefined, request()),
			() => h.controller.revokeInvite('i', undefined, request()),
			() => h.controller.resendInvite('i', undefined, request()),
			() => h.controller.resume({} as never, undefined, request(), reply()),
		];
		for (const call of calls) {
			await expect(Promise.resolve().then(call)).rejects.toBeInstanceOf(UnauthorizedException);
		}
	});
});

describe('password login', () => {
	const body = { identifier: 'Admin@Example.test', password: 'p' } as never;

	it('issues the CSRF token', async () => {
		expect(await h.controller.issueCsrfToken(request(), reply())).toEqual({ csrfToken: 'token' });
	});

	it('states a network limit and hides an account limit', async () => {
		h.auth.checkRateLimit.mockResolvedValueOnce({ allowed: false, scope: 'ip', retryAfterSeconds: 3 });
		expect(await statusOf(h.controller.login(body, request(), reply()))).toBe(429);
		// The right password, but every try is spent: the answer of a wrong one.
		h.auth.reserveRateLimitAttempt.mockResolvedValueOnce(false);
		expect(await statusOf(h.controller.login(body, request(), reply()))).toBe(401);
		expect(h.sessions.establish).not.toHaveBeenCalled();
	});

	it('counts a browser the person has signed in on apart from everybody else', async () => {
		const { cookies, device } = signedInBefore();
		// Others behind the same network used its limit up; this browser is not kept out by them.
		h.auth.checkRateLimit.mockResolvedValueOnce({ allowed: false, scope: 'ip', retryAfterSeconds: 3 });
		await h.controller.login(body, request('req-1', cookies), reply());
		expect(h.auth.reserveRateLimitAttempt.mock.calls).toEqual([['admin_known_device', `adm_1:${device}`]]);
		expect(h.auth.clearRateLimitIdentifier.mock.calls).toEqual([['admin_known_device', `adm_1:${device}`]]);
		expect(h.auth.clearDevicePinTries).toHaveBeenCalledWith('adm_1', device);
	});

	it('counts a browser somebody else signed in on, or a made-up mark, with the strangers', async () => {
		const { name, cookies, device } = signedInBefore('adm_2');
		await h.controller.login(body, request('req-1', cookies), reply());
		const forged = { [name]: `adm_1.${device}.made-up` };
		await h.controller.login(body, request('req-1', forged), reply());
		expect(h.auth.reserveRateLimitAttempt.mock.calls).toEqual([
			['admin_login', 'adm_1'],
			['admin_login', 'adm_1'],
		]);
		h.auth.checkRateLimit.mockResolvedValue({ allowed: false, scope: 'ip', retryAfterSeconds: 3 });
		expect(await statusOf(h.controller.login(body, request('req-1', cookies), reply()))).toBe(429);
		expect(await statusOf(h.controller.login(body, request('req-1', forged), reply()))).toBe(429);
	});

	it.each([
		['an unknown person', { found: null, valid: false }],
		['a wrong password', { found: user, valid: false }],
		['a disabled account', { found: { ...user, status: 'disabled' }, valid: true }],
	])('gives one answer for %s', async (_label, { found, valid }) => {
		h.auth.findAuthUserByIdentifier.mockResolvedValue(found);
		h.auth.verifyPassword.mockResolvedValue(valid);
		expect(await statusOf(h.controller.login(body, request(), reply()))).toBe(401);
		// Counted per account, or under the name typed when no account answers to it.
		expect(h.auth.reserveRateLimitAttempt).toHaveBeenCalledWith(
			'admin_login',
			found ? 'adm_1' : 'admin@example.test',
		);
		expect(h.auth.recordRateLimitFailure).toHaveBeenCalledWith('admin_login', { ip: '1.2.3.4' });
	});

	it('opens an admin session and clears the budget', async () => {
		const result = await h.controller.login(body, request(), reply());
		expect(result.session).toEqual({ audience: 'admin', expiresAt: 'e', refreshExpiresAt: 'a' });
		expect(h.auth.clearRateLimitIdentifier).toHaveBeenCalledWith('admin_login', 'adm_1');
		expect(h.adminRepo.recordSuccessfulLogin).toHaveBeenCalledWith('adm_1', expect.any(String), 'password');
		expect(h.sessions.establish).toHaveBeenCalledWith(
			expect.objectContaining({ audience: 'admin', persistent: true }),
		);
	});
});

describe('PIN login', () => {
	const body = { identifier: 'a', pin: '123456' } as never;

	it('answers 429 past the address ceiling', async () => {
		h.auth.checkRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 1 });
		expect(await statusOf(h.controller.pinLogin(body, request(), reply()))).toBe(429);
	});

	it('refuses a stranger or a disabled account', async () => {
		h.auth.findAuthUserByIdentifier.mockResolvedValue(null);
		expect(await statusOf(h.controller.pinLogin(body, request(), reply()))).toBe(401);
		h.auth.findAuthUserByIdentifier.mockResolvedValue({ ...user, status: 'disabled' });
		expect(await statusOf(h.controller.pinLogin(body, request(), reply()))).toBe(401);
		expect(h.auth.recordRateLimitFailure).toHaveBeenCalledTimes(2);
	});

	it.each([
		['revalidation_required', 'PIN use is suspended', 0],
		['locked', 'Invalid credentials', 1],
		['invalid', 'Invalid credentials', 1],
	])('answers %s', async (outcome, message, failures) => {
		h.auth.verifyAdminPin.mockResolvedValue(outcome);
		await expect(h.controller.pinLogin(body, request(), reply())).rejects.toThrow(message);
		expect(h.auth.recordRateLimitFailure).toHaveBeenCalledTimes(failures);
	});

	it('opens a session', async () => {
		expect((await h.controller.pinLogin(body, request(), reply())).user).toEqual({ id: 'adm_1' });
		expect(h.adminRepo.recordSuccessfulLogin).toHaveBeenCalledWith('adm_1', expect.any(String), 'pin');
		expect(h.auth.verifyAdminPin).toHaveBeenCalledWith(user, '123456', true, null);
	});

	it('gives a browser the person has signed in on its own tries, past the network’s limit too', async () => {
		const { cookies, device } = signedInBefore();
		h.auth.checkRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 1 });
		await h.controller.pinLogin(body, request('req-1', cookies), reply());
		expect(h.auth.verifyAdminPin).toHaveBeenCalledWith(user, '123456', true, device);
		expect(await statusOf(h.controller.pinLogin(body, request(), reply()))).toBe(429);
	});
});

describe('a staff ID with a PIN (Users and Roles R2)', () => {
	const body = { identifier: 'PETE1234', pin: '123456' } as never;

	it('works only on a device that signed in as that person before; elsewhere the password is asked for', async () => {
		h.auth.findAuthUserByIdentifier.mockResolvedValue({ ...user, staffId: 'pete1234' });
		const record = vi.fn(async (_event: string, _what: object) => {});
		Object.assign(h.controller, { signIns: { record } });
		const { cookies, device } = signedInBefore();
		await h.controller.pinLogin(body, request('req-1', cookies), reply());
		expect(h.auth.verifyAdminPin.mock.lastCall?.slice(2)).toEqual([true, device]);
		h.auth.verifyAdminPin.mockResolvedValueOnce('invalid');
		await expect(h.controller.pinLogin(body, request(), reply())).rejects.toThrow('Invalid credentials');
		// The PIN is not checked, so an outsider who knows a staff ID can't keep it locked; the trail says why.
		expect(h.auth.verifyAdminPin.mock.lastCall?.slice(2)).toEqual([false, null]);
		expect(record).toHaveBeenLastCalledWith(
			'failed',
			expect.objectContaining({ userId: 'adm_1', method: 'pin', reason: 'new_device_needs_password' }),
		);
		// Such tries cost nothing to send, so only the first of them is written down.
		const written = record.mock.calls.length;
		h.auth.verifyAdminPin.mockResolvedValueOnce('invalid');
		h.auth.firstRefusalOf.mockResolvedValueOnce(false);
		await expect(h.controller.pinLogin(body, request(), reply())).rejects.toThrow('Invalid credentials');
		expect(h.auth.firstRefusalOf).toHaveBeenLastCalledWith('sign-in:pin:new_device_needs_password:adm_1');
		expect(record).toHaveBeenCalledTimes(written);
	});
});

describe('credentials', () => {
	it('sets and removes a PIN with who asks: the browser, the address and the request id, or none', async () => {
		const by = { device: 's1', ip: '1.2.3.4', userAgent: undefined, requestId: 'req-1' };
		await h.controller.setPin({ pin: '1' } as never, principal, request());
		expect(h.security.setPin).toHaveBeenLastCalledWith('adm_1', { pin: '1' }, by);
		await h.controller.setPin({ pin: '1' } as never, principal, request(7));
		expect(h.security.setPin).toHaveBeenLastCalledWith('adm_1', { pin: '1' }, { ...by, requestId: null });
		const { cookies, device } = signedInBefore();
		await h.controller.removePin({ currentPassword: 'p' } as never, principal, request('req-1', cookies));
		expect(h.security.removePin).toHaveBeenCalledWith('adm_1', 'p', { ...by, device });
		expect(await h.controller.securitySettings(principal)).toBe('settings');
	});

	it('clears cookies after a password change', async () => {
		await h.controller.changePassword({} as never, principal, request(), reply());
		expect(h.sessions.clearCookies).toHaveBeenCalledTimes(1);
	});

	it('starts recovery only within budget, answering alike', async () => {
		const sent = await h.controller.forgotPassword({ identifier: ' A@Example.test ' } as never, request());
		expect(h.auth.queueAdminPasswordReset).toHaveBeenCalledWith('a@example.test');
		h.auth.consumeRateLimit.mockResolvedValue({ allowed: false });
		expect(await h.controller.forgotPassword({ identifier: 'a' } as never, request())).toEqual(sent);
		expect(h.auth.queueAdminPasswordReset).toHaveBeenCalledTimes(1);
	});

	it('says so, before the name is looked up, when reset emails cannot be sent', async () => {
		h.auth.canSend.mockResolvedValueOnce(false);
		await expect(h.controller.forgotPassword({ identifier: 'a' } as never, request())).rejects.toMatchObject({
			response: { issues: [{ code: 'email_not_sent' }] },
		});
		expect(h.auth.queueAdminPasswordReset).not.toHaveBeenCalled();
	});

	it('completes recovery and clears this browser’s cookies', async () => {
		await h.controller.resetPassword({ token: 't', newPassword: 'n' } as never, reply());
		expect(h.auth.completePasswordReset).toHaveBeenCalledWith('t', 'n', 'admin');
		expect(h.sessions.clearCookies).toHaveBeenCalledTimes(1);
		h.auth.completePasswordReset.mockResolvedValue(null);
		expect(await statusOf(h.controller.resetPassword({ token: 't', newPassword: 'n' } as never, reply()))).toBe(
			401,
		);
	});
});

describe('session routes', () => {
	it('refreshes and logs out', async () => {
		expect((await h.controller.refresh(request(), reply())).session.audience).toBe('admin');
		await h.controller.logout(request(), reply());
		expect(h.sessions.revoke).toHaveBeenCalledTimes(1);
	});

	it('reads the operator and the live session', async () => {
		const me = await h.controller.me(principal);
		expect(me).toMatchObject({
			// Nothing comes from the account itself: with no role and no extra, nothing is held.
			permissions: [],
			administrator: false,
			session: { expiresAt: 'live-e', refreshExpiresAt: 'live-a' },
		});
	});

	it('estimates the session when it cannot be read, and refuses a missing account', async () => {
		h.sessions.findLiveById.mockResolvedValue(null);
		expect((await h.controller.me(principal)).session.expiresAt).toEqual(expect.any(String));
		h.adminRepo.findAuthStateById.mockResolvedValue(null);
		await expect(h.controller.me(principal)).rejects.toThrow('Account not found');
	});

	it('joins role grants, skipping a role that is gone', async () => {
		h.assignments.listActiveForUser.mockResolvedValue([
			{ roleId: 'r1', revokedAt: null },
			{ roleId: 'r2', revokedAt: null },
		]);
		h.roles.listAll.mockResolvedValue([
			{ id: 'r1', key: 'packer', isSystem: false, baseRole: 'staff', permissions: ['order.index'] },
		]);
		expect((await h.controller.me(principal)).permissions).toEqual(['order.index']);
	});

	it('refuses rather than guess when roles cannot be read', async () => {
		h.assignments.listActiveForUser.mockRejectedValue(new Error('no mongo'));
		await expect(h.controller.me(principal)).rejects.toThrow('no mongo');
	});

	it('updates a profile, keeping the phone unless one is sent', async () => {
		expect(await h.controller.updateProfile(principal, { displayName: 'New' } as never)).toMatchObject({
			displayName: 'New',
			phone: '1',
		});
		expect(await h.controller.updateProfile(principal, { displayName: 'New', phone: null } as never)).toMatchObject(
			{ phone: null },
		);
		expect(h.auth.adminUserRepository.setProfile.mock.calls.map(([, change]) => change)).toEqual([
			{ displayName: 'New' },
			{ displayName: 'New', phone: null },
		]);
	});

	it('writes a changed name to the audit trail, and none when it is the same (B-22)', async () => {
		await h.controller.updateProfile(principal, { displayName: 'Old' } as never);
		expect(h.audit.append).not.toHaveBeenCalled();
		await h.controller.updateProfile(principal, { displayName: 'New' } as never);
		expect(h.audit.append.mock.calls.map(([row]) => row)).toMatchObject([
			{
				action: 'admin.user.name.change',
				actorUserId: 'adm_1',
				targetUserId: 'adm_1',
				diffs: [{ field: 'displayName', before: 'Old', after: 'New' }],
				metadata: { by: 'self' },
			},
		]);
	});

	it('drops the staff names every other API copy keeps when someone changes their name', async () => {
		const a = clusterHarness('copy-a');
		const b = clusterHarness('copy-b', Date.now, a.shared);
		a.signals.start();
		b.signals.start();
		try {
			const admins = { findById: vi.fn(async () => ({ displayName: 'Old name' })) };
			const unused = {} as never;
			const there = new PurchasingSupport(
				unused,
				admins as never,
				unused,
				unused,
				unused,
				unused,
				unused,
				unused,
				null,
				null,
				null,
				b.signals,
			);
			expect(await there.nameOf('adm_1')).toBe('Old name');
			admins.findById.mockResolvedValue({ displayName: 'New' });
			Object.assign(h.controller, { signals: a.signals });
			await h.controller.updateProfile(principal, { displayName: 'New' } as never);
			expect(a.records.versionsOf.get(STAFF_NAMES_TOPIC)).toBe(1);
			await vi.waitFor(async () => expect(await there.nameOf('adm_1')).toBe('New'));
		} finally {
			await Promise.all([a.signals.stop(), b.signals.stop()]);
		}
	});

	it('refuses a profile edit on an inactive account', async () => {
		h.adminRepo.findStanding.mockResolvedValueOnce(null);
		await expect(h.controller.updateProfile(principal, {} as never)).rejects.toThrow('not active');
		h.adminRepo.findStanding.mockResolvedValueOnce({ ...user, status: 'disabled' });
		await expect(h.controller.updateProfile(principal, {} as never)).rejects.toThrow('not active');
		// Switched off between the read and the write: nothing is written, and no row says a name changed.
		h.auth.adminUserRepository.setProfile.mockResolvedValueOnce(null);
		await expect(h.controller.updateProfile(principal, { displayName: 'New' } as never)).rejects.toThrow(
			'not active',
		);
		expect(h.audit.append).not.toHaveBeenCalled();
	});

	it('lists and revokes own sessions', async () => {
		expect(await h.controller.listSessions(principal)).toEqual({ items: [] });
		await h.controller.revokeSession('s', principal, reply());
		expect(h.sessions.clearCookies).not.toHaveBeenCalled();
		h.sessions.revokeOwnSession.mockResolvedValue({ wasCurrent: true });
		await h.controller.revokeSession('s', principal, reply());
		expect(h.sessions.clearCookies).toHaveBeenCalledTimes(1);
		expect(await h.controller.revokeOtherSessions(principal)).toEqual({ revoked: 1 });
	});
});

describe('invites', () => {
	it('creates one without returning the token', async () => {
		const created = await h.controller.createInvite({} as never, principal, request());
		expect(created).not.toHaveProperty('tokenHash');
		expect(created).toMatchObject({ id: 'i', emailStatus: 'failed' });
		expect(h.invites.create).toHaveBeenLastCalledWith(expect.objectContaining({ requestId: 'req-1' }));
		await h.controller.createInvite({} as never, principal, request(5));
		expect(h.invites.create).toHaveBeenLastCalledWith(expect.objectContaining({ requestId: null }));
	});

	it('lists them without the token', async () => {
		expect(await h.controller.listInvites()).toEqual({
			items: [{ id: 'i', emailNormalized: 'a@example.test', role: 'staff', expiresAt: 'x' }],
		});
	});

	it('sends one again without the token, and says when there was nothing to send', async () => {
		expect(await h.controller.resendInvite('i', principal, request())).toEqual({
			sent: true,
			emailStatus: 'waiting',
			invite: { id: 'i2', emailNormalized: 'a@example.test', expiresAt: 'y' },
		});
		expect(h.invites.resend).toHaveBeenLastCalledWith('i', 'adm_1', 'req-1');
		h.invites.resend.mockResolvedValueOnce(null);
		expect(await h.controller.resendInvite('i', principal, request(5))).toEqual({
			sent: false,
			emailStatus: 'not_sent',
			invite: null,
		});
		expect(h.invites.resend).toHaveBeenLastCalledWith('i', 'adm_1', null);
	});

	it('revokes and accepts', async () => {
		await h.controller.revokeInvite('i', principal, request());
		expect(h.invites.revoke).toHaveBeenLastCalledWith('i', 'adm_1', 'req-1');
		await h.controller.revokeInvite('i', principal, request(5));
		expect(h.invites.revoke).toHaveBeenLastCalledWith('i', 'adm_1', null);
		// The staff ID is what the person signs in with, so the acceptance page shows it.
		expect(await h.controller.acceptInvite({} as never)).toEqual({ userId: 'adm_2', role: 'staff', staffId: null });
		h.invites.accept.mockResolvedValueOnce({ id: 'adm_3', role: 'staff', staffId: 'pete1234' } as never);
		expect((await h.controller.acceptInvite({} as never)).staffId).toBe('pete1234');
	});
});

describe('quick resume', () => {
	const pin = { pin: '123456' } as never;
	const password = { password: 'p' } as never;

	it('refuses an inactive account', async () => {
		h.adminRepo.findAuthStateById.mockResolvedValue(null);
		await expect(h.controller.resume(pin, principal, request(), reply())).rejects.toThrow('not active');
		h.adminRepo.findAuthStateById.mockResolvedValue({ ...user, status: 'disabled' });
		await expect(h.controller.resume(pin, principal, request(), reply())).rejects.toThrow('not active');
	});

	it('counts its own tries, whatever others on the network or at the sign-in page did', async () => {
		h.auth.checkRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 1 });
		const { cookies, device } = signedInBefore();
		await h.controller.resume(pin, principal, request('req-1', cookies), reply());
		expect(h.auth.verifyAdminPin).toHaveBeenLastCalledWith(user, '123456', true, device);
		// A browser without the mark is counted by its session, which was opened by signing in on it.
		await h.controller.resume(pin, principal, request(), reply());
		expect(h.auth.verifyAdminPin).toHaveBeenLastCalledWith(user, '123456', true, 's1');
		await h.controller.resume(password, principal, request(), reply());
		expect(h.auth.reserveRateLimitAttempt.mock.calls).toEqual([['admin_known_device', 'adm_1:s1']]);
		// Every try spent: the right password is answered as a wrong one.
		h.auth.reserveRateLimitAttempt.mockResolvedValueOnce(false);
		await expect(h.controller.resume(password, principal, request(), reply())).rejects.toThrow(
			'Invalid credentials',
		);
	});

	it.each([
		['revalidation_required', 'PIN use is suspended'],
		['locked', 'temporarily locked'],
		['invalid', 'Invalid credentials'],
	])('explains %s', async (outcome, message) => {
		h.auth.verifyAdminPin.mockResolvedValue(outcome);
		await expect(h.controller.resume(pin, principal, request(), reply())).rejects.toThrow(message);
	});

	it('counts a wrong password', async () => {
		h.auth.verifyPassword.mockResolvedValue(false);
		await expect(h.controller.resume(password, principal, request(), reply())).rejects.toThrow(
			'Invalid credentials',
		);
		expect(h.auth.recordRateLimitFailure).toHaveBeenCalledWith('admin_login', { ip: '1.2.3.4' });
	});

	it('resumes with either proof', async () => {
		expect((await h.controller.resume(pin, principal, request(), reply())).session.audience).toBe('admin');
		expect((await h.controller.resume(password, principal, request(), reply())).session.audience).toBe('admin');
		expect(h.sessions.refresh).toHaveBeenCalledTimes(2);
	});

	it('takes the lock down before rotating, so the session counts as active again', async () => {
		const order: string[] = [];
		h.sessions.unlockAdminSession.mockImplementation(async () => {
			order.push('unlock');
		});
		h.sessions.refresh.mockImplementation(async () => {
			order.push('refresh');
			return { session: { audience: 'admin', expiresAt: 'e', absoluteExpiresAt: 'a' } } as never;
		});
		await h.controller.resume(pin, principal, request(), reply());
		expect(h.sessions.unlockAdminSession).toHaveBeenCalledWith('s1');
		expect(order).toEqual(['unlock', 'refresh']);
	});

	it('keeps the lock up when the PIN is wrong', async () => {
		h.auth.verifyAdminPin.mockResolvedValue('invalid' as never);
		await expect(h.controller.resume(pin, principal, request(), reply())).rejects.toThrow('Invalid credentials');
		expect(h.sessions.unlockAdminSession).not.toHaveBeenCalled();
	});
});

describe('the server-held lock (owner, 2026-11-20)', () => {
	it('locks the live session, and refuses without a session', async () => {
		h.sessions.findLiveById.mockResolvedValue({ id: 'sess_1', audience: 'admin' } as never);
		await h.controller.lock(principal);
		expect(h.sessions.lockAdminSession).toHaveBeenCalledWith({ id: 'sess_1', audience: 'admin' });
		h.sessions.findLiveById.mockResolvedValue(null);
		await h.controller.lock(principal);
		expect(h.sessions.lockAdminSession).toHaveBeenCalledTimes(1);
		await expect(h.controller.lock(undefined)).rejects.toThrow('Authentication required');
	});

	it('records activity for the caller’s own session', async () => {
		await h.controller.activity(principal);
		expect(h.sessions.markAdminActive).toHaveBeenCalledWith('s1');
		await expect(h.controller.activity(undefined)).rejects.toThrow('Authentication required');
	});

	it('tells a reloaded page that its session is locked', async () => {
		h.sessions.findLiveById.mockResolvedValue({
			audience: 'admin',
			lockedAt: '2026-11-20T10:00:00.000Z',
			expiresAt: 'live-e',
			absoluteExpiresAt: 'live-a',
		} as never);
		expect((await h.controller.me(principal)).session.locked).toBe(true);
		h.sessions.findLiveById.mockResolvedValue({
			audience: 'admin',
			lockedAt: null,
			lastActiveAt: new Date().toISOString(),
			expiresAt: 'live-e',
			absoluteExpiresAt: 'live-a',
		} as never);
		expect((await h.controller.me(principal)).session.locked).toBe(false);
	});
});
