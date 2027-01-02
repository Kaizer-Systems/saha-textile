import { describe, expect, it } from 'vitest';

import { AdminUserAuthorityResponse, AdminUserUpdate } from '../src/admin-user';

const COPY = '2026-12-30T06:00:00.000Z';

/** Edit user's Save: only what was changed, and always the copy of the account it was changed from. */
describe('AdminUserUpdate', () => {
	it('takes any of the parts, the names trimmed and a surname left out as none', () => {
		const sent = { expectedUpdatedAt: COPY, name: { firstName: ' Test ' }, status: 'disabled', roleId: 'role_1' };
		expect(AdminUserUpdate.parse(sent)).toEqual({ ...sent, name: { firstName: 'Test', surname: '' } });
		expect(AdminUserUpdate.parse({ expectedUpdatedAt: null })).toEqual({ expectedUpdatedAt: null });
	});

	it('refuses a save that names no copy, of the account or of the locations', () => {
		const places = { worksAt: [], looksAt: [], homeLocationId: null, everyPlace: 'none' };
		expect(AdminUserUpdate.safeParse({ roleId: 'role_1' }).success).toBe(false);
		expect(AdminUserUpdate.safeParse({ expectedUpdatedAt: COPY, places }).success).toBe(false);
		expect(
			AdminUserUpdate.safeParse({ expectedUpdatedAt: COPY, places: { ...places, expectedUpdatedAt: null } })
				.success,
		).toBe(true);
	});

	it('refuses an empty first name, and any status but on and off', () => {
		for (const wrong of [{ name: { firstName: '  ' } }, { status: 'locked' }, { status: 'deleted' }])
			expect(AdminUserUpdate.safeParse({ expectedUpdatedAt: COPY, ...wrong }).success).toBe(false);
	});
});

describe('AdminUserAuthorityResponse', () => {
	it('says which copy of the account and of the locations it is, and reads an older answer as none', () => {
		const copies = AdminUserAuthorityResponse.pick({ updatedAt: true, places: true });
		const places = { worksAt: [], looksAt: [], homeLocationId: null, everyPlace: 'none' };
		expect(copies.parse({})).toEqual({ updatedAt: null, places: null });
		expect(copies.parse({ updatedAt: COPY, places })).toEqual({
			updatedAt: COPY,
			places: { ...places, updatedAt: null },
		});
	});
});
