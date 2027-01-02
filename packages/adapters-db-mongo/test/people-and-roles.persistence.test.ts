import type { AdminUser, AdminUserExtraPermission, AdminUserRoleAssignment, Role } from '@saha-textile/contracts';
import {
	AccountAlreadyExistsError,
	AssignmentAlreadyActiveError,
	ExtraAlreadyGivenError,
} from '@saha-textile/core-domain';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
	AdminInviteModel,
	AdminUserExtraPermissionModel,
	AdminUserModel,
	AdminUserRoleAssignmentModel,
	PinCredentialModel,
	RoleModel,
	StaffIdReservationModel,
} from '../src/models/index';
import { MongoAdminUserRepository, MongoStaffIdReservationRepository } from '../src/repositories/admin-user.repository';
import {
	MongoAdminUserExtraPermissionRepository,
	MongoAdminUserRoleAssignmentRepository,
	MongoRoleRepository,
} from '../src/repositories/role.repository';
import { MongoTransactionManager, sessionFrom } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, ownDatabase, put, stored } from './own-database';
import { AT, NOW } from './row-fixtures';

/** Accounts, the roles they hold and the single permissions given beside them, on the replica set with its real indexes. */
const LATER = '2026-12-25T06:00:00.000Z';
const refused = Object.assign(new Error('not authorized'), { code: 13 });

