import type { Role } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	extrasNeedingSee,
	extrasWithSee,
	isAdministratorRole,
	mayActOnPerson,
	mayGivePermissions,
	mayGiveRole,
	mayWriteRole,
	seeOf,
	seesToKeep,
	wouldLeaveNoAdministrator,
	type Giver,
} from '../src/auth/grant-rules';
import { SUPER_ADMIN_ROLE_KEY } from '../src/media/library';

/** The grant rules (Users and Roles, approved 22 Dec 2026): you give only what you hold yourself. */

const REGISTRY = ['order.index', 'order.edit', 'order.refund', 'product.index', 'product.edit', 'backup.run'] as const;
const NOT_IN_USE = ['product.index'];

const manager: Giver = { administrator: false, level: 'admin', permissions: new Set(['order.index', 'order.edit']) };
const clerk: Giver = { administrator: false, level: 'staff', permissions: ['order.index'] };
const owner: Giver = { administrator: true, level: 'admin', permissions: [] };

describe('giving permissions', () => {
	it('gives only what the giver holds, unless they are an Administrator', () => {
		expect(mayGivePermissions(manager, ['order.edit'], [])).toBeNull();
		expect(mayGivePermissions(clerk, ['order.index'], [])).toBeNull();
		expect(mayGivePermissions(clerk, ['order.index', 'order.edit'], [])).toBe('grant_beyond_own');
		expect(mayGivePermissions(owner, ['order.refund'], [])).toBeNull();
	});

	it('gives a permission nothing uses to nobody, an Administrator included', () => {
		expect(mayGivePermissions(owner, ['product.index'], NOT_IN_USE)).toBe('permission_not_in_use');
	});
});

describe('the See an extra needs (owner, 24 Dec 2026)', () => {
	it('is the module’s own, when it is known and in use', () => {
		expect(seeOf('order.refund', REGISTRY, NOT_IN_USE)).toBe('order.index');
		expect(seeOf('order.index', REGISTRY, NOT_IN_USE)).toBeNull();
		expect(seeOf('product.edit', REGISTRY, NOT_IN_USE)).toBeNull();
		expect(seeOf('backup.run', REGISTRY, NOT_IN_USE)).toBeNull();
	});

	it('comes with the extra, once, unless the person holds it', () => {
		expect(extrasWithSee(['order.edit', 'order.refund'], [], REGISTRY, [])).toEqual([
			'order.edit',
			'order.refund',
			'order.index',
		]);
		expect(extrasWithSee(['order.edit'], new Set(['order.index']), REGISTRY, [])).toEqual(['order.edit']);
		expect(extrasWithSee(['order.index', 'order.edit', 'order.edit'], [], REGISTRY, [])).toEqual([
			'order.index',
			'order.edit',
		]);
	});

	it('cannot be taken away while an extra needs it, unless the role gives it', () => {
		const extras = ['order.refund', 'product.edit'] as const;
		expect(extrasNeedingSee('order.index', extras, [], REGISTRY, [])).toEqual(['order.refund']);
		expect(extrasNeedingSee('order.index', extras, ['order.index'], REGISTRY, [])).toEqual([]);
	});

	it('is kept when a role change would take it from under an extra', () => {
		expect(seesToKeep(['order.refund'], ['order.index'], [], REGISTRY, [])).toEqual(['order.index']);
		expect(seesToKeep(['order.refund'], ['order.index'], ['order.index'], REGISTRY, [])).toEqual([]);
		// It was not there before, or is an extra of its own: there is nothing to keep.
		expect(seesToKeep(['order.refund'], [], [], REGISTRY, [])).toEqual([]);
		expect(seesToKeep(['order.index', 'order.refund'], ['order.index'], [], REGISTRY, [])).toEqual([]);
	});
});

describe('giving, making and changing roles', () => {
	type GivenRole = Pick<Role, 'key' | 'isSystem' | 'baseRole' | 'permissions'>;
	const role: GivenRole = { key: 'store_manager', isSystem: false, baseRole: 'staff', permissions: ['order.index'] };
	const administratorRole: GivenRole = {
		key: SUPER_ADMIN_ROLE_KEY,
		isSystem: true,
		baseRole: 'admin',
		permissions: [],
	};

	it('knows the Administrator role by its key and that the system made it', () => {
		expect(isAdministratorRole(administratorRole)).toBe(true);
		expect(isAdministratorRole({ ...administratorRole, isSystem: false })).toBe(false);
		expect(isAdministratorRole({ ...administratorRole, key: 'staff' })).toBe(false);
	});

	it('gives a role within the giver’s level whose every permission they hold', () => {
		expect(mayGiveRole(clerk, role)).toBeNull();
		expect(mayGiveRole(clerk, { ...role, baseRole: 'admin' })).toBe('grant_above_own_level');
		expect(mayGiveRole(clerk, { ...role, permissions: ['order.edit'] })).toBe('grant_beyond_own');
		expect(mayGiveRole(manager, administratorRole)).toBe('administrator_role_by_administrator_only');
		expect(mayGiveRole(owner, administratorRole)).toBeNull();
	});

	it('writes a role by the same rules, looking only at what is added, and never a system role', () => {
		expect(mayWriteRole(clerk, null, { baseRole: 'staff', permissions: ['order.index'] }, [])).toBeNull();
		expect(mayWriteRole(clerk, null, { baseRole: 'staff', permissions: ['order.edit'] }, [])).toBe(
			'grant_beyond_own',
		);
		expect(
			mayWriteRole(
				clerk,
				{ isSystem: false, permissions: ['order.edit'] },
				{ baseRole: 'staff', permissions: ['order.edit', 'order.index'] },
				[],
			),
		).toBeNull();
		expect(mayWriteRole(clerk, null, { baseRole: 'admin', permissions: [] }, [])).toBe('grant_above_own_level');
		expect(mayWriteRole(owner, null, { baseRole: 'admin', permissions: ['order.edit'] }, [])).toBeNull();
		expect(
			mayWriteRole(owner, { isSystem: true, permissions: [] }, { baseRole: 'admin', permissions: [] }, []),
		).toBe('system_role_closed');
	});
});

describe('changing a person', () => {
	it('is refused for someone who holds more than the one acting', () => {
		const person = { administrator: false, level: 'staff' as const, permissions: ['order.index'] };
		expect(mayActOnPerson(clerk, person)).toBeNull();
		expect(mayActOnPerson(clerk, { ...person, permissions: ['order.edit'] })).toBe('person_above_you');
		expect(mayActOnPerson(clerk, { ...person, level: 'admin' })).toBe('person_above_you');
		expect(mayActOnPerson(manager, { ...person, administrator: true })).toBe('person_above_you');
		expect(mayActOnPerson(owner, { ...person, administrator: true })).toBeNull();
	});

	it('never lets the last active Administrator go', () => {
		expect(wouldLeaveNoAdministrator(['adm_1'], 'adm_1')).toBe(true);
		expect(wouldLeaveNoAdministrator([], 'adm_1')).toBe(true);
		expect(wouldLeaveNoAdministrator(['adm_1', 'adm_2'], 'adm_1')).toBe(false);
	});
});
