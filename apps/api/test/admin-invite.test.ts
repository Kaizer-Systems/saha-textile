import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type { AdminInvite, AuditLog } from '@saha-textile/contracts';
import { AccountAlreadyExistsError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminInviteService } from '../src/auth/admin-invite.service';
import type { AuthService } from '../src/auth/auth.service';

/**
 * Admin invites are the ENTIRE privilege-granting surface — there is no admin
 * self-registration — so these assert the properties that make that surface safe: the
 * token never leaves in a response, the grant is audited under the seven-year tier, and
 * consumption is single-use.
 */

const captured = {
	invites: [] as AdminInvite[],
	audits: [] as AuditLog[],
	notifications: [] as Array<{ templateKey: string; variables?: Record<string, string | number> }>,
};

function buildService(overrides: Partial<Record<string, unknown>> = {}) {
	captured.invites = [];
	captured.audits = [];
	captured.notifications = [];

	const auth = {
		normalizeEmail: (email: string) => email.trim().toLowerCase(),
		hash: (value: string) => `hash(${value})`,
		findByHash: (value: string, lookup: (hash: string) => unknown) => lookup(`hash(${value})`),
		hashMatches: (value: string, stored: string | null) => `hash(${value})` === stored,
		hashPassword: async (value: string) => `argon2(${value})`,
		accountLink: (audience: string, page: string, token: string) =>
			`https://${audience}.example${page}?token=${token}`,
	} as unknown as AuthService;

	const invites = {
		create: async (invite: AdminInvite) => {
			captured.invites.push(invite);
			return invite;
		},
		consume: overrides.consume ?? (async () => null),
		listPending: async () => captured.invites,
		revoke: vi.fn(async () => undefined),
		findByTokenHash: async () => null,
	};

	const authUsers = {
		findAuthStateByIdentifier:
			overrides.findAuthStateByIdentifier ?? overrides.findAuthStateByEmail ?? (async () => null),
		setPasswordHash: vi.fn(async () => undefined),
		setPinHash: vi.fn(async () => undefined),
		setPreferredLoginMethod: vi.fn(async () => undefined),
	};

	const users = {
		save: async (user: Record<string, unknown>) => user,
	};

	const audit = {
		append: async (entry: AuditLog) => {
			captured.audits.push(entry);
			return entry;
		},
	};

	const notifications = {
		send: async (message: { templateKey: string; variables?: Record<string, string | number> }) => {
			captured.notifications.push(message);
			return { status: 'sent' as const, providerMessageId: 'p', outboxEntryId: 'o' };
		},
	};

	// Runs the work in-memory; the real manager opens a driver session.
	const transactions = { withTransaction: async (work: (ctx: object) => Promise<unknown>) => work({}) };

	return new AdminInviteService(
		auth,
		invites as never,
		authUsers as never,
		users as never,
		audit as never,
		notifications as never,
		transactions as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
	);
}

