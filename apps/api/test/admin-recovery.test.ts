import { describe, expect, it, vi } from 'vitest';

import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import { AuthService } from '../src/auth/auth.service';
import { pendingMessagesInMemory } from './pending-messages-copy';

/** What a step hands to the saves made in it. */
const STEP = { step: 'one' };

/**
 * Admin password recovery start.
 *
 * The properties under test are the ones an attacker probes: that a customer account and a
 * disabled account are refused exactly like a real one, that lookup accepts a username as
 * well as an email, and that recovery issues a hash-only TOKEN rather than an OTP challenge
 * — the owner lock marks admin OTP login `DO NOT BUILD AS LOGIN`.
 */
function buildService(authState: unknown, consumed: unknown = null) {
	const resets = {
		create: vi.fn().mockResolvedValue(undefined),
		consume: vi.fn().mockResolvedValue(consumed),
		findByHash: vi.fn().mockResolvedValue(consumed),
	};
	const notifications = { send: vi.fn().mockResolvedValue({ status: 'sent' }) };
	const otps = { upsertActive: vi.fn() };
	const customerAuth = {
		findAuthStateByEmail: vi.fn(),
		setPasswordHash: vi.fn().mockResolvedValue(undefined),
	};
	const adminAuth = {
		findAuthStateByIdentifier: vi.fn().mockResolvedValue(authState),
		setPasswordHash: vi.fn().mockResolvedValue(undefined),
		setPinRevalidationRequired: vi.fn().mockResolvedValue(undefined),
		clearPinLock: vi.fn().mockResolvedValue(undefined),
		setPinHash: vi.fn().mockResolvedValue(undefined),
		reservePinAttempt: vi.fn().mockResolvedValue(1),
	};
	const authPort = { hashPassword: vi.fn().mockResolvedValue('$argon2id$hash'), verifyPassword: vi.fn() };
	const sessions = { revokeAllForUser: vi.fn().mockResolvedValue(1) };

	const service = new AuthService(
		{
			jwt: { refreshSecret: 'test-pepper' },
			cookies: { csrfSecret: 'test-pepper' },
			otp: { ttlSeconds: 600, maxAttempts: 5 },
			media: { shopOrigin: 'https://shop.example', adminOrigin: 'https://admin.example' },
		} as never,
		authPort as never,
		customerAuth as never,
		adminAuth as never,
		{} as never,
		{} as never,
		otps as never,
		resets as never,
		{} as never,
		{} as never,
		notifications as never,
		pendingMessagesInMemory().repository,
		{ withTransaction: async (work: (context: object) => Promise<unknown>) => work(STEP) } as never,
		sessions as never,
		new LibphonenumberPhoneCodes(),
	);

	/** Asks for a reset and waits for what follows the answer: the account is looked up after the request is answered. */
	const recover = async () => {
		await service.queueAdminPasswordReset('operator');
		await vi.waitFor(() => expect(adminAuth.findAuthStateByIdentifier).toHaveBeenCalledTimes(1));
	};
	return { service, recover, resets, notifications, otps, customerAuth, adminAuth, authPort, sessions };
}

const ADMIN = { id: 'user_admin', email: 'Operator@Example.com', role: 'admin', status: 'active' };

describe('AuthService.startAdminPasswordReset', () => {
	it('issues a hash-only token and mails the plaintext exactly once', async () => {
		const { recover, resets, notifications } = buildService(ADMIN);
		await recover();
		await vi.waitFor(() => expect(notifications.send).toHaveBeenCalledTimes(1));

		expect(resets.create).toHaveBeenCalledTimes(1);
		const stored = resets.create.mock.calls[0]![0] as Record<string, unknown>;
		const sent = notifications.send.mock.calls[0]![0] as { variables: Record<string, string>; destination: string };

		// The persisted row must not contain anything that can be presented as a credential.
		expect(Object.keys(stored)).not.toContain('token');
		expect(String(stored.tokenHash)).toHaveLength(64);
		expect(String(stored.tokenHash)).not.toBe(sent.variables.token);
		expect(stored.audience).toBe('admin');
		expect(stored.consumedAt).toBeNull();
		// A staff member's reset link opens the admin's own page, never the shop's (owner, 23 Dec 2026: the code sends it).
		expect(sent.variables.reset_url).toBe(
			`https://admin.example/auth/update-password?token=${sent.variables.token}`,
		);
		// Address is normalized, so a mixed-case identifier still reaches the same mailbox.
		expect(sent.destination).toBe('operator@example.com');
	});

	it('never creates an OTP challenge — recovery is a token, not a login code', async () => {
		const { recover, notifications, otps } = buildService(ADMIN);
		await recover();
		await vi.waitFor(() => expect(notifications.send).toHaveBeenCalledTimes(1));
		expect(otps.upsertActive).not.toHaveBeenCalled();
	});

	it('expires the token within the hour', async () => {
		const { recover, resets } = buildService(ADMIN);
		await recover();
		await vi.waitFor(() => expect(resets.create).toHaveBeenCalledTimes(1));
		const stored = resets.create.mock.calls[0]![0] as { createdAt: string; expiresAt: string };
		const lifetimeMinutes = (Date.parse(stored.expiresAt) - Date.parse(stored.createdAt)) / 60_000;
		expect(lifetimeMinutes).toBeLessThanOrEqual(60);
		expect(lifetimeMinutes).toBeGreaterThan(0);
	});

	for (const [label, state] of [
		['an unknown identifier', null],
		['a customer-only address', null],
		['a disabled account', { ...ADMIN, status: 'disabled' }],
		['an admin with no email address', { ...ADMIN, email: null }],
	] as const) {
		it(`sends nothing for ${label}, and does so silently`, async () => {
			const { recover, resets, notifications } = buildService(state);
			// The request is answered before the account is looked up, so nothing here can become an
			// observable difference between cases.
			await recover();
			expect(resets.create).not.toHaveBeenCalled();
			expect(notifications.send).not.toHaveBeenCalled();
		});
	}
});

