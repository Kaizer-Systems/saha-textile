import { UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AccessService } from '../src/access/access.service';
import type { SessionRefusal } from '../src/auth/session-refusal';
import {
	AUDIENCE_KEY,
	BINDS_TO_PERSON_KEY,
	IDENTITY_PROBE_KEY,
	PUBLIC_ROUTE_KEY,
	SessionGuard,
} from '../src/auth/session.guard';
import type { SessionService } from '../src/auth/session.service';
import { cookieNames } from '../src/common/cookies';
import { loadConfig } from '../src/config/app-config';

const config = loadConfig({
	JWT_ACCESS_SECRET: 'a'.repeat(32),
	JWT_REFRESH_SECRET: 'b'.repeat(32),
});
const names = cookieNames(config);

const contextFor = (cookies: Record<string, string>) =>
	({
		getHandler: () => ({}),
		getClass: () => ({}),
		switchToHttp: () => ({
			getRequest: () => ({ cookies, headers: {} }),
		}),
	}) as unknown as ExecutionContext;

describe('SessionGuard — AuthSession sid binding', () => {
	const reflector = {
		getAllAndOverride: vi.fn(() => undefined),
	} as unknown as Reflector;

	const auth = {
		verifyToken: vi.fn(),
	};
	const customerAuth = {
		findAuthStateById: vi.fn(),
	};
	const adminAuth = {
		findAuthStateById: vi.fn(),
	};
	const sessions = {
		findLiveById: vi.fn(),
	};
	/** No role and no extra by default: such a person holds nothing (Users and Roles, 23 Dec 2026). */
	const roles = {
		listAll: vi.fn(async (): Promise<unknown[]> => []),
	};
	const extras = {
		listLiveForUser: vi.fn(async (): Promise<unknown[]> => []),
	};
	const assignments = {
		// Typed explicitly: `async () => []` infers `never[]`, so a mocked assignment would
		// fail typecheck while vitest ran it happily.
		listActiveForUser: vi.fn(async (): Promise<unknown[]> => []),
	};

	const liveSession = {
		id: 'sess_a',
		userId: 'cus_a',
		audience: 'storefront',
		revokedAt: null,
		expiresAt: new Date(Date.now() + 60_000).toISOString(),
		absoluteExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
	};

	const guardWith = () =>
		new SessionGuard(
			reflector,
			config,
			auth as never,
			customerAuth as never,
			adminAuth as never,
			new AccessService(roles as never, assignments as never, extras as never, adminAuth as never, {} as never),
			sessions as unknown as SessionService,
		);

	beforeEach(() => {
		vi.clearAllMocks();
		auth.verifyToken.mockResolvedValue({
			sub: 'cus_a',
			sid: 'sess_a',
			aud: 'storefront',
			tokenVersion: 1,
			permissionsVersion: 0,
		});
		customerAuth.findAuthStateById.mockResolvedValue({
			id: 'cus_a',
			status: 'active',
			tokenVersion: 1,
		});
	});

	it('accepts a live session matching the access-token sid/user/audience', async () => {
		sessions.findLiveById.mockResolvedValue(liveSession);
		const guard = guardWith();

		await expect(guard.canActivate(contextFor({ [names.access]: 'jwt' }))).resolves.toBe(true);
		expect(sessions.findLiveById).toHaveBeenCalledWith('sess_a', { userId: 'cus_a', audience: 'storefront' });
	});

	it('rejects immediately when the AuthSession is missing', async () => {
		sessions.findLiveById.mockResolvedValue(null);
		const guard = guardWith();

		await expect(guard.canActivate(contextFor({ [names.access]: 'jwt' }))).rejects.toThrow(UnauthorizedException);
		expect(customerAuth.findAuthStateById).not.toHaveBeenCalled();
	});

	it('rejects a revoked session without bumping tokenVersion', async () => {
		sessions.findLiveById.mockResolvedValue(null);
		const guard = guardWith();

		await expect(guard.canActivate(contextFor({ [names.access]: 'jwt' }))).rejects.toThrow(
			'Session is no longer valid',
		);
		expect(customerAuth.findAuthStateById).not.toHaveBeenCalled();
	});

	it('rejects sid/user/audience mismatch (findLiveById returns null)', async () => {
		sessions.findLiveById.mockImplementation(async (_id, expected) => {
			expect(expected).toEqual({ userId: 'cus_a', audience: 'storefront' });
			return null;
		});
		const guard = guardWith();

		await expect(guard.canActivate(contextFor({ [names.access]: 'jwt' }))).rejects.toThrow(UnauthorizedException);
	});

	/**
	 * Each refusal site carries the reason a client needs to choose between rotating the
	 * access cookie and giving up. Pinned per site because the useful distinction is exactly
	 * "expired, so try rotating" versus "revoked, so stop" — collapsing the two would either
	 * sign people out mid-session or spin an anonymous visitor through a refresh per request.
	 */
	describe('refusal reasons', () => {
		const reasonFrom = async (cookies: Record<string, string>) => {
			try {
				await guardWith().canActivate(contextFor(cookies));
				return 'no-throw';
			} catch (error) {
				return (error as SessionRefusal).reason;
			}
		};

		it('reports session_missing when no access cookie is presented', async () => {
			expect(await reasonFrom({})).toBe('session_missing');
		});

		it('lets an identity probe through with no cookies so a guest can be 200', async () => {
			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation(
				(key: unknown) => key === IDENTITY_PROBE_KEY,
			);
			expect(await guardWith().canActivate(contextFor({}))).toBe(true);
			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation(() => undefined);
		});

		/** A cart merge or a consent: treating a lapsed sign-in as a guest would file it under nobody. */
		it('answers expired, never as a guest, on a public route that binds to the person', async () => {
			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation(
				(key: unknown) => key === BINDS_TO_PERSON_KEY || key === PUBLIC_ROUTE_KEY,
			);
			expect(await reasonFrom({ [names.refresh]: 'refresh-token' })).toBe('session_expired');
			expect(await guardWith().canActivate(contextFor({}))).toBe(true);
			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation(() => undefined);
		});

		/** The rotation that follows is refused and clears the browser, a guest's bag left behind included. */
		it('answers expired there for a session that is over too, as long as the browser can ask for its renewal', async () => {
			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation(
				(key: unknown) => key === BINDS_TO_PERSON_KEY || key === PUBLIC_ROUTE_KEY,
			);
			const over = [
				() => sessions.findLiveById.mockResolvedValue(null),
				() => customerAuth.findAuthStateById.mockResolvedValue({ status: 'disabled', tokenVersion: 1 }),
				() => customerAuth.findAuthStateById.mockResolvedValue({ status: 'active', tokenVersion: 2 }),
			];
			for (const end of over) {
				sessions.findLiveById.mockResolvedValue(liveSession);
				end();
				expect(await reasonFrom({ [names.access]: 'jwt', [names.refresh]: 'refresh-token' })).toBe(
					'session_expired',
				);
				expect(await guardWith().canActivate(contextFor({ [names.access]: 'jwt' }))).toBe(true);
			}
			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation(() => undefined);
		});

		it('refuses an identity probe that still has a refresh cookie so the client can rotate', async () => {
			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation(
				(key: unknown) => key === IDENTITY_PROBE_KEY,
			);
			expect(await reasonFrom({ [names.refresh]: 'refresh-token' })).toBe('session_expired');
			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation(() => undefined);
		});

		it('reports session_expired when the access cookie will not verify', async () => {
			auth.verifyToken.mockRejectedValue(new Error('expired'));
			expect(await reasonFrom({ [names.access]: 'jwt' })).toBe('session_expired');
		});

		it('reports session_revoked when the session is no longer live', async () => {
			sessions.findLiveById.mockResolvedValue(null);
			expect(await reasonFrom({ [names.access]: 'jwt' })).toBe('session_revoked');
		});

		it('reports session_revoked for a stale tokenVersion', async () => {
			sessions.findLiveById.mockResolvedValue(liveSession);
			customerAuth.findAuthStateById.mockResolvedValue({
				id: 'cus_a',
				status: 'active',
				tokenVersion: 2,
			});
			expect(await reasonFrom({ [names.access]: 'jwt' })).toBe('session_revoked');
		});

		it('reports permissions_changed for a stale permissionsVersion on admin sessions', async () => {
			sessions.findLiveById.mockResolvedValue({
				...liveSession,
				userId: 'adm_a',
				audience: 'admin',
			});
			auth.verifyToken.mockResolvedValue({
				sub: 'adm_a',
				sid: 'sess_a',
				aud: 'admin',
				tokenVersion: 1,
				permissionsVersion: 1,
			});
			adminAuth.findAuthStateById.mockResolvedValue({
				id: 'adm_a',
				status: 'active',
				role: 'staff',
				permissions: [],
				tokenVersion: 1,
				permissionsVersion: 9,
			});
			expect(await reasonFrom({ [names.access]: 'jwt' })).toBe('permissions_changed');
		});

		it('reports account_inactive when the account is suspended', async () => {
			sessions.findLiveById.mockResolvedValue(liveSession);
			customerAuth.findAuthStateById.mockResolvedValue({
				id: 'cus_a',
				status: 'disabled',
				tokenVersion: 1,
			});
			expect(await reasonFrom({ [names.access]: 'jwt' })).toBe('account_inactive');
		});

		/**
		 * The audience boundary must stay invisible. An admin cookie probing a storefront
		 * surface has to be answered exactly as if no cookie were sent at all, or the reason
		 * itself becomes the probe that the audience check exists to prevent.
		 */
		it('reports session_missing — not a distinct reason — for a foreign audience', async () => {
			sessions.findLiveById.mockResolvedValue(liveSession);
			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation((key: string) =>
				key === AUDIENCE_KEY ? 'admin' : undefined,
			);

			const foreign = await reasonFrom({ [names.access]: 'jwt' });
			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation(() => undefined);

			expect(foreign).toBe('session_missing');
			expect(foreign).toBe(await reasonFrom({}));
		});
	});

	/**
	 * Effective permissions (Users and Roles, 23 Dec 2026): a person holds what their role and their extras give, and
	 * nothing from a list on the account itself. One answer, worked out for every admin request.
	 */
	describe('effective permissions', () => {
		const PERMISSION_KEY = 'auth:permissions';

		/** Makes the route demand a permission; everything else stays unrequired. */
		const requiring = (...permissions: string[]) => {
			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation((key: string) =>
				key === PERMISSION_KEY ? permissions : undefined,
			);
		};

		/** `old`: the account's own list from before the roles build, which gives nothing now. */
		const staffUser = (old: string[] = []) => ({
			id: 'adm_a',
			status: 'active',
			role: 'staff',
			permissions: old,
			tokenVersion: 1,
			permissionsVersion: 1,
		});
		const roleGives = (permissions: string[], over: object = {}) => {
			assignments.listActiveForUser.mockResolvedValue([
				{ id: 'ura_1', userId: 'adm_a', roleId: 'r1', revokedAt: null },
			]);
			roles.listAll.mockResolvedValue([
				{ id: 'r1', key: 'packer', isSystem: false, baseRole: 'staff', permissions, ...over },
			]);
		};
		/** A signed-in request, and what the guard attaches to it. */
		const admitting = () => {
			const request = { cookies: { [names.access]: 'jwt' }, headers: {} } as {
				principal?: { permissions: string[]; administrator?: boolean };
			};
			const context = {
				getHandler: () => ({}),
				getClass: () => ({}),
				switchToHttp: () => ({ getRequest: () => request }),
			} as unknown as ExecutionContext;
			return { context, request };
		};
		const extrasGive = (...codes: string[]) =>
			extras.listLiveForUser.mockResolvedValue(
				codes.map((code) => ({ id: `xp_${code}`, userId: 'adm_a', code, takenAwayAt: null })),
			);

		beforeEach(() => {
			sessions.findLiveById.mockResolvedValue({
				...liveSession,
				userId: 'adm_a',
				audience: 'admin',
			});
			auth.verifyToken.mockResolvedValue({
				sub: 'adm_a',
				sid: 'sess_a',
				aud: 'admin',
				tokenVersion: 1,
				permissionsVersion: 1,
			});
			assignments.listActiveForUser.mockResolvedValue([]);
			roles.listAll.mockResolvedValue([]);
			extras.listLiveForUser.mockResolvedValue([]);
		});

		afterEach(() => {
			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation(() => undefined);
		});

		/** Every admin request reads the same answer, so a handler that looks at it never reads an old list. */
		it('works out what the person holds when no permission is required, reading no role for someone without one', async () => {
			adminAuth.findAuthStateById.mockResolvedValue(staffUser(['admin_user.index']));
			extrasGive('order.index');
			const { context, request } = admitting();
			await expect(guardWith().canActivate(context)).resolves.toBe(true);
			expect([request.principal?.permissions, request.principal?.administrator]).toEqual([
				['order.index'],
				false,
			]);
			expect(roles.listAll).not.toHaveBeenCalled();
		});

		it('fails the request, never open, when what they hold cannot be read', async () => {
			adminAuth.findAuthStateById.mockResolvedValue(staffUser());
			assignments.listActiveForUser.mockRejectedValue(new Error('no database'));
			await expect(guardWith().canActivate(contextFor({ [names.access]: 'jwt' }))).rejects.toThrow('no database');
		});

		/**
		 * Revision 6 browser check: a route that reads the person's permissions without asking for one (the worklist)
		 * gets the same union, so an owner whose access comes from the Administrator role sees their rows.
		 */
		it('works out the full permissions for a route that says it reads them, and refuses nothing there', async () => {
			adminAuth.findAuthStateById.mockResolvedValue(staffUser([]));
			roleGives(['setting.edit']);
			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation((key: string) =>
				key === 'auth:resolve-permissions' ? true : undefined,
			);
			const { context, request } = admitting();

			await expect(guardWith().canActivate(context)).resolves.toBe(true);
			expect(request.principal?.permissions).toEqual(['setting.edit']);
		});

		it('honours an extra permission with no role at all, and never the account’s old own list', async () => {
			requiring('admin_user.index');
			adminAuth.findAuthStateById.mockResolvedValue(staffUser(['admin_user.index']));
			await expect(guardWith().canActivate(contextFor({ [names.access]: 'jwt' }))).rejects.toThrow(
				'Insufficient permissions',
			);
			extrasGive('admin_user.index');
			await expect(guardWith().canActivate(contextFor({ [names.access]: 'jwt' }))).resolves.toBe(true);
		});

		/** AC A: a list is met by any one of its codes; every argument must still be met. */
		it('meets a list of codes with any one of them, and refuses when none is held', async () => {
			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation((key: string) =>
				key === PERMISSION_KEY ? [['attendance.index', 'attendance.export']] : undefined,
			);
			adminAuth.findAuthStateById.mockResolvedValue(staffUser());
			extrasGive('attendance.export');
			await expect(guardWith().canActivate(contextFor({ [names.access]: 'jwt' }))).resolves.toBe(true);

			adminAuth.findAuthStateById.mockResolvedValue(staffUser());
			extrasGive('attendance.use');
			await expect(guardWith().canActivate(contextFor({ [names.access]: 'jwt' }))).rejects.toThrow(
				'Insufficient permissions',
			);

			(reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation((key: string) =>
				key === PERMISSION_KEY ? [['attendance.index', 'attendance.export'], 'accounts.index'] : undefined,
			);
			adminAuth.findAuthStateById.mockResolvedValue(staffUser());
			extrasGive('attendance.index');
			await expect(guardWith().canActivate(contextFor({ [names.access]: 'jwt' }))).rejects.toThrow(
				'Insufficient permissions',
			);
		});

		it('refuses when neither source grants the permission', async () => {
			adminAuth.findAuthStateById.mockResolvedValue(staffUser([]));
			requiring('admin_user.index');

			await expect(guardWith().canActivate(contextFor({ [names.access]: 'jwt' }))).rejects.toThrow(
				'Insufficient permissions',
			);
		});

		it('honours a permission that only an active assignment grants', async () => {
			adminAuth.findAuthStateById.mockResolvedValue(staffUser([]));
			roleGives(['admin_user.index']);
			requiring('admin_user.index');

			await expect(guardWith().canActivate(contextFor({ [names.access]: 'jwt' }))).resolves.toBe(true);
		});

		/**
		 * The escalation guard, at the layer that enforces it. A surviving admin-tier
		 * assignment must not hand a demoted operator their old authority back.
		 */
		it('refuses a permission from a role above the holder’s tier', async () => {
			adminAuth.findAuthStateById.mockResolvedValue(staffUser([]));
			roleGives(['role.destroy'], { baseRole: 'admin' });
			requiring('role.destroy');

			await expect(guardWith().canActivate(contextFor({ [names.access]: 'jwt' }))).rejects.toThrow(
				'Insufficient permissions',
			);
		});

		it('survives an assignment whose role has been deleted', async () => {
			adminAuth.findAuthStateById.mockResolvedValue(staffUser());
			assignments.listActiveForUser.mockResolvedValue([
				{ id: 'ura_1', userId: 'adm_a', roleId: 'gone', revokedAt: null },
			]);
			extrasGive('admin_user.index');
			requiring('admin_user.index');

			await expect(guardWith().canActivate(contextFor({ [names.access]: 'jwt' }))).resolves.toBe(true);
		});
	});
});
