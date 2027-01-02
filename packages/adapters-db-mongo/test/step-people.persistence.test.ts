import { describe, expect, it, vi } from 'vitest';

import { giveSeeWithExtras } from '../src/migrations/extras-with-see';
import {
	giveStaffIdsToAccounts,
	insertStartingRoles,
	moveOwnPermissionListsToExtras,
	preparePeopleForUsersAndRoles,
	prepareRolesForUsersAndRoles,
	removePermissionsNotInUse,
	takeLevelsFromRoles,
	withdrawInvitesWithoutRole,
} from '../src/migrations/users-and-roles';
import { carryStepsMovedByThePlaceGuard } from '../src/migrations/users-and-roles-moves';
import {
	AdminInviteModel,
	AdminUserExtraPermissionModel,
	AdminUserModel,
	AdminUserRoleAssignmentModel,
	AuditLogModel,
	RoleModel,
	StaffIdReservationModel,
} from '../src/models/index';
import { MongoStaffIdReservationRepository } from '../src/repositories/admin-user.repository';

import { hasMongoEnv } from './mongo-test-env';
import { type Doc, allStored, everything, meanwhile, ownDatabase, put, refuseNext, stored } from './own-database';
import { AT } from './row-fixtures';

/** Users and Roles: the release steps that carry roles (0043), people (0044), moved steps (0047) and each extra's See. */
const role = (id: string, permissions: string[], over: Doc = {}): Doc => ({
	_id: id,
	key: id,
	label: id,
	description: null,
	baseRole: 'staff',
	permissions,
	isSystem: false,
	createdAt: new Date(AT),
	updatedAt: new Date(AT),
	...over,
});
const person = (id: string, over: Doc = {}): Doc => ({
	_id: id,
	email: `${id}@example.test`,
	username: id,
	role: 'admin',
	permissions: [],
	permissionsVersion: 3,
	firstName: null,
	surname: null,
	staffId: null,
	...over,
});
const holds = (userId: string, roleId: string, over: Doc = {}): Doc => ({
	_id: `${userId}:${roleId}`,
	userId,
	roleId,
	assignedByUserId: null,
	assignedAt: new Date(AT),
	revokedAt: null,
	...over,
});
const extra = (userId: string, code: string, over: Doc = {}): Doc => ({
	_id: `${userId}+${code}`,
	userId,
	code,
	givenByUserId: 'usr_boss',
	givenAt: new Date(AT),
	takenAwayAt: null,
	takenAwayByUserId: null,
	...over,
});
const liveExtras = async (userId: string) =>
	(await allStored(AdminUserExtraPermissionModel, { userId, takenAwayAt: null })).map((row) => row['code']).sort();
const permissionsOf = async (id: string) => (await stored(RoleModel, id))?.['permissions'];

