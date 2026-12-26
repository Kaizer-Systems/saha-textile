import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { PERMISSIONS_NOT_IN_USE, PERMISSION_CODES } from '@saha-textile/contracts/values';
import { describe, expect, it } from 'vitest';

import {
	PERMISSIONS_NEEDING_CARE,
	PERMISSION_MODULES,
	byModule,
	moduleHintKey,
	moduleNameKey,
	moduleOf,
	notInUse,
	permissionCoversKey,
	permissionNameKey,
	unplaced,
} from './permission-modules';

/** The role page's modules (Users and Roles brief, rounds 1 and 2): every permission once, in plain words. */

const words = (language: 'en' | 'bn'): Record<string, string> =>
	JSON.parse(readFileSync(resolve(__dirname, `../../../../public/assets/i18n/${language}.json`), 'utf8')) as Record<
		string,
		string
	>;

describe('the modules of the role page', () => {
	it('place every permission of the registry exactly once, and none the registry does not know', () => {
		const placed = PERMISSION_MODULES.flatMap((module) => [...module.codes]);
		expect(new Set(placed).size).toBe(placed.length);
		expect([...placed].sort()).toEqual([...PERMISSION_CODES].sort());
		expect(unplaced(PERMISSION_CODES)).toEqual([]);
	});

	it('name a permission no module places, so the role page can still show it', () => {
		expect(unplaced(['role.index', 'loom.weave', 'cash.count'])).toEqual(['loom.weave']);
		expect(moduleOf('loom.weave')).toBeNull();
		expect(moduleOf('role.index')).toBe('users');
		expect(moduleOf('mailbox.use')).toBe('inbox');
	});

	it.each(['en', 'bn'] as const)(
		'have their words in %s: modules, hints, names and what a tick covers',
		(language) => {
			const have = words(language);
			const wanted = [
				...PERMISSION_MODULES.flatMap((module) => [
					moduleNameKey(module.key),
					moduleHintKey(module.key),
					...module.scope.map((scope) => `perm_scope_${scope}`),
				]),
				...PERMISSION_CODES.map(permissionNameKey),
				...PERMISSION_CODES.map(permissionCoversKey).filter((key) => key !== null),
			];
			expect(wanted.filter((key) => !have[key]?.trim())).toEqual([]);
		},
	);

	it('say what a tick covers only where the name leaves something to say', () => {
		const have = words('en');
		const covered = PERMISSION_CODES.map(permissionCoversKey).filter((key) => key !== null);
		expect(permissionCoversKey('setting.index')).toBe('perm_covers_setting_index');
		expect(permissionCoversKey('category.create')).toBeNull();
		// A line written and never shown would be words nobody reads.
		expect(
			Object.keys(have)
				.filter((key) => key.startsWith('perm_covers_'))
				.sort(),
		).toEqual([...covered].sort());
	});

	it('mark the permissions needing care, all of them known, and those nothing uses yet', () => {
		const known = new Set<string>(PERMISSION_CODES);
		expect([...PERMISSIONS_NEEDING_CARE].filter((code) => !known.has(code))).toEqual([]);
		expect(PERMISSIONS_NEEDING_CARE.has('admin_user_role.assign')).toBe(true);
		expect(PERMISSIONS_NEEDING_CARE.has('role.index')).toBe(false);
		expect(PERMISSION_CODES.filter(notInUse).sort()).toEqual([...PERMISSIONS_NOT_IN_USE].sort());
	});

	it('gather the permissions someone holds, module by module in page order, leaving empty modules out', () => {
		const users = PERMISSION_MODULES.find((module) => module.key === 'users');
		expect(byModule(['role.create', 'mailbox.use', 'admin_user.index', 'loom.weave'])).toEqual([
			{ key: 'inbox', total: 2, codes: ['mailbox.use'] },
			{ key: 'users', total: users?.codes.length, codes: ['admin_user.index', 'role.create'] },
		]);
		expect(byModule([])).toEqual([]);
	});
});
