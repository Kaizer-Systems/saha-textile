import { ExtraAlreadyGivenError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AT, office, roleOf } from './office-memory';

/** What the store manager of the office holds. */
const KEEPS = [
	'admin_user.index',
	'admin_user.update',
	'order.index',
	'product.index',
	'product.edit',
	'location.edit',
] as const;

/**
 * Who may change what a person holds (Users and Roles, 23 Dec 2026): one role per person whose level is the role's,
 * extras that only add, only what the giver holds, never a person above them, never the last Administrator. Every
 * change is one transaction with its own audit row, and a change already in place writes nothing.
 */
describe('AdminUsersService', () => {
	describe('no delegation above self', () => {
		it('refuses to grant a role above the actor’s own tier', async () => {
			const o = office();
			o.roles.set('r1', roleOf({ id: 'r1', baseRole: 'admin' }));
			expect(await o.refused(o.users.setRole('keeper', 'packer', 'r1', null))).toBe('grant_above_own_level');
			expect(o.assignmentsRepo.assign).not.toHaveBeenCalled();
		});

		it('gives a role above the person’s own tier, and the person’s level follows it (Q4)', async () => {
			const o = office();
			o.roles.set(
				'r1',
				roleOf({ id: 'r1', key: 'accounts-head', baseRole: 'admin', permissions: ['order.index'] }),
			);
			const after = await o.users.setRole('boss', 'packer', 'r1', 'req_1');
			expect([after.role, after.roles.map((role) => role.key), after.administrator]).toEqual([
				'admin',
				['accounts-head'],
				false,
			]);
			expect(o.people.get('packer')?.permissionsVersion).toBe(2);
		});

		/** Without the subset rule somebody could hand out a role carrying permissions they do not hold themselves. */
		it('refuses to grant permissions the actor does not hold', async () => {
			const o = office();
			o.roles.set('r1', roleOf({ id: 'r1', permissions: ['payroll.index'] }));
			expect(await o.refused(o.users.setRole('keeper', 'packer', 'r1', null))).toBe('grant_beyond_own');
			expect(o.assignmentsRepo.assign).not.toHaveBeenCalled();
		});

		/** A refusal must not double as a map of the permission space for somebody probing. */
		it('does not name the permissions the actor lacks', async () => {
			const o = office();
			o.roles.set('r1', roleOf({ id: 'r1', permissions: ['payroll.index'] }));
			const refusal = await o.users
				.setRole('keeper', 'packer', 'r1', null)
				.catch((error: { getResponse(): unknown }) => JSON.stringify(error.getResponse()));
			expect(refusal).toContain('You can give only the permissions you hold yourself.');
			expect(refusal).not.toContain('payroll');
		});

		it('allows a grant fully within the actor’s authority, ending the role held before, with one audit row', async () => {
			const o = office();
			o.roles.set('r1', roleOf({ id: 'r1', key: 'counter', permissions: ['product.index'] }));
			const after = await o.users.setRole('keeper', 'packer', 'r1', 'req_1');
			expect([after.roles.map((role) => role.key), after.effectivePermissions]).toEqual([
				['counter'],
				['product.index'],
			]);
			expect(
				o.held.filter((row) => row.userId === 'packer').map((row) => [row.roleId, row.revokeReason]),
			).toEqual([
				['r_packer', 'role_changed'],
				['r1', null],
			]);
			expect(o.rows).toMatchObject([
				{
					action: 'admin.user.role.assign',
					actorUserId: 'keeper',
					targetUserId: 'packer',
					requestId: 'req_1',
					retentionTier: 'financial_security',
					diffs: [
						{ field: 'roleKey', before: 'packer', after: 'counter' },
						{ field: 'baseRole', before: 'staff', after: 'staff' },
					],
				},
			]);
		});

		it('gives a first role to someone who had none', async () => {
			const o = office();
			o.hire('new', null);
			await o.users.setRole('boss', 'new', 'r_packer', null);
			expect(o.rows[0]?.diffs[0]).toEqual({ field: 'roleKey', before: null, after: 'packer' });
		});

		it('writes nothing when the role is already theirs, so pressing Save twice is one change', async () => {
			const o = office();
			await o.users.setRole('boss', 'packer', 'r_packer', null);
			expect([o.assignmentsRepo.assign.mock.calls.length, o.rows]).toEqual([0, []]);
		});

		it('leaves alone a person who holds more than the actor, and a role gone meanwhile', async () => {
			const o = office();
			o.extra('packer', 'payroll.index');
			expect(await o.refused(o.users.setRole('keeper', 'packer', 'r_store', null))).toBe('person_above_you');
			expect(await o.refused(o.users.setRole('keeper', 'boss', 'r_packer', null))).toBe('person_above_you');
			expect(await o.refused(o.users.setRole('boss', 'packer', 'gone', null))).toBe('role_not_found');
			o.rolesRepo.markHoldersChanging.mockResolvedValueOnce(false);
			expect(await o.refused(o.users.setRole('boss', 'packer', 'r_store', null))).toBe('role_not_found');
		});
	});

	describe('last-administrator protection', () => {
		it('refuses to revoke, change or switch off the final live Administrator', async () => {
			const o = office();
			expect(await o.refused(o.users.revokeRole('boss', 'boss', 'r_admin', null))).toBe('last_administrator');
			expect(await o.refused(o.users.setRole('boss', 'boss', 'r_packer', null))).toBe('last_administrator');
			o.hire('second', 'r_admin', { status: 'disabled' });
			expect(await o.refused(o.users.setStatus('boss', 'second', 'disabled', null, null))).toBe('not refused');
			expect(o.assignmentsRepo.revoke).not.toHaveBeenCalled();
		});

		it('allows the revocation once somebody else also holds it', async () => {
			const o = office();
			o.hire('second', 'r_admin');
			const after = await o.users.revokeRole('second', 'boss', 'r_admin', null);
			expect([after.roles, after.administrator]).toEqual([[], false]);
			expect(o.people.get('boss')?.permissionsVersion).toBe(2);
			// The change first writes the Administrator role's own record, so two of them can't both commit.
			expect(o.rolesRepo.markHoldersChanging).toHaveBeenCalledWith('r_admin', expect.anything());
			expect(await o.refused(o.users.setRole('second', 'second', 'r_packer', null))).toBe('last_administrator');
		});

		it('does not guard a non-admin role, nor an office where the Administrator role was never seeded', async () => {
			const o = office();
			await o.users.revokeRole('boss', 'packer', 'r_packer', null);
			expect(o.rows.map((row) => row.diffs)).toEqual([[{ field: 'roleKey', before: 'packer' }]]);
			o.roles.delete('r_admin');
			await expect(o.access.assertAdministratorRemains('boss', {} as never)).resolves.toBeUndefined();
			expect(await o.access.administratorRole()).toBeNull();
		});

		it('refuses to disable the last administrator, and not a user who holds no admin authority', async () => {
			const o = office();
			o.hire('helper', 'r_store');
			o.roles.set('r_store', { ...(o.roles.get('r_store') as never as object), permissions: [] } as never);
			expect(await o.refused(o.users.setStatus('boss', 'boss', 'disabled', null, null))).toBe('own_account');
			await o.users.setStatus('boss', 'helper', 'disabled', null, null);
			expect(o.people.get('helper')?.status).toBe('disabled');
			// A second Administrator may switch the first off, and is then the last one.
			o.hire('second', 'r_admin');
			await o.users.setStatus('second', 'boss', 'disabled', null, null);
			o.people.set('boss', { ...(o.people.get('boss') as never as object), status: 'active' } as never);
			o.usersRepo.activeAmong.mockResolvedValueOnce(['second']);
			expect(await o.refused(o.users.setStatus('boss', 'second', 'disabled', null, null))).toBe(
				'last_administrator',
			);
		});
	});

	describe('offboarding', () => {
		it('revokes every session as well as bumping the token version', async () => {
			const o = office();
			await o.users.setStatus('boss', 'packer', 'disabled', 'left the company', null);
			expect([o.people.get('packer')?.status, o.people.get('packer')?.tokenVersion]).toEqual(['disabled', 2]);
			expect(o.sessions.revokeAllForUser).toHaveBeenCalledWith('packer', 'disabled_user', expect.any(String));
			expect(o.rows).toMatchObject([
				{
					action: 'admin.user.status.change',
					diffs: [
						{ field: 'status', before: 'active', after: 'disabled' },
						{ field: 'reason', after: 'left the company' },
					],
				},
			]);
		});

		it('withdraws the invitations that person sent, and nobody else’s', async () => {
			const o = office();
			const invite = (id: string, invitedByUserId: string) =>
				({
					id,
					invitedByUserId,
					emailNormalized: `${id}@example.test`,
					acceptedAt: null,
					revokedAt: null,
				}) as never;
			o.invites.push(invite('i1', 'packer'), invite('i2', 'boss'), invite('i3', 'packer'));
			// Accepted at the same moment: there is nothing left to withdraw, and no row says otherwise.
			o.invitesRepo.revoke.mockResolvedValueOnce(false);
			await o.users.setStatus('boss', 'packer', 'disabled', null, null);
			expect(o.rows).toMatchObject([
				{
					action: 'admin.invite.revoke',
					entityType: 'adminInvite',
					entityId: 'i3',
					targetUserId: null,
					metadata: { reason: 'inviter_switched_off', inviterUserId: 'packer' },
				},
				{ action: 'admin.user.status.change' },
			]);
		});

		/** Re-enabling must not destroy sessions: there are none to destroy, and it is not a revocation. */
		it('does not revoke sessions when re-enabling an account', async () => {
			const o = office();
			o.hire('away', 'r_packer', { status: 'disabled' });
			await o.users.setStatus('boss', 'away', 'active', null, null);
			expect(o.people.get('away')).toMatchObject({ status: 'active', tokenVersion: 1 });
			expect(o.sessions.revokeAllForUser).not.toHaveBeenCalled();
		});

		/** The one action an operator cannot undo here: their next request would fail the account-active check. */
		it('refuses to let an actor disable their own account', async () => {
			const o = office();
			expect(await o.refused(o.users.setStatus('packer', 'packer', 'disabled', null, null))).toBe('own_account');
			expect(o.usersRepo.changeStatus).not.toHaveBeenCalled();
		});

		it('writes nothing when the status is already so, or was changed by someone else at that moment', async () => {
			const o = office();
			await o.users.setStatus('packer', 'packer', 'active', null, null);
			o.usersRepo.changeStatus.mockResolvedValueOnce(false);
			await o.users.setStatus('boss', 'packer', 'disabled', null, null);
			expect([o.rows, o.sessions.revokeAllForUser.mock.calls.length]).toEqual([[], 0]);
		});
	});

	describe('extra permissions (Q1, Q2)', () => {
		it('add only what the giver holds, each with its module’s See, once', async () => {
			const o = office();
			const after = await o.users.giveExtras('keeper', 'packer', ['product.edit'], 'req_1');
			expect(after.extras.map((extra) => [extra.code, extra.givenByName])).toEqual([
				['product.edit', 'keeper'],
				['product.index', 'keeper'],
			]);
			expect(o.rows).toMatchObject([
				{
					action: 'admin.user.extra.give',
					diffs: [{ field: 'extras', before: [], after: ['product.edit', 'product.index'] }],
					metadata: { reason: 'see_comes_with_an_extra', sees: ['product.index'] },
				},
			]);
			await o.users.giveExtras('keeper', 'packer', ['product.edit'], null);
			expect(o.rows).toHaveLength(1);
			await o.users.giveExtras('boss', 'keeper', ['payroll.index'], null);
			expect(o.rows[1]?.metadata).toEqual({});
			expect(await o.refused(o.users.giveExtras('keeper', 'packer', ['payroll.edit'], null))).toBe(
				'grant_beyond_own',
			);
			expect(await o.refused(o.users.giveExtras('boss', 'packer', ['tax.index'], null))).toBe(
				'permission_not_in_use',
			);
		});

		it('give what is still missing when another request gave one of them at the same moment', async () => {
			const o = office();
			o.extrasRepo.give.mockImplementationOnce(async (row) => {
				o.extra(row.userId, row.code);
				throw new ExtraAlreadyGivenError(row.userId, row.code);
			});
			const after = await o.users.giveExtras('boss', 'packer', ['product.index'], null);
			expect([after.extras.map((extra) => [extra.code, extra.givenByName]), o.rows]).toEqual([
				[['product.index', null]],
				[],
			]);
			const broken = new Error('database');
			o.extrasRepo.give.mockRejectedValueOnce(broken);
			await expect(o.users.giveExtras('boss', 'packer', ['payroll.index'], null)).rejects.toBe(broken);
		});

		it('are taken away one at a time, never a See another extra needs', async () => {
			const o = office();
			await o.users.giveExtras('boss', 'packer', ['product.edit'], null);
			expect(await o.refused(o.users.takeExtraAway('boss', 'packer', 'product.index', null))).toBe(
				'see_needed_by_extra',
			);
			const after = await o.users.takeExtraAway('boss', 'packer', 'product.edit', null);
			expect(after.extras.map((extra) => extra.code)).toEqual(['product.index']);
			expect(o.rows.at(-1)).toMatchObject({
				action: 'admin.user.extra.take_away',
				diffs: [{ before: ['product.edit', 'product.index'], after: ['product.index'] }],
			});
			expect(await o.refused(o.users.takeExtraAway('boss', 'packer', 'product.edit', null))).toBe(
				'extra_permission_not_held',
			);
		});

		it('keep their module’s See when the role that gave it is changed or taken away', async () => {
			const o = office();
			o.extra('keeper', 'order.edit');
			await o.users.revokeRole('boss', 'keeper', 'r_store', null);
			expect(await o.holds('keeper')).toEqual(expect.arrayContaining(['order.edit', 'order.index']));
			expect(o.rows.at(-1)).toMatchObject({
				action: 'admin.user.extra.give',
				metadata: { reason: 'see_kept_for_extras', sees: ['order.index'] },
			});
			// A second role given: the See is theirs already, so nothing more is written.
			await o.users.setRole('boss', 'keeper', 'r_packer', null);
			expect(o.actions().filter((action) => action === 'admin.user.extra.give')).toHaveLength(1);
		});
	});

	/** From before one role per person: taking one away counts what the other still gives. */
	it('writes no See for an extra whose module the person’s other role still shows', async () => {
		const o = office();
		o.roles.set('r_more', roleOf({ id: 'r_more', permissions: ['order.index'] }));
		o.give('packer', 'r_more');
		o.extra('packer', 'order.edit');
		const after = await o.users.revokeRole('boss', 'packer', 'r_packer', null);
		expect([after.effectivePermissions, o.actions()]).toEqual([
			['order.edit', 'order.index'],
			['admin.user.role.revoke'],
		]);
	});

	describe('names and staff IDs (B-22, R3)', () => {
		const named = (o: ReturnType<typeof office>, firstName: string, surname: string, by = 'boss') =>
			o.users.save(
				by,
				'packer',
				{ expectedUpdatedAt: o.people.get('packer')?.updatedAt as string, name: { firstName, surname } },
				null,
			);

		it('sets the name once with its audit row, gives a first staff ID, and tells every copy', async () => {
			const o = office();
			const after = await named(o, 'Test', 'Person');
			expect([after.displayName, after.staffId]).toEqual(['Test Person', expect.stringMatching(/^pete\d{4}$/)]);
			expect(o.rows).toMatchObject([
				{ action: 'admin.user.name.change', diffs: [{ before: 'packer', after: 'Test Person' }] },
				{
					action: 'admin.user.staff_id.give',
					diffs: [{ field: 'staffId', before: null, after: after.staffId }],
				},
			]);
			expect(o.signals.bump).toHaveBeenCalledTimes(1);
			// The same name again writes nothing, and an ID never changes with the name.
			expect((await named(o, 'Test', 'Person')).updatedAt).toBe(after.updatedAt);
			expect(o.rows).toHaveLength(2);
			expect((await named(o, 'Other', '')).staffId).toBe(after.staffId);
			expect(o.people.get('packer')?.displayName).toBe('Other');
			expect((await named(o, 'Other', '')).surname).toBe('');
			expect([o.rows.length, o.reservations.reserve.mock.calls.length]).toEqual([3, 1]);
		});

		it('gives an account that has names and no ID its ID, without a row for a name that stayed', async () => {
			const o = office();
			Object.assign(o.people.get('packer') as object, {
				firstName: 'Test',
				surname: 'Person',
				displayName: 'Test Person',
			});
			expect((await named(o, 'Test', 'Person')).staffId).toMatch(/^pete\d{4}$/);
			expect(o.actions()).toEqual(['admin.user.staff_id.give']);
		});

		it('writes nothing for a one-word name sent as it stands', async () => {
			const o = office();
			o.hire('asha', 'r_packer', { displayName: 'Asha', firstName: 'Asha', staffId: 'asha1234' });
			const name = { firstName: 'Asha', surname: '' };
			await o.users.save('boss', 'asha', { expectedUpdatedAt: AT, name }, null);
			expect([o.rows, o.people.get('asha')?.updatedAt]).toEqual([[], AT]);
		});

		it('writes no row for an ID another request gave first, and none for names in no English letter', async () => {
			const o = office();
			o.adminUsersRepo.setStaffId.mockResolvedValueOnce(false);
			await named(o, 'Test', 'Person');
			expect(o.actions()).toEqual(['admin.user.name.change']);
			expect(await o.refused(named(o, 'পরীক্ষা', ''))).toBe('staff_id_needs_english_name');
			expect([o.rows.length, o.people.get('packer')?.displayName]).toEqual([1, 'Test Person']);
		});

		it('claims no ID for somebody who may not change the person, or for nobody', async () => {
			const o = office();
			o.hire('above', 'r_store');
			o.extra('above', 'order.edit');
			o.hire('looks', 'r_packer');
			const name = { firstName: 'Test', surname: 'Person' };
			const by = (actor: string, target: string) =>
				o.refused(o.users.save(actor, target, { expectedUpdatedAt: AT, name }, null));
			expect([
				await by('keeper', 'above'),
				await by('looks', 'packer'),
				await by('nobody', 'packer'),
				await by('boss', 'nobody'),
			]).toEqual([
				'person_above_you',
				'Insufficient permissions',
				'Your account is not active',
				'user_not_found',
			]);
			expect([o.reservations.reserve.mock.calls.length, o.rows.length]).toEqual([0, 0]);
		});
	});

	describe('Edit user saved in one press', () => {
		/** Where a refusal points and its code, as the page reads them. */
		const at = async (work: Promise<unknown>): Promise<string> => {
			const error = await work.then(
				() => null,
				(reason: unknown) => reason,
			);
			const [issue] =
				(error as { getResponse?: () => { issues?: { path: string; code: string }[] } } | null)?.getResponse?.()
					.issues ?? [];
			return issue ? `${issue.path}: ${issue.code}` : String(error);
		};
		const places = (over: object = {}) => ({
			worksAt: ['loc_a'],
			looksAt: [],
			homeLocationId: 'loc_a',
			everyPlace: 'none' as const,
			expectedUpdatedAt: null,
			...over,
		});

		it('writes every part in one step, each with the audit row it has by itself', async () => {
			const o = office();
			const steps = vi.spyOn(o.transactions, 'withTransaction');
			const after = await o.users.save(
				'boss',
				'packer',
				{
					expectedUpdatedAt: AT,
					name: { firstName: 'Test', surname: 'Person' },
					roleId: 'r_store',
					places: places(),
					status: 'disabled',
				},
				'req_1',
			);
			expect(steps).toHaveBeenCalledTimes(1);
			expect(o.actions()).toEqual([
				'admin.user.name.change',
				'admin.user.staff_id.give',
				'admin.user.role.assign',
				'admin.user.places.change',
				'admin.user.status.change',
			]);
			expect(new Set(o.rows.map((row) => `${row.actorUserId} ${row.targetUserId} ${row.requestId}`))).toEqual(
				new Set(['boss packer req_1']),
			);
			expect(after).toMatchObject({
				displayName: 'Test Person',
				status: 'disabled',
				roles: [{ roleId: 'r_store' }],
				places: { worksAt: ['loc_a'], updatedAt: o.places.get('packer')?.updatedAt },
				updatedAt: o.people.get('packer')?.updatedAt,
			});
			expect(after.updatedAt).not.toBe(AT);
			expect(o.sessions.revokeAllForUser).toHaveBeenCalledTimes(1);
		});

		it('asks for each part’s own permission, and writes nothing when one is missing', async () => {
			const o = office();
			o.roles.set('r_gives', roleOf({ id: 'r_gives', permissions: ['admin_user_role.assign', 'order.index'] }));
			o.hire('gives', 'r_gives');
			const by = (actor: string, change: object) =>
				o.refused(o.users.save(actor, 'packer', { expectedUpdatedAt: AT, ...change }, null));
			const no = 'Insufficient permissions';
			expect([
				// The store manager changes names and places, and gives no role.
				await by('keeper', { name: { firstName: 'Test', surname: '' }, roleId: 'r_packer' }),
				await by('gives', { status: 'disabled' }),
				await by('gives', { name: { firstName: 'Test', surname: '' } }),
				await by('gives', { roleId: 'r_packer', places: places() }),
			]).toEqual([no, no, no, no]);
			expect([o.rows, o.people.get('packer')?.displayName]).toEqual([[], 'packer']);
			expect(await by('gives', { roleId: 'r_packer' })).toBe('not refused');
		});

		it('says at which part it was refused', async () => {
			const o = office();
			o.hire('above', 'r_store');
			o.extra('above', 'order.edit');
			o.roles.set('r_gives', roleOf({ id: 'r_gives', permissions: [...KEEPS, 'admin_user_role.assign'] }));
			o.hire('gives', 'r_gives');
			const change = (actor: string, target: string, over: object) =>
				at(o.users.save(actor, target, { expectedUpdatedAt: AT, ...over }, null));
			expect([
				await change('gives', 'above', { name: { firstName: 'Test', surname: '' } }),
				await change('gives', 'above', { roleId: 'r_packer' }),
				await change('gives', 'packer', { roleId: 'r_admin' }),
				await change('boss', 'boss', { roleId: 'r_packer' }),
				await change('gives', 'above', { places: places() }),
				await change('gives', 'packer', { places: places() }),
				await change('gives', 'above', { status: 'disabled' }),
				await change('boss', 'boss', { status: 'disabled' }),
			]).toEqual([
				'name: person_above_you',
				'role: person_above_you',
				'role: administrator_role_by_administrator_only',
				'role: last_administrator',
				'places: person_above_you',
				'places: places_beyond_own',
				'status: person_above_you',
				'status: own_account',
			]);
			expect(o.rows).toEqual([]);
			// Switching off the only Administrator left, by somebody who stopped being one a moment ago.
			o.hire('second', 'r_admin');
			o.usersRepo.activeAmong.mockResolvedValueOnce(['second']);
			expect(await change('boss', 'second', { status: 'disabled' })).toBe('status: last_administrator');
		});

		it('judges every part by what the actor held when they pressed Save', async () => {
			const o = office();
			o.hire('second', 'r_admin');
			// An Administrator steps down and keeps working everywhere: only an Administrator gives that.
			const after = await o.users.save(
				'second',
				'second',
				{
					expectedUpdatedAt: AT,
					roleId: 'r_packer',
					places: places({ worksAt: [], homeLocationId: null, everyPlace: 'work' }),
				},
				null,
			);
			expect([after.administrator, after.places?.everyPlace]).toEqual([false, 'work']);
			expect(o.actions()).toEqual(['admin.user.role.assign', 'admin.user.places.change']);
		});

		it('refuses a form of an older copy, and never the same press sent again', async () => {
			const o = office();
			const first = { expectedUpdatedAt: AT, roleId: 'r_store', status: 'disabled' as const };
			const saved = await o.users.save('boss', 'packer', first, null);
			expect(await o.users.save('boss', 'packer', first, null)).toEqual(saved);
			expect(o.rows).toHaveLength(2);
			const older = (over: object) =>
				at(o.users.save('boss', 'packer', { expectedUpdatedAt: AT, ...over }, null));
			expect([
				await older({ roleId: 'r_packer' }),
				await older({ status: 'active' }),
				await older({ name: { firstName: 'Test', surname: 'Person' } }),
			]).toEqual(Array(3).fill('expectedUpdatedAt: stale_revision'));
			expect(o.rows).toHaveLength(2);
			// Nothing sent is nothing changed; the newest copy is accepted.
			expect(await o.users.save('boss', 'packer', { expectedUpdatedAt: null }, null)).toEqual(saved);
			const now = { expectedUpdatedAt: saved.updatedAt, status: 'active' as const };
			expect((await o.users.save('boss', 'packer', now, null)).status).toBe('active');
		});
	});

	describe('the Users list', () => {
		it('shows each person with their role, how many extras and their places', async () => {
			const o = office();
			o.extra('packer', 'product.index');
			o.places.set('packer', {
				userId: 'packer',
				worksAt: ['loc_a'],
				looksAt: [],
				homeLocationId: 'loc_a',
				maySeeAll: false,
			} as never);
			o.give('packer', 'gone');
			const page = await o.users.list({ page: 1, pageSize: 20, search: 'pa', status: 'active' } as never);
			expect(o.adminUsersRepo.list).toHaveBeenCalledWith({
				page: 1,
				pageSize: 20,
				search: 'pa',
				status: 'active',
			});
			expect(page.items.find((person) => person.id === 'packer')).toMatchObject({
				roles: [{ roleId: 'r_packer', label: 'Packer' }],
				extras: 1,
				places: { everyPlace: 'none', worksAt: ['loc_a'], homeLocationId: 'loc_a' },
			});
			expect(page.items.find((person) => person.id === 'boss')?.places).toBeNull();
		});

		it('is narrowed by role and by location, those who may look or work anywhere included', async () => {
			const o = office();
			const at = (userId: string, over: object) =>
				o.places.set(userId, { userId, worksAt: [], looksAt: [], homeLocationId: null, ...over } as never);
			at('packer', { looksAt: ['loc_a'] });
			at('keeper', { everyPlace: 'look' });
			at('boss', { worksAt: ['loc_b'] });
			const ids = async (query: object) =>
				(await o.users.list({ page: 1, pageSize: 20, ...query } as never)).items.map((person) => person.id);
			expect(await ids({ locationId: 'loc_a' })).toEqual(['keeper', 'packer']);
			expect(await ids({ locationId: 'loc_a', roleId: 'r_packer' })).toEqual(['packer']);
			o.assignmentsRepo.listActiveForRole.mockResolvedValueOnce([]);
			expect(await ids({ roleId: 'r_nobody' })).toEqual([]);
		});

		it('lists the accounts still waiting for a staff ID', async () => {
			const o = office();
			o.hire('named', null, { staffId: 'pete1234' });
			expect((await o.users.withoutStaffId()).map((person) => person.id)).toEqual(['boss', 'keeper', 'packer']);
		});
	});

	describe('authority', () => {
		it('answers 404 for a user that does not exist', async () => {
			expect(await office().refused(office().users.authority('missing'))).toBe('user_not_found');
		});

		it('returns the resolved permission set, not just the roles, and leaves out one that is gone', async () => {
			const o = office();
			o.give('packer', 'gone');
			o.extra('packer', 'product.index', 'left');
			o.people.set('packer', { ...(o.people.get('packer') as never as object), displayName: null } as never);
			const result = await o.users.authority('packer');
			expect([result.roles.map((role) => role.roleId), result.effectivePermissions]).toEqual([
				['r_packer'],
				['order.index', 'product.index'],
			]);
			expect([result.displayName, result.extras[0]?.givenByName, result.places]).toEqual([null, null, null]);
		});

		it('refuses an actor who is no longer active, and a person who does not exist', async () => {
			const o = office();
			o.hire('gone_home', 'r_admin', { status: 'disabled' });
			expect(await o.refused(o.users.setRole('gone_home', 'packer', 'r_packer', null))).toBe(
				'Your account is not active',
			);
			expect(await o.refused(o.users.setRole('nobody', 'packer', 'r_packer', null))).toBe(
				'Your account is not active',
			);
			expect(await o.refused(o.users.setRole('boss', 'nobody', 'r_packer', null))).toBe('user_not_found');
			expect(await o.refused(o.users.revokeRole('boss', 'packer', 'gone', null))).toBe('role_not_found');
			expect(await o.refused(o.users.revokeRole('boss', 'packer', 'r_store', null))).toBe('role_not_held');
		});
	});

	describe('what a person may give', () => {
		it('is every role and permission inside their own, everything for an Administrator, nothing once switched off', async () => {
			const o = office();
			const keeper = await o.users.givable('keeper');
			expect([keeper.roles.map((role) => role.key), keeper.administrator]).toEqual([
				['store-manager', 'packer'],
				false,
			]);
			expect(keeper.extras).toEqual(expect.arrayContaining(['product.edit', 'order.index']));
			expect(keeper.extras).not.toContain('payroll.index');
			const boss = await o.users.givable('boss');
			expect([boss.roles.length, boss.administrator, boss.extras.includes('payroll.index')]).toEqual([
				3,
				true,
				true,
			]);
			expect(boss.extras).not.toContain('tax.index');
			o.hire('away', 'r_admin', { status: 'disabled' });
			for (const id of ['away', 'nobody'])
				expect(await o.users.givable(id)).toEqual({ roles: [], extras: [], administrator: false });
		});
	});

	describe('who holds a permission', () => {
		it('counts a role or an extra in force, and no one switched off or above their level', async () => {
			const o = office();
			o.extra('packer', 'product.edit');
			o.hire('away', 'r_store', { status: 'disabled' });
			o.roles.set('r_head', roleOf({ id: 'r_head', baseRole: 'admin', permissions: ['product.edit'] }));
			o.hire('above', null);
			o.give('above', 'r_head');
			o.hire('bare', null);
			o.extra('bare', 'product.edit');
			expect(await o.access.holdersOf('product.edit')).toEqual([
				{ userId: 'boss', administrator: true, roleLabel: 'Administrator' },
				{ userId: 'keeper', administrator: false, roleLabel: 'Store manager' },
				{ userId: 'packer', administrator: false, roleLabel: 'Packer' },
				{ userId: 'bare', administrator: false, roleLabel: null },
			]);
			expect([
				await o.access.isAdministrator('boss'),
				await o.access.isAdministrator('nobody'),
				await o.access.isAdministrator(null),
			]).toEqual([true, false, false]);
		});
	});

	describe('roles above the person’s tier (F-02, read-only)', () => {
		it('lists each live role held above its holder’s own tier, reading each holder once and changing nothing', async () => {
			const o = office();
			o.roles.set(
				'r_head',
				roleOf({ id: 'r_head', key: 'accounts-head', label: 'Accounts head', baseRole: 'admin' }),
			);
			o.hire('low', null);
			for (const roleId of ['r_admin', 'r_head']) o.give('low', roleId);
			o.give('lost', 'r_admin');
			o.usersRepo.findAuthStateById.mockClear();
			const { items } = await o.users.rolesAboveTier();
			// The staff-tier person's two admin-tier roles; an admin holding one, a staff role, a lost account: none.
			expect(items).toMatchObject([
				{
					roleId: 'r_admin',
					key: 'administrator',
					baseRole: 'admin',
					userId: 'low',
					email: 'low@example.test',
					userRole: 'staff',
					userStatus: 'active',
				},
				{ roleId: 'r_head', label: 'Accounts head', userId: 'low' },
			]);
			const read = vi.mocked(o.usersRepo.findAuthStateById).mock.calls.map(([id]) => id);
			expect([read.length, new Set(read).size, o.rows.length]).toEqual([5, 5, 0]);
		});
	});
});