const ADMIN_TOKEN_ROW = { userId: 'user_admin', audience: 'admin', consumedAt: '2026-08-02T10:00:00.000Z' };

describe('AuthService.completePasswordReset audience binding', () => {
	it('accepts a token issued for the admin surface', async () => {
		const { service, adminAuth } = buildService(ADMIN, ADMIN_TOKEN_ROW);
		await expect(service.completePasswordReset('tok', 'a-long-enough-password', 'admin')).resolves.toEqual({
			userId: 'user_admin',
		});
		expect(adminAuth.setPasswordHash).toHaveBeenCalledWith('user_admin', '$argon2id$hash', STEP);
	});

	it('refuses a storefront token presented to the admin surface, and changes nothing', async () => {
		const { service, adminAuth } = buildService(ADMIN, { ...ADMIN_TOKEN_ROW, audience: 'storefront' });
		await expect(service.completePasswordReset('tok', 'a-long-enough-password', 'admin')).resolves.toBeNull();
		// The password must NOT have been changed — a cross-audience token is not authorization.
		expect(adminAuth.setPasswordHash).not.toHaveBeenCalled();
	});

	it('still consumes a mismatched token so it cannot be retried elsewhere', async () => {
		const { service, resets } = buildService(ADMIN, { ...ADMIN_TOKEN_ROW, audience: 'storefront' });
		await service.completePasswordReset('tok', 'a-long-enough-password', 'admin');
		expect(resets.consume).toHaveBeenCalledTimes(1);
	});

	it('refuses a staff link on the shop’s page, so the PIN is never left usable by it', async () => {
		const { service, adminAuth, customerAuth } = buildService(ADMIN, ADMIN_TOKEN_ROW);
		await expect(service.completePasswordReset('tok', 'a-long-enough-password', 'storefront')).resolves.toBeNull();
		expect(adminAuth.setPasswordHash).not.toHaveBeenCalled();
		expect(customerAuth.setPasswordHash).not.toHaveBeenCalled();
	});
});

describe('PIN revalidation after a privileged reset', () => {
	const pinned = { ...ADMIN, pinHash: '$argon2id$pin', pinLockedUntil: null, pinRevalidationRequiredAt: null };

	it('records the suspension without deleting the PIN', async () => {
		const { service, adminAuth, sessions } = buildService(pinned, ADMIN_TOKEN_ROW);
		await service.completePasswordReset('tok', 'a-long-enough-password', 'admin');

		expect(adminAuth.setPinRevalidationRequired).toHaveBeenCalledExactlyOnceWith('user_admin', expect.any(String));
		expect(sessions.revokeAllForUser).toHaveBeenCalledTimes(1);
		// The hash is kept: the owner decision is an auditable state change, not a silent
		// credential deletion. Clearing it here would destroy the operator's second login
		// method with no record of why.
		expect(adminAuth.setPinHash).not.toHaveBeenCalled();
	});

	it('refuses a correct PIN while revalidation is outstanding, and says so only to the correct one', async () => {
		const { service, authPort } = buildService(pinned);
		authPort.verifyPassword.mockResolvedValue(true);
		const outcome = await service.verifyAdminPin(
			{ ...pinned, pinRevalidationRequiredAt: '2026-08-02T10:00:00.000Z' } as never,
			'135790',
		);

		expect(outcome).toBe('revalidation_required');
		authPort.verifyPassword.mockResolvedValue(false);
		expect(
			await service.verifyAdminPin(
				{ ...pinned, pinRevalidationRequiredAt: '2026-08-02T10:00:00.000Z' } as never,
				'135791',
			),
		).toBe('invalid');
	});

	it('takes precedence over the expiring brute-force lock', async () => {
		const { service, authPort } = buildService(pinned);
		authPort.verifyPassword.mockResolvedValue(true);
		const outcome = await service.verifyAdminPin(
			{
				...pinned,
				pinRevalidationRequiredAt: '2026-08-02T10:00:00.000Z',
				pinLockedUntil: '2000-01-01T00:00:00.000Z',
			} as never,
			'135790',
		);
		// The fifteen-minute lock has long expired; the suspension must not expire with it.
		expect(outcome).toBe('revalidation_required');
	});

	it('allows the PIN again once the suspension is cleared', async () => {
		const { service, authPort } = buildService(pinned);
		authPort.verifyPassword.mockResolvedValue(true);
		const outcome = await service.verifyAdminPin({ ...pinned, pinRevalidationRequiredAt: null } as never, '135790');
		expect(outcome).toBe('ok');
	});
});