describe.skipIf(!hasMongoEnv())('users and roles', () => {
	ownDatabase('step_people');

	describe('0043: roles', () => {
		const none = 'no role held a permission that was split. no role held a permission that is not in use. ';

		it('adds the starting roles to an empty database, and leaves them on a second run', async () => {
			const keys =
				'store-manager, accountant, auditor, counter-staff, godown-packing, purchases, content-marketing, customer-support';
			expect(await prepareRolesForUsersAndRoles()).toBe(`${none}starting roles added: ${keys}`);
			const before = await everything();
			expect(before['roles']).toHaveLength(8);
			expect(await prepareRolesForUsersAndRoles()).toBe(
				`${none}no starting role added; already there and left as they are: ${keys}`,
			);
			expect(await everything()).toEqual(before);
		});

		it('gives each role the steps split from what it holds, once, and drops what nothing asks for', async () => {
			await put(
				RoleModel,
				role('till', ['cash.count', 'currency.create']),
				role('orders', ['order.update', 'order.edit', 'refund.action']),
				role('plain', ['product.index']),
				// The Administrator role holds everything by its own rule and is never written.
				role('administrator', ['cash.count', 'currency.destroy'], { isSystem: true, baseRole: 'admin' }),
			);
			const administrator = await stored(RoleModel, 'administrator');
			expect(await prepareRolesForUsersAndRoles()).toMatch(
				/^2 roles kept the steps split from a permission they hold: orders \(\+edocs\.generate, order\.adjust, order\.cancel, order\.check, order\.invoice, order\.return, order\.ship\); till \(\+order\.create, order\.return\)\. permissions not in use taken out of 1 role: till\. starting roles added: /,
			);
			expect(await permissionsOf('till')).toEqual(['cash.count', 'order.create', 'order.return']);
			expect(new Set((await permissionsOf('orders')) as string[])).toEqual(
				new Set([
					'order.update',
					'order.edit',
					'refund.action',
					'order.check',
					'order.invoice',
					'order.ship',
					'order.cancel',
					'order.return',
					'order.adjust',
					'edocs.generate',
				]),
			);
			expect(await permissionsOf('plain')).toEqual(['product.index']);
			expect(await stored(RoleModel, 'administrator')).toEqual(administrator);

			// A step taken away by hand stays away: each split is carried to a role once.
			await RoleModel.updateOne({ _id: 'till' }, { $pull: { permissions: 'order.return' } }).exec();
			expect(await prepareRolesForUsersAndRoles()).toContain(none);
			expect(await permissionsOf('till')).toEqual(['cash.count', 'order.create']);
		});

		it('names every role a permission not in use was taken out of', async () => {
			await put(RoleModel, role('a', ['currency.create']), role('b', ['currency.destroy', 'order.index']));
			expect(await removePermissionsNotInUse()).toBe('permissions not in use taken out of 2 roles: a, b');
			expect([await permissionsOf('a'), await permissionsOf('b')]).toEqual([[], ['order.index']]);
		});

		it('gives a role a split only if it still holds the permission when it is written', async () => {
			await put(RoleModel, role('till', ['cash.count']));
			meanwhile(RoleModel, 'updateOne', {
				before: () => RoleModel.collection.updateOne({ _id: 'till' } as never, { $set: { permissions: [] } }),
			});
			expect(await prepareRolesForUsersAndRoles()).toContain('no role held a permission that was split');
			expect(await permissionsOf('till')).toEqual([]);
		});

		it('adds one starting role with every split already on it', async () => {
			const starting = {
				key: 'helper',
				label: 'Helper',
				description: 'Helps',
				baseRole: 'staff',
				permissions: [],
			};
			expect(await insertStartingRoles([starting as never])).toBe('starting roles added: helper');
			const [added] = await allStored(RoleModel);
			expect(added).toMatchObject({ key: 'helper', isSystem: false, holdersRevision: 0, permissions: [] });
			expect(added?.['splitsApplied']).toContain('2026-12-cash-count-counter');
		});
	});

	describe('0044: people', () => {
		it('says there is nothing to do on an empty database', async () => {
			expect(await preparePeopleForUsersAndRoles()).toBe(
				'no account had permissions of its own to move. 0 accounts took the level of their role. 0 accounts given a staff ID. no invitation from before the roles build was waiting',
			);
		});

		it('moves each account’s own list to extras, once', async () => {
			await put(
				AdminUserModel,
				person('usr_1', { permissions: ['order.index', 'product.index', 'gone.permission'] }),
				person('usr_2'),
			);
			await put(AdminUserExtraPermissionModel, extra('usr_1', 'order.index'));
			expect(await moveOwnPermissionListsToExtras()).toBe(
				'1 permission of 1 account moved from the old own list to extras',
			);
			expect(await liveExtras('usr_1')).toEqual(['order.index', 'product.index']);
			expect((await stored(AdminUserModel, 'usr_1'))?.['permissions']).toEqual([]);
			expect((await stored(AdminUserExtraPermissionModel, 'usr_1+order.index'))?.['givenByUserId']).toBe(
				'usr_boss',
			);
			expect(await moveOwnPermissionListsToExtras()).toBe('no account had permissions of its own to move');
		});

		it('lowers an account to its one role’s level and names every account it leaves', async () => {
			await put(RoleModel, role('till', []), role('manager', [], { baseRole: 'admin' }));
			await put(
				AdminUserModel,
				person('usr_lower'),
				person('usr_same'),
				person('usr_none'),
				person('usr_two'),
				person('usr_above', { role: 'staff' }),
				person('usr_lost'),
			);
			await put(
				AdminUserRoleAssignmentModel,
				holds('usr_lower', 'till'),
				holds('usr_lower', 'manager', { revokedAt: new Date(AT) }),
				holds('usr_same', 'manager'),
				holds('usr_two', 'till'),
				holds('usr_two', 'manager'),
				holds('usr_above', 'manager'),
				holds('usr_lost', 'role_gone'),
			);
			expect(await takeLevelsFromRoles()).toBe(
				'1 account took the level of their role; no role (left as they are): usr_none, usr_lost; several roles (left as they are, to settle on Edit user): usr_two; a role above their level, which gives them nothing (left as they are): usr_above',
			);
			expect(await stored(AdminUserModel, 'usr_lower')).toMatchObject({ role: 'staff', permissionsVersion: 4 });
			expect(await stored(AdminUserModel, 'usr_same')).toMatchObject({ role: 'admin', permissionsVersion: 3 });
			expect(await stored(AdminUserModel, 'usr_above')).toMatchObject({ role: 'staff', permissionsVersion: 3 });
			const before = await everything();
			expect(await takeLevelsFromRoles()).toMatch(/^0 accounts took the level of their role; /);
			expect(await everything()).toEqual(before);
		});

		it('counts no account whose level somebody else changed first', async () => {
			await put(RoleModel, role('till', []));
			await put(AdminUserModel, person('usr_1'));
			await put(AdminUserRoleAssignmentModel, holds('usr_1', 'till'));
			meanwhile(AdminUserModel, 'updateOne', {
				before: () =>
					AdminUserModel.collection.updateOne({ _id: 'usr_1' } as never, { $set: { role: 'staff' } }),
			});
			expect(await takeLevelsFromRoles()).toBe('0 accounts took the level of their role');
			expect(await stored(AdminUserModel, 'usr_1')).toMatchObject({ role: 'staff', permissionsVersion: 3 });
		});

		it('gives a staff ID to everyone with a first name and a surname, and names who waits', async () => {
			await put(
				AdminUserModel,
				person('usr_1', { firstName: 'Asha', surname: 'Sen' }),
				person('usr_single', { firstName: 'Meera', surname: '', staffId: undefined }),
				person('usr_no_name', { firstName: ' ', surname: 'Sen' }),
				person('usr_no_surname', { firstName: 'Ravi' }),
				person('usr_signs', { firstName: '—', surname: '—' }),
				person('usr_has', { firstName: 'Nila', surname: 'Roy', staffId: 'roni1234' }),
			);
			expect(await giveStaffIdsToAccounts()).toBe(
				'2 accounts given a staff ID; waiting for a first name and surname on Edit user: usr_no_name, usr_no_surname, usr_signs',
			);
			const id = async (user: string) => (await stored(AdminUserModel, user))?.['staffId'];
			const [asha, meera] = [await id('usr_1'), await id('usr_single')];
			expect(asha).toMatch(/^seas\d+$/);
			expect(meera).toMatch(/^meer\d+$/);
			expect(await id('usr_has')).toBe('roni1234');
			expect(
				(await allStored(StaffIdReservationModel)).map((row) => [row['_id'], row['reservedFor'], row['refId']]),
			).toEqual([
				[meera, 'account', 'usr_single'],
				[asha, 'account', 'usr_1'],
			]);
			expect(await giveStaffIdsToAccounts()).toMatch(/^0 accounts given a staff ID; /);
			expect(await id('usr_1')).toBe(asha);
		});

		it('tries another number when one is taken as a sign-in name or was given out before', async () => {
			await put(AdminUserModel, person('usr_1', { firstName: 'Asha', surname: 'Sen' }));
			const taken = vi
				.spyOn(MongoStaffIdReservationRepository.prototype, 'signInNameTaken')
				.mockResolvedValueOnce(true);
			const reserve = vi
				.spyOn(MongoStaffIdReservationRepository.prototype, 'reserve')
				.mockResolvedValueOnce(false);
			expect(await giveStaffIdsToAccounts()).toBe('1 account given a staff ID');
			expect(taken).toHaveBeenCalledTimes(3);
			expect(reserve).toHaveBeenCalledTimes(2);
			expect((await stored(AdminUserModel, 'usr_1'))?.['staffId']).toMatch(/^seas\d+$/);
			taken.mockRestore();
			reserve.mockRestore();
		});

		it('leaves an account without an ID when no free number is found', async () => {
			await put(AdminUserModel, person('usr_1', { firstName: 'Asha', surname: 'Sen' }));
			const taken = vi
				.spyOn(MongoStaffIdReservationRepository.prototype, 'signInNameTaken')
				.mockResolvedValue(true);
			expect(await giveStaffIdsToAccounts()).toBe(
				'0 accounts given a staff ID; no free staff ID found in 20 tries, to be given one by saving their names on Edit user: usr_1',
			);
			expect(taken).toHaveBeenCalledTimes(20);
			taken.mockRestore();
			expect((await stored(AdminUserModel, 'usr_1'))?.['staffId']).toBeNull();
			expect(await allStored(StaffIdReservationModel)).toEqual([]);
		});

		it('withdraws the invitations that name no role, each with its record', async () => {
			const invite = (id: string, over: Doc = {}): Doc => ({
				_id: id,
				emailNormalized: `${id}@example.test`,
				role: 'staff',
				roleId: null,
				invitedByUserId: 'usr_boss',
				tokenHash: `hash_${id}`,
				expiresAt: new Date(AT),
				acceptedAt: null,
				revokedAt: null,
				...over,
			});
			await put(
				AdminInviteModel,
				invite('inv_1'),
				invite('inv_2', { roleId: undefined }),
				invite('inv_role', { roleId: 'till' }),
				invite('inv_taken', { acceptedAt: new Date(AT) }),
			);
			expect(await withdrawInvitesWithoutRole()).toBe(
				'2 invitations sent before the roles build withdrawn, to send again from Add user: inv_1@example.test, inv_2@example.test',
			);
			expect((await stored(AdminInviteModel, 'inv_1'))?.['revokedAt']).toBeInstanceOf(Date);
			expect((await stored(AdminInviteModel, 'inv_role'))?.['revokedAt']).toBeNull();
			const records = await allStored(AuditLogModel);
			expect(records.map((row) => row['entityId']).sort()).toEqual(['inv_1', 'inv_2']);
			expect(records[0]).toMatchObject({
				action: 'admin.invite.revoke',
				entityType: 'adminInvite',
				severity: 'warn',
				metadata: { reason: 'sent_before_roles_build', by: 'release' },
			});
			expect(await withdrawInvitesWithoutRole()).toBe('no invitation from before the roles build was waiting');
			expect(await allStored(AuditLogModel)).toHaveLength(2);
		});

		it('withdraws no invitation without its record', async () => {
			await put(AdminInviteModel, {
				_id: 'inv_1',
				emailNormalized: 'inv_1@example.test',
				role: 'staff',
				acceptedAt: null,
				revokedAt: null,
			});
			refuseNext(AuditLogModel, 'create', 13);
			await expect(withdrawInvitesWithoutRole()).rejects.toThrow('refused by the server');
			expect((await stored(AdminInviteModel, 'inv_1'))?.['revokedAt']).toBeNull();
			expect(await withdrawInvitesWithoutRole()).toMatch(/^1 invitation /);
			expect(await allStored(AuditLogModel)).toHaveLength(1);
		});

		it('leaves an invitation accepted while it ran, with no record of a withdrawal', async () => {
			await put(AdminInviteModel, {
				_id: 'inv_1',
				emailNormalized: 'inv_1@example.test',
				role: 'staff',
				acceptedAt: null,
				revokedAt: null,
			});
			meanwhile(AdminInviteModel, 'updateOne', {
				before: () =>
					AdminInviteModel.collection.updateOne({ _id: 'inv_1' } as never, {
						$set: { acceptedAt: new Date(AT) },
					}),
			});
			expect(await withdrawInvitesWithoutRole()).toBe('no invitation from before the roles build was waiting');
			expect((await stored(AdminInviteModel, 'inv_1'))?.['revokedAt']).toBeNull();
			expect(await allStored(AuditLogModel)).toEqual([]);
		});
	});

	describe('0047: steps that moved behind another permission', () => {
		it('says no role loses a step on an empty database, or when each holds "Give money back"', async () => {
			const none =
				'no role held a permission that was split. no role loses a step that now also needs "Give money back"';
			expect(await carryStepsMovedByThePlaceGuard()).toBe(none);
			await put(RoleModel, role('desk', ['customer.update', 'refund.action']));
			expect(await carryStepsMovedByThePlaceGuard()).toBe(none);
		});

		it('names the roles that need it, by step', async () => {
			await put(
				RoleModel,
				role('desk', ['customer.update']),
				role('till', ['cash.count'], { splitsApplied: ['2026-12-cash-count-counter'] }),
				role('administrator', ['cash.count', 'customer.update'], { isSystem: true }),
			);
			expect(await carryStepsMovedByThePlaceGuard()).toBe(
				'no role held a permission that was split. a gift card\'s money back to its buyer now also needs "Give money back", which these roles do not hold: desk. a counter exchange that hands money back now also needs "Give money back", which these roles do not hold: till',
			);
			expect(await permissionsOf('till')).toEqual(['cash.count']);
		});
	});

	describe('the See of each extra', () => {
		const DONE = 'every extra permission already has its module’s See';

		it('says nobody holds an extra on an empty database', async () => {
			expect(await giveSeeWithExtras()).toBe('nobody holds an extra permission');
		});

		it('gives the See of each module a person holds an extra of and cannot see, with its record', async () => {
			await put(
				RoleModel,
				role('orders', ['order.index']),
				role('managers', ['product.index'], { baseRole: 'admin' }),
			);
			await put(
				AdminUserModel,
				person('usr_1', { role: 'staff' }),
				person('usr_sees', { role: 'staff' }),
				person('usr_above', { role: 'staff' }),
			);
			await put(
				AdminUserRoleAssignmentModel,
				holds('usr_1', 'orders'),
				holds('usr_sees', 'orders'),
				holds('usr_above', 'managers'),
				holds('usr_above', 'role_gone'),
			);
			await put(
				AdminUserExtraPermissionModel,
				extra('usr_1', 'order.edit'),
				extra('usr_1', 'product.edit'),
				extra('usr_1', 'product.price'),
				extra('usr_sees', 'order.edit'),
				extra('usr_sees', 'customer.index'),
				extra('usr_sees', 'customer.update'),
				// A role above the person's level gives nothing, so its See does not count.
				extra('usr_above', 'product.edit'),
				extra('usr_gone', 'order.edit'),
				extra('usr_1', 'currency.create'),
				extra('usr_1', 'no.such_code'),
				extra('usr_1', 'customer.update', { takenAwayAt: new Date(AT) }),
			);
			const answer = await giveSeeWithExtras();
			expect(answer).toMatch(/^2 people given the See of a module they held an extra of: /);
			expect(answer).toContain('usr_1 (product.index)');
			expect(answer).toContain('usr_above (product.index)');
			expect(await liveExtras('usr_1')).toEqual([
				'currency.create',
				'no.such_code',
				'order.edit',
				'product.edit',
				'product.index',
				'product.price',
			]);
			expect(await liveExtras('usr_sees')).toEqual(['customer.index', 'customer.update', 'order.edit']);
			expect(await liveExtras('usr_gone')).toEqual(['order.edit']);
			expect((await stored(AdminUserModel, 'usr_1'))?.['permissionsVersion']).toBe(4);
			expect((await stored(AdminUserModel, 'usr_sees'))?.['permissionsVersion']).toBe(3);
			const records = await allStored(AuditLogModel, { targetUserId: 'usr_1' });
			expect(records).toHaveLength(1);
			expect(records[0]).toMatchObject({
				action: 'admin.user.extra.give',
				diffs: [
					{
						field: 'extras',
						before: ['order.edit', 'product.edit', 'product.price'],
						after: ['order.edit', 'product.edit', 'product.index', 'product.price'],
					},
				],
				metadata: { reason: 'see_comes_with_an_extra', by: 'release', sees: ['product.index'] },
			});

			const before = await everything();
			expect(await giveSeeWithExtras()).toBe(DONE);
			expect(await everything()).toEqual(before);
		});

		it('says one person when one is given a See', async () => {
			await put(AdminUserModel, person('usr_1'));
			await put(AdminUserExtraPermissionModel, extra('usr_1', 'order.edit'));
			expect(await giveSeeWithExtras()).toBe(
				'1 person given the See of a module they held an extra of: usr_1 (order.index)',
			);
		});

		it('records nothing when somebody gave the See at the same moment', async () => {
			// The unique index is what makes the later of the two read again.
			await AdminUserExtraPermissionModel.createIndexes();
			await put(AdminUserModel, person('usr_1'));
			await put(AdminUserExtraPermissionModel, extra('usr_1', 'order.edit'));
			meanwhile(AdminUserExtraPermissionModel, 'updateOne', {
				before: () => put(AdminUserExtraPermissionModel, extra('usr_1', 'order.index')),
			});
			expect(await giveSeeWithExtras()).toBe(DONE);
			expect(await liveExtras('usr_1')).toEqual(['order.edit', 'order.index']);
			expect((await stored(AdminUserModel, 'usr_1'))?.['permissionsVersion']).toBe(3);
			expect(await allStored(AuditLogModel)).toEqual([]);
		});

		it('gives no See without its record', async () => {
			await put(AdminUserModel, person('usr_1'));
			await put(AdminUserExtraPermissionModel, extra('usr_1', 'order.edit'));
			refuseNext(AuditLogModel, 'create', 13);
			await expect(giveSeeWithExtras()).rejects.toThrow('refused by the server');
			expect(await liveExtras('usr_1')).toEqual(['order.edit']);
			expect((await stored(AdminUserModel, 'usr_1'))?.['permissionsVersion']).toBe(3);
			expect(await giveSeeWithExtras()).toMatch(/^1 person given the See /);
			expect(await allStored(AuditLogModel)).toHaveLength(1);
		});
	});
});
