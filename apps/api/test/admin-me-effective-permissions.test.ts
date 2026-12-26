import { UnauthorizedException } from '@nestjs/common';
import { CompanyProfile } from '@saha-textile/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AccessService } from '../src/access/access.service';
import { AdminAuthController } from '../src/auth/admin-auth.controller';

/**
 * `/auth/admin/me` answers what a person holds today: the role they were given plus their extra permissions (Users and
 * Roles, 23 Dec 2026), as the session guard reads it. The list an account itself once carried counts for nothing.
 */
describe('AdminAuthController.me effective permissions', () => {
	const principal = {
		userId: 'adm_owner',
		sessionId: 'sess_1',
		audience: 'admin' as const,
		role: 'admin' as const,
		permissions: [] as string[],
	};

	const authState = {
		id: 'adm_owner',
		role: 'admin' as const,
		permissions: [] as string[],
		status: 'active' as const,
		tokenVersion: 0,
		permissionsVersion: 0,
	};

	const publicUser = {
		id: 'adm_owner',
		email: 'owner@saha-textile.test',
		emailVerified: true,
		username: 'owner',
		displayName: 'Owner',
		role: 'admin',
		status: 'active',
		pinConfigured: true,
		preferredLoginMethod: 'password',
		lastLoginAt: null,
	};

	let auth: {
		adminAuthRepository: { findAuthStateById: ReturnType<typeof vi.fn>; findStanding: ReturnType<typeof vi.fn> };
		publicAdminUser: ReturnType<typeof vi.fn>;
		adminUserRepository: { setProfile: ReturnType<typeof vi.fn> };
	};
	let sessions: { findLiveById: ReturnType<typeof vi.fn> };
	let roles: { listAll: ReturnType<typeof vi.fn> };
	let extras: { listLiveForUser: ReturnType<typeof vi.fn> };
	let assignments: { listActiveForUser: ReturnType<typeof vi.fn> };
	let controller: AdminAuthController;

	beforeEach(() => {
		auth = {
			adminAuthRepository: {
				findAuthStateById: vi.fn(async () => authState),
				findStanding: vi.fn(async () => ({ status: 'active', displayName: 'Owner' })),
			},
			publicAdminUser: vi.fn(async () => publicUser),
			adminUserRepository: {
				setProfile: vi.fn(async (_id: string, fields: object) => ({ ...publicUser, ...fields })),
			},
		};
		sessions = {
			findLiveById: vi.fn(async () => ({
				expiresAt: new Date(Date.now() + 60_000).toISOString(),
				absoluteExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
			})),
		};
		roles = { listAll: vi.fn(async () => []) };
		extras = { listLiveForUser: vi.fn(async () => []) };
		assignments = { listActiveForUser: vi.fn(async () => []) };
		controller = new AdminAuthController(
			auth as never,
			sessions as never,
			{} as never,
			{} as never,
			new AccessService(roles as never, assignments as never, extras as never, {} as never, {} as never),
			{} as never,
			{ withTransaction: async (work: (context: object) => unknown) => work({}) } as never,
			{ append: async () => ({}) } as never,
		);
	});

	it('refuses anonymous callers', async () => {
		await expect(controller.me(undefined)).rejects.toBeInstanceOf(UnauthorizedException);
	});

	it('gives nothing to an account with no role, whatever list it still carries itself', async () => {
		auth.adminAuthRepository.findAuthStateById.mockResolvedValue({
			...authState,
			permissions: ['order.index'],
		});
		assignments.listActiveForUser.mockResolvedValue([]);

		const me = await controller.me(principal);
		expect(me.permissions).toEqual([]);
		expect(me.administrator).toBe(false);
		expect(me.user.id).toBe('adm_owner');
	});

	it('answers what the role gives, with the extra permissions on top', async () => {
		assignments.listActiveForUser.mockResolvedValue([
			{
				id: 'ura_1',
				userId: 'adm_owner',
				roleId: 'role_system_administrator',
				assignedAt: new Date().toISOString(),
				revokedAt: null,
			},
		]);
		extras.listLiveForUser.mockResolvedValue([
			{ id: 'ext_1', userId: 'adm_owner', code: 'role.index', takenAwayAt: null },
		]);
		const administrator = {
			id: 'role_system_administrator',
			key: 'administrator',
			label: 'Administrator',
			baseRole: 'admin',
			permissions: ['product.index', 'customer.index', 'setting.index'],
			isSystem: true,
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		};
		roles.listAll.mockResolvedValue([administrator]);

		const me = await controller.me(principal);
		expect(me.permissions.sort()).toEqual(['customer.index', 'product.index', 'role.index', 'setting.index']);
		expect(me.administrator).toBe(true);
	});

	it('answers nothing at all when the roles cannot be read, never the account’s own list', async () => {
		auth.adminAuthRepository.findAuthStateById.mockResolvedValue({
			...authState,
			permissions: ['role.index'],
		});
		assignments.listActiveForUser.mockRejectedValue(new Error('db down'));

		await expect(controller.me(principal)).rejects.toThrow('db down');
	});

	it('carries the company’s books year for every admin screen (owner lock, 12 Dec 2026)', async () => {
		vi.useFakeTimers({ now: new Date('2026-12-12T20:00:00Z'), toFake: ['Date'] });
		try {
			// Before Settings › Company is saved: the setting's own default; no company repository reads the same.
			const unsaved = (await controller.me(principal)).financialYear;
			expect(unsaved.startMonth).toBe(CompanyProfile.parse({}).financialYearStartMonth);
			const july = new AdminAuthController(
				auth as never,
				sessions as never,
				{} as never,
				{} as never,
				new AccessService(
					roles as never,
					assignments as never,
					{ listLiveForUser: async () => [] } as never,
					{} as never,
					{} as never,
				),
				{} as never,
				{ withTransaction: async (work: (context: object) => unknown) => work({}) } as never,
				{ append: async () => ({}) } as never,
				null,
				{ getProfile: async () => ({ financialYearStartMonth: 7 }) } as never,
			);
			// 20:00 UTC on 12 December is 13 December in India: still the year from July 2026.
			expect((await july.me(principal)).financialYear).toEqual({
				startMonth: 7,
				current: { from: '2026-07-01', to: '2027-06-30', label: '2026-27' },
			});
			const none = new AdminAuthController(
				auth as never,
				sessions as never,
				{} as never,
				{} as never,
				new AccessService(
					roles as never,
					assignments as never,
					{ listLiveForUser: async () => [] } as never,
					{} as never,
					{} as never,
				),
				{} as never,
				{ withTransaction: async (work: (context: object) => unknown) => work({}) } as never,
				{ append: async () => ({}) } as never,
				null,
				{ getProfile: async () => null } as never,
			);
			expect((await none.me(principal)).financialYear.startMonth).toBe(unsaved.startMonth);
		} finally {
			vi.useRealTimers();
		}
	});

	it('persists phone on self profile update', async () => {
		const saved = await controller.updateProfile(principal, {
			displayName: 'Owner',
			phone: '+919876543210',
		});
		// Only these two fields are written, inside the transaction the account was read in.
		expect(auth.adminUserRepository.setProfile).toHaveBeenCalledWith(
			'adm_owner',
			{ displayName: 'Owner', phone: '+919876543210' },
			{},
		);
		expect(saved).toMatchObject({ displayName: 'Owner', phone: '+919876543210' });
	});
});
