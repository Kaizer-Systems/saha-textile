import type { Role, AdminUserRoleAssignment } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { isAdministrator, isWithinTier, resolveEffectivePermissions } from '../src/auth/effective-permissions';

const role = (overrides: Partial<Role> & Pick<Role, 'id'>): Role => ({
	key: `role-${overrides.id}`,
	label: 'Role',
	description: null,
	baseRole: 'staff',
	permissions: [],
	isSystem: false,
	createdAt: '2026-01-01T00:00:00.000Z',
	updatedAt: '2026-01-01T00:00:00.000Z',
	...overrides,
});

const assignment = (roleId: string, overrides: Partial<AdminUserRoleAssignment> = {}): AdminUserRoleAssignment => ({
	id: `ura_${roleId}`,
	userId: 'adm_1',
	roleId,
	assignedByUserId: null,
	assignedAt: '2026-01-01T00:00:00.000Z',
	revokedAt: null,
	revokedByUserId: null,
	revokeReason: null,
	...overrides,
});

/** Extra permissions in force, as the resolver reads them (a person's own records since the Users and Roles build). */
const extras = (...codes: string[]) => codes.map((code) => ({ code: code as never, takenAwayAt: null }));

describe('tier ordering', () => {
	it('ranks staff below admin', () => {
		expect(isWithinTier('staff', 'admin')).toBe(true);
		expect(isWithinTier('admin', 'admin')).toBe(true);
		expect(isWithinTier('admin', 'staff')).toBe(false);
		expect(isWithinTier('staff', 'staff')).toBe(true);
	});

	/**
	 * Alphabetically `'admin' < 'staff'`, so a string comparison would invert the hierarchy
	 * while still looking like a comparison. This pins the table instead.
	 */
	it('does not fall back to alphabetical order', () => {
		expect(isWithinTier('admin', 'staff')).toBe(false);
		expect(isWithinTier('staff', 'admin')).toBe(true);
	});
});

describe('resolveEffectivePermissions', () => {
	/** The equivalence that makes introducing assignments safe: no assignments, no change. */
	it('returns exactly the extras when there are no assignments', () => {
		expect(
			resolveEffectivePermissions({
				role: 'admin',
				extras: extras('admin_user.index', 'product.index'),
				assignments: [],
				roles: [],
			}),
		).toEqual(['admin_user.index', 'product.index']);
	});

	it('adds the permissions of an active assignment', () => {
		const editor = role({ id: 'r1', permissions: ['product.create', 'product.index'] });

		expect(
			resolveEffectivePermissions({
				role: 'staff',
				extras: extras('admin_user.index'),
				assignments: [assignment('r1')],
				roles: [editor],
			}),
		).toEqual(['admin_user.index', 'product.create', 'product.index']);
	});

	it('never removes an extra — assignments only add', () => {
		const narrow = role({ id: 'r1', permissions: ['tag.index'] });

		const result = resolveEffectivePermissions({
			role: 'staff',
			extras: extras('admin_user.index', 'order.index'),
			assignments: [assignment('r1')],
			roles: [narrow],
		});

		expect(result).toContain('admin_user.index');
		expect(result).toContain('order.index');
	});

	it('deduplicates and sorts, so two equivalent inputs give one answer', () => {
		const overlapping = role({ id: 'r1', permissions: ['admin_user.index', 'tag.index'] });

		expect(
			resolveEffectivePermissions({
				role: 'staff',
				extras: extras('admin_user.index'),
				assignments: [assignment('r1')],
				roles: [overlapping],
			}),
		).toEqual(['admin_user.index', 'tag.index']);
	});

	it('ignores a revoked assignment even when it is handed one', () => {
		const powerful = role({ id: 'r1', permissions: ['role.destroy'] });

		expect(
			resolveEffectivePermissions({
				role: 'admin',
				extras: extras(),
				assignments: [assignment('r1', { revokedAt: '2026-02-01T00:00:00.000Z' })],
				roles: [powerful],
			}),
		).toEqual([]);
	});

	it('ignores an assignment whose role no longer exists', () => {
		expect(
			resolveEffectivePermissions({
				role: 'admin',
				extras: extras('admin_user.index'),
				assignments: [assignment('deleted-role')],
				roles: [],
			}),
		).toEqual(['admin_user.index']);
	});

	/**
	 * The escalation guard. A surviving admin-tier assignment must not restore authority to
	 * somebody who has been demoted, or the demotion would look applied and change nothing.
	 */
	it('refuses to let a role grant above the holder’s own tier', () => {
		const adminRole = role({
			id: 'r1',
			baseRole: 'admin',
			permissions: ['role.destroy', 'admin_user_role.assign'],
		});

		expect(
			resolveEffectivePermissions({
				role: 'staff',
				extras: extras('admin_user.index'),
				assignments: [assignment('r1')],
				roles: [adminRole],
			}),
		).toEqual(['admin_user.index']);
	});

	it('allows a role at or below the holder’s tier', () => {
		const staffRole = role({ id: 'r1', baseRole: 'staff', permissions: ['order.index'] });

		expect(
			resolveEffectivePermissions({
				role: 'admin',
				extras: extras(),
				assignments: [assignment('r1')],
				roles: [staffRole],
			}),
		).toEqual(['order.index']);
	});

	it('combines several active assignments', () => {
		const a = role({ id: 'r1', permissions: ['order.index'] });
		const b = role({ id: 'r2', permissions: ['refund.index'] });

		expect(
			resolveEffectivePermissions({
				role: 'staff',
				extras: extras(),
				assignments: [assignment('r1'), assignment('r2')],
				roles: [a, b],
			}),
		).toEqual(['order.index', 'refund.index']);
	});
});

describe('roles given twice, extras taken away, and Administrators', () => {
	it('counts a role once however often it was given, and never an extra taken away', () => {
		const seller = role({ id: 'r1', permissions: ['order.index'] as never });
		expect(
			resolveEffectivePermissions({
				role: 'staff',
				assignments: [assignment('r1'), assignment('r1', { id: 'ura_again' })],
				roles: [seller],
				extras: [
					...extras('order.edit'),
					{ code: 'order.refund' as never, takenAwayAt: '2026-12-20T10:00:00.000Z' },
				],
			}),
		).toEqual(['order.edit', 'order.index']);
	});

	it('knows an active account holding the system’s Administrator role', () => {
		const administrator = role({ id: 'r0', key: 'administrator', baseRole: 'admin', isSystem: true });
		const person = {
			role: 'admin' as const,
			status: 'active',
			assignments: [assignment('r0')],
			roles: [administrator],
		};
		expect(isAdministrator(person)).toBe(true);
		expect(isAdministrator({ ...person, status: 'suspended' })).toBe(false);
		expect(isAdministrator({ ...person, roles: [{ ...administrator, isSystem: false }] })).toBe(false);
		expect(isAdministrator({ ...person, roles: [{ ...administrator, key: 'manager' }] })).toBe(false);
	});
});