describe('AdminInviteService.create', () => {
	it('persists only the token hash and mails the plaintext exactly once', async () => {
		const service = buildService();
		const invite = await service.create({
			request: { email: 'New.Admin@Example.com', role: 'staff' } as never,
			invitedByUserId: 'user_admin',
		});

		expect(invite.emailNormalized).toBe('new.admin@example.com');
		// The stored value is a hash, and the plaintext appears only in the message.
		expect(invite.tokenHash.startsWith('hash(')).toBe(true);
		expect(captured.notifications).toHaveLength(1);
		expect(captured.notifications[0]?.templateKey).toBe('admin_invite');
		expect(String(captured.notifications[0]?.variables?.token)).not.toBe(invite.tokenHash);
		// The code sends the admin's accept page on this deployment (owner, 23 Dec 2026), and the token alone as well.
		expect(captured.notifications[0]?.variables?.invite_url).toBe(
			`https://admin.example/auth/accept-invite?token=${captured.notifications[0]?.variables?.token}`,
		);
		// The role's name as the admin shows it, never its code (templates brief question i, 23 Dec 2026).
		expect(captured.notifications[0]?.variables?.role).toBe('Staff');
	});

	it('names an Admin invitation’s role as the admin shows it', async () => {
		const service = buildService();
		await service.create({
			request: { email: 'boss@example.com', role: 'admin' } as never,
			invitedByUserId: 'user_admin',
		});
		expect(captured.notifications.at(-1)?.variables?.role).toBe('Admin');
	});

	it('audits the grant under the seven-year tier', async () => {
		const service = buildService();
		await service.create({
			request: { email: 'a@example.com', role: 'admin' } as never,
			invitedByUserId: 'user_admin',
		});

		const entry = captured.audits.at(-1);
		expect(entry?.action).toBe('admin.invite.create');
		// Privilege grants are security evidence, not routine catalog churn.
		expect(entry?.retentionTier).toBe('financial_security');
		expect(entry?.severity).toBe('warn');
		expect(entry?.actorUserId).toBe('user_admin');
		// No token material in the audit trail.
		expect(JSON.stringify(entry)).not.toContain('hash(');
	});

	it('refuses to invite an address that already has an account', async () => {
		const service = buildService({ findAuthStateByIdentifier: async () => ({ id: 'adm_existing' }) });
		await expect(
			service.create({
				request: { email: 'taken@example.com', role: 'staff' } as never,
				invitedByUserId: 'user_admin',
			}),
		).rejects.toBeInstanceOf(BadRequestException);
	});

	it('refuses a second invite while the first is still live, in words rather than a 500', async () => {
		const service = buildService();
		await service.create({
			request: { email: 'twice@example.com', role: 'staff' } as never,
			invitedByUserId: 'user_admin',
		});

		await expect(
			service.create({
				request: { email: 'Twice@Example.com', role: 'staff' } as never,
				invitedByUserId: 'user_admin',
			}),
		).rejects.toThrow('An invitation is already pending for that address');
		expect(captured.notifications).toHaveLength(1);
	});

	it('revokes an expired invite, audited, so the address can be invited again', async () => {
		const service = buildService();
		const stale = await service.create({
			request: { email: 'late@example.com', role: 'staff' } as never,
			invitedByUserId: 'user_admin',
		});
		stale.expiresAt = new Date(Date.now() - 1000).toISOString();

		const fresh = await service.create({
			request: { email: 'late@example.com', role: 'staff' } as never,
			invitedByUserId: 'user_admin',
		});

		expect(fresh.id).not.toBe(stale.id);
		expect(captured.audits.map((entry) => entry.action)).toContain('admin.invite.revoke');
		expect(captured.audits.find((entry) => entry.action === 'admin.invite.revoke')?.entityId).toBe(stale.id);
	});

	it('sets an expiry in the future', async () => {
		const service = buildService();
		const invite = await service.create({
			request: { email: 'b@example.com', role: 'staff' } as never,
			invitedByUserId: 'user_admin',
		});
		expect(new Date(invite.expiresAt).getTime()).toBeGreaterThan(Date.now());
	});
});

describe('AdminInviteService.accept', () => {
	const invite: AdminInvite = {
		id: 'inv_1',
		emailNormalized: 'new.admin@example.com',
		role: 'staff',
		permissions: ['catalog.read'],
		roleId: null,
		extras: [],
		places: null,
		firstName: null,
		surname: null,
		staffId: null,
		invitedByUserId: 'user_admin',
		tokenHash: 'hash(tok)',
		createdAt: new Date().toISOString(),
		expiresAt: new Date(Date.now() + 3600_000).toISOString(),
		acceptedAt: null,
		revokedAt: null,
	};

	it('creates the account with the invited role and a verified address', async () => {
		const service = buildService({ consume: async () => invite });
		const user = await service.accept({ token: 'tok', password: 'CorrectHorse12' });

		expect(user.role).toBe('staff');
		// Redeeming the link proves control of the mailbox it was sent to.
		expect(user.emailVerified).toBe(true);
		expect(user.email).toBe('new.admin@example.com');
	});

	it('refuses an invalid, expired, revoked or already-used token identically', async () => {
		const service = buildService({ consume: async () => null });
		await expect(service.accept({ token: 'nope', password: 'CorrectHorse12' })).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
	});

	it('audits the acceptance', async () => {
		const service = buildService({ consume: async () => invite });
		await service.accept({ token: 'tok', password: 'CorrectHorse12' });
		expect(captured.audits.at(-1)?.action).toBe('admin.invite.accept');
	});

	it('says so when the address got an account since the invitation was sent', async () => {
		const service = buildService();
		Object.assign(service, {
			invites: { findByTokenHash: async () => ({ id: 'inv_1' }) },
			transactions: {
				withTransaction: async () => {
					throw new AccountAlreadyExistsError();
				},
			},
		});
		const refused = await service
			.accept({ token: 'tok', password: 'a-perfectly-adequate-passphrase' } as never)
			.catch((caught: unknown) => caught);
		expect((refused as BadRequestException).getResponse()).toMatchObject({ issues: [{ code: 'account_exists' }] });
	});
});