describe.skipIf(!hasMongoEnv())('people, roles and permissions (integration, rs0)', () => {
	ownDatabase('people');
	beforeAll(async () => {
		for (const model of [
			AdminUserModel,
			AdminUserExtraPermissionModel,
			AdminUserRoleAssignmentModel,
			RoleModel,
			StaffIdReservationModel,
		])
			await model.createIndexes();
	}, 120_000);
	afterEach(() => vi.restoreAllMocks());
	const transactions = new MongoTransactionManager();

	describe('roles', () => {
		const roles = new MongoRoleRepository();
		const role = (id: string, over: Partial<Role> = {}): Role => ({
			id,
			key: id,
			label: `Role ${id}`,
			description: null,
			baseRole: 'staff',
			permissions: ['order.index'],
			isSystem: false,
			createdAt: AT,
			updatedAt: AT,
			...over,
		});

		it('keeps, finds, lists by key, and passes over a permission the code no longer has', async () => {
			const packer = role('packer', { description: 'Packs parcels' });
			expect(await roles.create(packer)).toEqual(packer);
			await transactions.withTransaction((context) => roles.create(role('buyer'), context));
			expect(await roles.findById('packer')).toEqual(packer);
			expect(await roles.findByKey('buyer')).toEqual(role('buyer'));
			expect(await roles.findById('none')).toBeNull();
			expect(await roles.findByKey('none')).toBeNull();
			await RoleModel.collection.updateOne(
				{ _id: 'buyer' } as never,
				{ $set: { permissions: ['order.index', 'order.fly'] }, $unset: { description: 1 } } as never,
			);
			expect((await roles.listAll()).map((one) => [one.id, one.permissions, one.description])).toEqual([
				['buyer', ['order.index'], null],
				['packer', ['order.index'], 'Packs parcels'],
			]);
		});

		it('changes and deletes a role people made, never one of the system’s', async () => {
			await roles.create(role('packer'));
			await roles.create(role('owner', { isSystem: true }));
			expect(await roles.update('packer', { label: 'Packing', permissions: [] })).toMatchObject({
				label: 'Packing',
				permissions: [],
			});
			expect(await roles.update('owner', { label: 'Mine' })).toBeNull();
			expect(await roles.deleteById('owner')).toBe(false);
			expect(await roles.deleteById('packer')).toBe(true);
			expect((await roles.listAll()).map((one) => [one.id, one.label])).toEqual([['owner', 'Role owner']]);
		});

		it('marks that a role’s holders change, without touching the day it was edited', async () => {
			await roles.create(role('packer'));
			const before = await stored(RoleModel, 'packer');
			expect(await transactions.withTransaction((context) => roles.markHoldersChanging('packer', context))).toBe(
				true,
			);
			expect(await roles.markHoldersChanging('none')).toBe(false);
			expect(await stored(RoleModel, 'packer')).toEqual({
				...before,
				holdersRevision: Number(before?.['holdersRevision'] ?? 0) + 1,
			});
		});
	});

	describe('who holds a role', () => {
		const assignments = new MongoAdminUserRoleAssignmentRepository();
		const holding = (id: string, userId: string, roleId: string, over: Partial<AdminUserRoleAssignment> = {}) => ({
			id,
			userId,
			roleId,
			assignedByUserId: null,
			assignedAt: AT,
			revokedAt: null,
			revokedByUserId: null,
			revokeReason: null,
			...over,
		});
		const idsOf = (rows: AdminUserRoleAssignment[]) => rows.map((row) => row.id);

		it('gives a role once at a time, and again after it was taken away', async () => {
			const first = holding('a1', 'asha', 'packer', { assignedByUserId: 'owner' });
			expect(await assignments.assign(first)).toEqual(first);
			await expect(assignments.assign(holding('a2', 'asha', 'packer'))).rejects.toThrow(
				AssignmentAlreadyActiveError,
			);
			vi.spyOn(AdminUserRoleAssignmentModel, 'create').mockRejectedValueOnce(refused);
			await expect(assignments.assign(holding('a3', 'asha', 'buyer'))).rejects.toThrow('not authorized');

			const taken = {
				userId: 'asha',
				roleId: 'packer',
				revokedByUserId: 'owner',
				reason: 'Left',
				revokedAt: NOW,
			};
			expect(await assignments.revoke(taken)).toEqual({
				...first,
				revokedAt: NOW,
				revokedByUserId: 'owner',
				revokeReason: 'Left',
			});
			expect(await assignments.revoke(taken)).toBeNull();
			await assignments.assign(holding('a2', 'asha', 'packer', { assignedAt: LATER }));
			// Kept from an import: a role held once and already taken away.
			await assignments.assign(
				holding('a0', 'asha', 'buyer', { assignedAt: '2026-11-01T06:00:00.000Z', revokedAt: AT }),
			);
			expect(await assignments.findActive('asha', 'packer')).toMatchObject({ id: 'a2', assignedAt: LATER });
			expect(await assignments.findActive('asha', 'buyer')).toBeNull();
			expect(idsOf(await assignments.listActiveForUser('asha'))).toEqual(['a2']);
			expect(idsOf(await assignments.listAllForUser('asha'))).toEqual(['a0', 'a1', 'a2']);
		});

		it('reads the holders of a role whole and by the page, and of several people at once', async () => {
			await put(
				AdminUserRoleAssignmentModel,
				// Rows from before who gave a role was kept.
				...['u1', 'u2', 'u3'].map((userId, n) => ({
					_id: `h${n + 1}`,
					userId,
					roleId: 'packer',
					assignedAt: new Date(Date.UTC(2026, 11, 10 - n)),
					revokedAt: null,
				})),
				{ _id: 'h4', userId: 'u1', roleId: 'buyer', assignedAt: new Date(AT), revokedAt: null },
				{ _id: 'h5', userId: 'u4', roleId: 'packer', assignedAt: new Date(AT), revokedAt: new Date(NOW) },
			);
			expect(idsOf(await assignments.listActiveForRole('packer'))).toEqual(['h3', 'h2', 'h1']);
			expect((await assignments.listActiveForRole('buyer'))[0]).toEqual(holding('h4', 'u1', 'buyer'));
			expect(idsOf(await assignments.pageActiveForRole('packer', { afterId: null, limit: 2 }))).toEqual([
				'h1',
				'h2',
			]);
			expect(idsOf(await assignments.pageActiveForRole('packer', { afterId: 'h2', limit: 2 }))).toEqual(['h3']);
			expect(idsOf(await assignments.listActiveForUsers(['u1', 'u4', 'u3']))).toEqual(['h4', 'h3', 'h1']);
			expect(await assignments.listActiveForUsers([])).toEqual([]);
		});

		it('takes every role off a person in the transaction that asks, and says which ones', async () => {
			await assignments.assign(holding('a1', 'asha', 'packer'));
			await assignments.assign(holding('a2', 'asha', 'buyer', { assignedAt: LATER }));
			await assignments.assign(holding('b1', 'binu', 'packer'));
			const all = { userId: 'asha', revokedByUserId: null, reason: null, revokedAt: NOW };
			await expect(
				transactions.withTransaction(async (context) => {
					await assignments.revokeAllForUser(all, context);
					throw new Error('the person could not be closed');
				}),
			).rejects.toThrow('the person could not be closed');
			expect(idsOf(await assignments.listActiveForUser('asha'))).toEqual(['a1', 'a2']);
			const taken = await transactions.withTransaction((context) => assignments.revokeAllForUser(all, context));
			expect(idsOf(taken)).toEqual(['a1', 'a2']);
			expect(await assignments.revokeAllForUser(all)).toEqual([]);
			expect(
				(await allStored(AdminUserRoleAssignmentModel, { revokedAt: null })).map((row) => row['_id']),
			).toEqual(['b1']);
		});
	});

	describe('single permissions beside a role', () => {
		const extras = new MongoAdminUserExtraPermissionRepository();
		const extra = (
			id: string,
			userId: string,
			code: AdminUserExtraPermission['code'],
			over: Partial<AdminUserExtraPermission> = {},
		): AdminUserExtraPermission => ({
			id,
			userId,
			code,
			givenByUserId: null,
			givenAt: AT,
			takenAwayAt: null,
			takenAwayByUserId: null,
			...over,
		});
		const idsOf = (rows: AdminUserExtraPermission[]) => rows.map((row) => row.id);

		it('gives a permission once at a time and takes it away once', async () => {
			const one = extra('e1', 'asha', 'order.index', { givenByUserId: 'owner' });
			expect(await extras.give(one)).toEqual(one);
			await expect(extras.give(extra('e2', 'asha', 'order.index'))).rejects.toThrow(ExtraAlreadyGivenError);
			vi.spyOn(AdminUserExtraPermissionModel, 'create').mockRejectedValueOnce(refused);
			await expect(extras.give(extra('e2', 'asha', 'order.edit'))).rejects.toThrow('not authorized');
			const away = { userId: 'asha', code: 'order.index', takenAwayByUserId: 'owner', takenAwayAt: NOW };
			expect(await extras.takeAway(away)).toEqual({ ...one, takenAwayAt: NOW, takenAwayByUserId: 'owner' });
			expect(await extras.takeAway(away)).toBeNull();
			await extras.give(extra('e2', 'asha', 'order.index', { givenAt: LATER }));
			await extras.give(
				extra('e0', 'asha', 'order.edit', { givenAt: '2026-11-01T06:00:00.000Z', takenAwayAt: AT }),
			);
			expect(idsOf(await extras.listLiveForUser('asha'))).toEqual(['e2']);
			expect(idsOf(await extras.listAllForUser('asha'))).toEqual(['e0', 'e1', 'e2']);
		});

		it('reads the live ones of a person, of several and of a code, without codes the app no longer has', async () => {
			await extras.give(extra('e1', 'asha', 'order.index'));
			await extras.give(extra('e2', 'binu', 'order.edit'));
			await put(AdminUserExtraPermissionModel, {
				_id: 'e3',
				userId: 'asha',
				code: 'order.fly',
				givenAt: new Date(AT),
				takenAwayAt: null,
			});
			expect(await extras.listLiveForUser('asha')).toEqual([extra('e1', 'asha', 'order.index')]);
			expect(idsOf(await extras.listLiveForUsers(['binu', 'asha']))).toEqual(['e2', 'e1']);
			expect(await extras.listLiveForUsers([])).toEqual([]);
			expect(idsOf(await extras.listLiveForCode('order.index'))).toEqual(['e1']);
			expect(await extras.listLiveForCode('order.fly')).toEqual([]);
			await transactions.withTransaction(async (context) => {
				await extras.give(extra('e4', 'asha', 'order.edit'), context);
				expect(idsOf(await extras.listLiveForUser('asha', context))).toEqual(['e4', 'e1']);
				expect(idsOf(await extras.listLiveForUser('asha'))).toEqual(['e1']);
			});
		});
	});

	describe('accounts', () => {
		const people = new MongoAdminUserRepository();
		const person = (id: string, over: Partial<AdminUser> = {}): AdminUser => ({
			id,
			email: `${id}@example.test`,
			emailVerified: true,
			username: id,
			displayName: `Name ${id}`,
			phone: null,
			role: 'staff',
			status: 'active',
			pinConfigured: false,
			preferredLoginMethod: 'password',
			adminProfile: undefined,
			lastLoginAt: null,
			createdAt: AT,
			staffId: null,
			firstName: null,
			surname: null,
			...over,
		});

		it('adds an account once, and says so when its name or email is taken', async () => {
			const asha = person('asha', {
				staffId: 'stas0001',
				firstName: 'Asha',
				surname: 'Das',
				pinConfigured: true,
			});
			expect(await people.create(asha)).toEqual({ ...asha, pinConfigured: false });
			await expect(people.create(person('asha2', { username: 'asha' }))).rejects.toThrow(
				AccountAlreadyExistsError,
			);
			vi.spyOn(AdminUserModel, 'create').mockRejectedValueOnce(refused);
			await expect(people.create(person('binu'))).rejects.toThrow('not authorized');
			await transactions.withTransaction((context) => people.create(person('binu'), context));
			expect(await people.findByUsername('binu')).toMatchObject({ id: 'binu', staffId: null, firstName: null });
			expect(await people.findByEmail('asha@example.test')).toMatchObject({ id: 'asha', staffId: 'stas0001' });
			expect(await people.findById('none')).toBeNull();
			expect(await people.findByEmail('none@example.test')).toBeNull();
			expect(await people.findByUsername('none')).toBeNull();
		});

		it('reads whether a PIN is set from the PINs, and the wish to sign in with one only where there is one', async () => {
			const wish = { preferredLoginMethod: 'pin' as const };
			await people.save(person('asha', wish));
			await people.save(person('binu', wish));
			await put(PinCredentialModel, { _id: 'pin1', adminUserId: 'asha' });
			expect(await people.findById('asha')).toMatchObject({ pinConfigured: true, preferredLoginMethod: 'pin' });
			expect(await people.findById('binu')).toMatchObject({
				pinConfigured: false,
				preferredLoginMethod: 'password',
			});
			// Whether a PIN is set is never written on the account.
			expect(await stored(AdminUserModel, 'asha')).not.toHaveProperty('pinConfigured');
		});

		it('lists by status, by ids and by words, newest first, a page at a time', async () => {
			const on = (day: number) => ({ createdAt: new Date(Date.UTC(2026, 11, day)) });
			const row = (id: string, day: number, over: Doc = {}): Doc => ({
				_id: id,
				displayName: `Name ${id}`,
				role: 'staff',
				status: 'active',
				...on(day),
				...over,
			});
			await put(
				AdminUserModel,
				row('u1', 1, { firstName: 'Asha', surname: 'Das' }),
				row('u2', 2, { email: 'das@example.test', status: 'suspended' }),
				row('u3', 3, { staffId: 'stda0007' }),
				row('u4', 4, { displayName: 'A.S (Accounts)' }),
			);
			await put(PinCredentialModel, { _id: 'pin3', adminUserId: 'u3' });
			const found = async (query: Doc) => {
				const { items, meta } = await people.list({ page: 1, pageSize: 10, ...query } as never);
				return [items.map((one) => one.id), meta.total];
			};
			expect(await found({})).toEqual([['u4', 'u3', 'u2', 'u1'], 4]);
			expect(await found({ status: 'suspended' })).toEqual([['u2'], 1]);
			expect(await found({ search: ' DAS ' })).toEqual([['u2', 'u1'], 2]);
			expect(await found({ search: 'stda' })).toEqual([['u3'], 1]);
			// Read as typed, not as a pattern.
			expect(await found({ search: 'a.s (' })).toEqual([['u4'], 1]);
			expect(await found({ ids: ['u1', 'u3'] })).toEqual([['u3', 'u1'], 2]);
			expect(await found({ ids: [] })).toEqual([[], 0]);
			const second = await people.list({ page: 2, pageSize: 3 });
			expect(second.items.map((one) => one.id)).toEqual(['u1']);
			expect(second.meta).toEqual({
				page: 2,
				pageSize: 3,
				total: 4,
				totalPages: 2,
				hasNext: false,
				hasPrev: true,
			});
			const first = await people.list({ page: 1, pageSize: 3 });
			expect(first.meta).toMatchObject({ hasNext: true, hasPrev: false });
			expect(first.items.map((one) => one.pinConfigured)).toEqual([false, true, false]);
			expect((await people.list({ page: 1, pageSize: 0 })).meta.totalPages).toBe(0);
			expect((await people.namesOf(['u1', 'u2', 'u4', 'gone'])).get('u4')).toBe('A.S (Accounts)');
		});

		it('gives people added in one moment one place each, the same on every page', async () => {
			const at = new Date(AT);
			await put(
				AdminUserModel,
				...['b2', 'b1', 'b3'].map((_id) => ({ _id, role: 'staff', status: 'active', createdAt: at })),
			);
			const pages = await Promise.all([1, 2, 3].map((page) => people.list({ page, pageSize: 1 })));
			expect(pages.flatMap(({ items }) => items.map((one) => one.id))).toEqual(['b3', 'b2', 'b1']);
		});

		it('names a person by their name, else their email, else their id', async () => {
			await put(
				AdminUserModel,
				{ _id: 'n1', displayName: ' Asha ', email: 'a@example.test' },
				{ _id: 'n2', displayName: '  ', email: 'b@example.test' },
				{ _id: 'n3' },
			);
			expect(await people.namesOf(['n1', 'n2', 'n3', 'gone'])).toEqual(
				new Map([
					['n1', 'Asha'],
					['n2', 'b@example.test'],
					['n3', 'n3'],
				]),
			);
			expect(await people.namesOf([])).toEqual(new Map());
			// Asked in a step, it says what the step has saved so far.
			await transactions.withTransaction(async (step) => {
				const session = sessionFrom(step);
				await AdminUserModel.updateOne({ _id: 'n1' }, { $set: { displayName: 'Asha Roy' } }, { session });
				expect((await people.namesOf(['n1'], step)).get('n1')).toBe('Asha Roy');
				expect((await AdminUserModel.findById('n1').lean())?.displayName).toBe(' Asha ');
			});
		});

		it('changes a name and a phone number, and gives a staff ID once', async () => {
			await people.create(person('asha', { phone: '+919800000001' }));
			expect(await people.setProfile('asha', { displayName: 'Asha D' })).toMatchObject({
				displayName: 'Asha D',
				phone: '+919800000001',
			});
			expect(await people.setProfile('asha', { displayName: 'Asha D', phone: null })).toMatchObject({
				phone: null,
			});
			expect(await people.setProfile('gone', { displayName: 'Nobody' })).toBeNull();
			const name = { firstName: 'Asha', surname: 'Das', displayName: 'Asha Das' };
			expect(
				await transactions.withTransaction((context) => people.setName('asha', name, context)),
			).toMatchObject(name);
			expect(await people.setName('gone', name)).toBeNull();

			await put(AdminUserModel, { _id: 'binu', displayName: 'Binu', createdAt: new Date(NOW) });
			await put(PinCredentialModel, { _id: 'pin1', adminUserId: 'binu' });
			expect((await people.listWithoutStaffId()).map((one) => [one.id, one.pinConfigured])).toEqual([
				// An account added here carries the moment it was added, which is later.
				['binu', true],
				['asha', false],
			]);
			expect(await people.setStaffId('asha', 'stas0001')).toBe(true);
			expect(await people.setStaffId('asha', 'stas0002')).toBe(false);
			expect(await people.setStaffId('binu', 'stbi0001')).toBe(true);
			expect((await people.findById('asha'))?.staffId).toBe('stas0001');
			expect(await people.listWithoutStaffId()).toEqual([]);
		});
	});

	describe('staff IDs held for one person', () => {
		const ids = new MongoStaffIdReservationRepository();
		const reserve = (staffId: string) => ids.reserve({ staffId, reservedFor: 'invite', refId: 'inv1', at: AT });

		it('holds an ID once, whoever asks first', async () => {
			expect((await Promise.all([reserve('stas0001'), reserve('stas0001')])).sort()).toEqual([false, true]);
			expect(await stored(StaffIdReservationModel, 'stas0001')).toMatchObject({
				reservedFor: 'invite',
				refId: 'inv1',
				reservedAt: new Date(AT),
			});
			vi.spyOn(StaffIdReservationModel, 'create').mockRejectedValueOnce(refused);
			await expect(reserve('stas0002')).rejects.toThrow('not authorized');
		});

		it('finds a sign-in name taken by a username, a staff ID, or the start of an email or an open invite', async () => {
			await put(
				AdminUserModel,
				{ _id: 'u1', username: 'asha' },
				{ _id: 'u2', staffId: 'stbi0001', email: 'Binu.K@example.test' },
			);
			const invite = (id: string, emailNormalized: string, over: Doc = {}): Doc => ({
				_id: id,
				emailNormalized,
				acceptedAt: null,
				revokedAt: null,
				...over,
			});
			await put(
				AdminInviteModel,
				invite('i1', 'chitra@example.test'),
				invite('i2', 'dipa@example.test', { revokedAt: new Date(AT) }),
				invite('i3', 'esha@example.test', { acceptedAt: new Date(AT) }),
			);
			for (const taken of ['asha', 'stbi0001', 'binu.k', 'chitra'])
				expect([taken, await ids.signInNameTaken(taken)]).toEqual([taken, true]);
			for (const free of ['binu', 'binuxk', 'dipa', 'esha', 'chitr'])
				expect([free, await ids.signInNameTaken(free)]).toEqual([free, false]);
		});
	});
});
