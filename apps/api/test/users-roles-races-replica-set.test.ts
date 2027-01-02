import { randomUUID } from 'node:crypto';

import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import {
	AdminInviteModel,
	AdminUserExtraPermissionModel,
	AdminUserLocationsModel,
	AdminUserModel,
	AdminUserRoleAssignmentModel,
	AuditLogModel,
	AuthRateLimitModel,
	DATA_MIGRATIONS,
	LocationModel,
	MongoAdminInviteRepository,
	MongoAdminUserAuthRepository,
	MongoAdminUserExtraPermissionRepository,
	MongoAdminUserRepository,
	MongoAdminUserRoleAssignmentRepository,
	MongoAuditLogRepository,
	MongoAuthRateLimitRepository,
	MongoAuthSessionRepository,
	MongoLocationRepository,
	MongoRoleRepository,
	MongoStaffIdReservationRepository,
	MongoTransactionManager,
	MongoWaitingMessageRepository,
	PasswordCredentialModel,
	PinCredentialModel,
	RoleModel,
	StaffIdReservationModel,
	SYSTEM_ROLE_IDS,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	ensureSystemRoles,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import type { AdminRole, AdminUserAuthState, PermissionCode } from '@saha-textile/contracts';
import { AUTH_RATE_LIMIT_POLICY, type NotificationMessage } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AccessService } from '../src/access/access.service';
import { PeoplePlacesService } from '../src/access/people-places.service';
import { StaffIdService } from '../src/access/staff-id.service';
import { AdminUsersService } from '../src/admin/admin-users.service';
import { RolesService } from '../src/admin/roles.service';
import { AdminInviteService } from '../src/auth/admin-invite.service';
import { AuthService, PIN_MAX_ATTEMPTS } from '../src/auth/auth.service';
import { WaitingMessages } from '../src/infra/waiting-messages';

/**
 * Users and Roles raced on the real replica set (owner's rule "right with any number of copies"; the review of 23 Dec
 * 2026). Each "copy" is its own set of services over the same test database, started together outside any session.
 * Roles, assignments, extras, invitations, the staff ID reservation, the PIN record, the limiter and the audit trail
 * are the real Mongo repositories with their real indexes; only the password hasher and the email are stand-ins.
 *
 * A double press, a retry and two API copies each end with ONE change:
 * - the last Administrator is never demoted or switched off, even when two changes that each look safe cross;
 * - the same role given twice is one assignment and one audit row; two roles given at once leave one, with its level;
 * - the same extra given twice is one live row and one audit row, with its module's See given once beside it;
 * - a role saved twice without a See leaves it once with each holder whose extra needs it, and with nobody else; an
 *   extra given, a role given or a See taken away at the same moment never leaves an extra without its See;
 * - a role is never given and deleted in the same moment;
 * - an invitation sent twice is one invitation and one email; accepted twice, it makes one account;
 * - a staff ID claimed by two copies goes to one, and an account's ID is written once;
 * - forty PIN guesses sent together are checked five times, then the PIN is locked;
 * - thirty password-reset requests for one address sent together get exactly the limit;
 * - a person's places saved twice is one change, and a card filled before somebody else's change is refused;
 * - Edit user's Save (names, role, places, on or off) pressed twice is one change of each part; stopped between two
 *   parts, or refused in the last one, it leaves nothing; of two people who opened the same copy only one is saved;
 * - the two release migrations run twice change nothing the second time.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/users-roles-races-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_users_roles_races';
// A busy machine takes longer than the usual five seconds over these.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 180_000 });

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const PIN_HASH = 'pin-hash';
const RIGHT_PIN = '482915';
const PASSWORD = 'copper-kettle-orbit-violin-27';

/** The edit log of a server that goes away just as it writes the line of `action`. */
class StopsAt extends MongoAuditLogRepository {
	constructor(private readonly action: string) {
		super();
	}
	override async append(...[entry, context]: Parameters<MongoAuditLogRepository['append']>) {
		if (entry.action === this.action) throw new Error(`stopped at ${this.action}`);
		return super.append(entry, context);
	}
}

/** One API copy: its own repositories and services over the shared database. */
function copy(sent: NotificationMessage[] = [], audit = new MongoAuditLogRepository()) {
	const roles = new MongoRoleRepository();
	const assignments = new MongoAdminUserRoleAssignmentRepository();
	const extras = new MongoAdminUserExtraPermissionRepository();
	const adminAuth = new MongoAdminUserAuthRepository();
	const adminUsers = new MongoAdminUserRepository();
	const locations = new MongoLocationRepository();
	const invites = new MongoAdminInviteRepository();
	const transactions = new MongoTransactionManager();
	const access = new AccessService(roles, assignments, extras, adminAuth, locations);
	const staffIds = new StaffIdService(new MongoStaffIdReservationRepository());
	const places = new PeoplePlacesService(locations, audit, transactions, access);
	const notifications = {
		send: async (message: NotificationMessage) => {
			sent.push(message);
			return { status: 'sent' as const, providerMessageId: 'test', outboxEntryId: 'test' };
		},
		isChannelEnabled: async () => true,
	};
	// The pieces of AuthService an invitation uses: hashes are the value itself, so a test can read them.
	const authForInvites = {
		normalizeEmail: (value: string) => value.trim().toLowerCase(),
		hash: (value: string) => `h:${value}`,
		hashMatches: (value: string, stored: string) => stored === `h:${value}`,
		messageSecrets: (id: string) => [`secret-of-${id}`],
		findByHash: (value: string, lookup: (hash: string) => Promise<unknown>) => lookup(`h:${value}`),
		hashPassword: async (value: string) => `pw:${value}`,
		accountLink: (_audience: string, page: string, token: string) => `https://admin.test${page}?token=${token}`,
	};
	return {
		access,
		adminAuth,
		users: new AdminUsersService(
			roles,
			assignments,
			adminAuth,
			adminUsers,
			new MongoAuthSessionRepository(),
			audit,
			extras,
			invites,
			locations,
			transactions,
			access,
			staffIds,
			places,
		),
		roles: new RolesService(roles, assignments, adminAuth, audit, transactions, access),
		places,
		invites: new AdminInviteService(
			authForInvites as never,
			invites,
			adminAuth,
			adminUsers,
			audit,
			notifications,
			transactions,
			roles,
			assignments,
			extras,
			locations,
			access,
			staffIds,
			new WaitingMessages(new MongoWaitingMessageRepository()),
		),
	};
}

describe.runIf(hasMongoEnv())('Users and Roles: a change made twice at once happens once (rs0)', () => {
	/** Every test works on its own people and roles, so the tests never share a row. */
	const fresh = (name: string) => `${name}_${randomUUID().slice(0, 8)}`;

	async function person(level: AdminRole, roleId?: string, over: Record<string, unknown> = {}): Promise<string> {
		const id = `adm_${randomUUID()}`;
		await AdminUserModel.create({
			_id: id,
			email: `${id}@example.test`,
			emailVerified: true,
			displayName: 'Test Person',
			role: level,
			status: 'active',
			...over,
		});
		if (roleId) await hold(id, roleId);
		return id;
	}

	async function hold(userId: string, roleId: string): Promise<void> {
		await AdminUserRoleAssignmentModel.create({
			_id: `ura_${randomUUID()}`,
			userId,
			roleId,
			assignedByUserId: null,
			assignedAt: new Date(),
		});
	}

	async function role(level: AdminRole, permissions: PermissionCode[] = []): Promise<string> {
		const id = `role_${randomUUID()}`;
		await RoleModel.create({
			_id: id,
			key: fresh('role').replace(/_/g, '-'),
			label: 'Test role',
			baseRole: level,
			permissions,
			isSystem: false,
		});
		return id;
	}

	/** The copy a form of this role is filled from, as the admin reads it. */
	const copyOf = async (roleId: string): Promise<string> => (await copy().roles.get(roleId)).updatedAt;

	const administrator = () => person('admin', SYSTEM_ROLE_IDS.administrator);
	const liveRoles = (userId: string) => AdminUserRoleAssignmentModel.find({ userId, revokedAt: null }).lean().exec();
	const audits = (action: string, filter: Record<string, unknown>) =>
		AuditLogModel.countDocuments({ action, ...filter }).exec();
	const activeAdministrators = async (among: string[]) => {
		const holders = await AdminUserRoleAssignmentModel.find({
			roleId: SYSTEM_ROLE_IDS.administrator,
			revokedAt: null,
			userId: { $in: among },
		})
			.lean()
			.exec();
		return AdminUserModel.countDocuments({
			_id: { $in: holders.map((row) => row.userId) },
			status: 'active',
		}).exec();
	};

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all(
			[
				AdminUserModel,
				RoleModel,
				AdminUserRoleAssignmentModel,
				AdminUserExtraPermissionModel,
				StaffIdReservationModel,
				AdminInviteModel,
				AuditLogModel,
				PinCredentialModel,
				PasswordCredentialModel,
				AuthRateLimitModel,
				AdminUserLocationsModel,
				LocationModel,
			].map((model) => (model as { syncIndexes(): Promise<unknown> }).syncIndexes()),
		);
		await ensureSystemRoles();
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it('keeps an Administrator when one is demoted and the other demotes themselves at the same moment', async () => {
		// The only two Administrators of this test; others from other tests are switched off for its length, so the
		// count the rule reads is these two.
		await AdminUserModel.updateMany({}, { $set: { status: 'disabled' } }).exec();
		const first = await administrator();
		const second = await administrator();
		const staffRole = await role('staff', ['attendance.use']);

		const results = await raceAtOnce(2, (index) =>
			copy().users.setRole(first, index === 0 ? second : first, staffRole, null),
		);

		// Each change alone is allowed (another Administrator remains); together they would leave none.
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(await activeAdministrators([first, second])).toBe(1);
		expect(await audits('admin.user.role.assign', { targetUserId: { $in: [first, second] } })).toBe(1);
		await AdminUserModel.updateMany({ _id: { $nin: [first, second] } }, { $set: { status: 'active' } }).exec();
	});

	it('keeps an Administrator when two Administrators switch each other off at the same moment', async () => {
		await AdminUserModel.updateMany({}, { $set: { status: 'disabled' } }).exec();
		const first = await administrator();
		const second = await administrator();

		const results = await raceAtOnce(2, (index) =>
			copy().users.setStatus(index === 0 ? first : second, index === 0 ? second : first, 'disabled', null, null),
		);

		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(await activeAdministrators([first, second])).toBe(1);
		expect(await audits('admin.user.status.change', { targetUserId: { $in: [first, second] } })).toBe(1);
		await AdminUserModel.updateMany({ _id: { $nin: [first, second] } }, { $set: { status: 'active' } }).exec();
	});

	it('gives the same role once when the button is pressed four times at once, and writes the level with it', async () => {
		const owner = await administrator();
		const target = await person('staff');
		const manager = await role('admin', ['order.index', 'order.edit']);

		const results = await raceAtOnce(4, () => copy().users.setRole(owner, target, manager, null));

		// Nobody is told it failed: the later presses find the role already theirs.
		expect(results.every((result) => result.ok)).toBe(true);
		const live = await liveRoles(target);
		expect(live.map((row) => row.roleId)).toEqual([manager]);
		expect((await AdminUserModel.findById(target).lean().exec())?.role).toBe('admin');
		expect(await audits('admin.user.role.assign', { targetUserId: target })).toBe(1);
	});

	it('leaves a person one role, and that role’s level, when two different roles are given at once', async () => {
		const owner = await administrator();
		const target = await person('staff', await role('staff', ['attendance.use']));
		const manager = await role('admin', ['order.index']);
		const packer = await role('staff', ['order.check']);

		await raceAtOnce(2, (index) => copy().users.setRole(owner, target, index === 0 ? manager : packer, null));

		const live = await liveRoles(target);
		expect(live).toHaveLength(1);
		const kept = live[0]?.roleId;
		expect([manager, packer]).toContain(kept);
		expect((await AdminUserModel.findById(target).lean().exec())?.role).toBe(kept === manager ? 'admin' : 'staff');
	});

	it('gives the same extra once when two copies give it at the same moment', async () => {
		const owner = await administrator();
		const target = await person('staff');

		const results = await raceAtOnce(3, () => copy().users.giveExtras(owner, target, ['stock.approve'], null));

		expect(results.every((result) => result.ok)).toBe(true);
		expect(
			await AdminUserExtraPermissionModel.countDocuments({
				userId: target,
				code: 'stock.approve',
				takenAwayAt: null,
			}),
		).toBe(1);
		expect(await audits('admin.user.extra.give', { targetUserId: target })).toBe(1);
		expect((await copy().access.of(target))?.permissions).toEqual(['stock.approve', 'stock.index']);
	});

	describe('a role two people have open', () => {
		const BEFORE: PermissionCode[] = ['order.index', 'order.edit', 'product.index'];
		const standing = async (roleId: string) => (await RoleModel.findById(roleId).lean().exec())?.permissions;

		it('keeps away a permission the first one took away, when the second one saves a form filled before', async () => {
			const first = await administrator();
			const second = await administrator();
			const edited = await role('staff', BEFORE);
			const holder = await person('staff', edited);
			const expectedUpdatedAt = await copyOf(edited);

			await copy().roles.update(first, edited, { expectedUpdatedAt, permissions: ['order.index'] }, null);
			await expect(
				copy().roles.update(
					second,
					edited,
					{ expectedUpdatedAt, permissions: [...BEFORE, 'coupon.index'] },
					null,
				),
			).rejects.toMatchObject({ response: { issues: [{ code: 'stale_revision' }] } });

			expect(await standing(edited)).toEqual(['order.index']);
			expect((await copy().access.of(holder))?.permissions).toEqual(['order.index']);
			expect(await audits('admin.role.update', { entityId: edited })).toBe(1);
			// Opened again, the second one's change goes through on what the first one left.
			await copy().roles.update(
				second,
				edited,
				{ expectedUpdatedAt: await copyOf(edited), permissions: ['order.index', 'coupon.index'] },
				null,
			);
			expect(await standing(edited)).toEqual(['order.index', 'coupon.index']);
		});

		it('saves one of two forms sent at the same moment, and refuses the other', async () => {
			const owner = await administrator();
			for (let round = 0; round < 5; round += 1) {
				const edited = await role('staff', BEFORE);
				const expectedUpdatedAt = await copyOf(edited);
				const wanted: PermissionCode[][] = [['order.index'], ['product.index']];

				const results = await raceAtOnce(2, (index) =>
					copy().roles.update(owner, edited, { expectedUpdatedAt, permissions: wanted[index] }, null),
				);

				const won = results.filter((result) => result.ok);
				expect(won).toHaveLength(1);
				expect(results.find((result) => !result.ok)?.error).toMatchObject({
					response: { issues: [{ code: 'stale_revision' }] },
				});
				expect(await standing(edited)).toEqual(wanted[won[0]?.index ?? -1]);
				expect(await audits('admin.role.update', { entityId: edited })).toBe(1);
			}
		});
	});

	describe('a role saved without a See its holders’ extras need', () => {
		const liveExtras = async (userId: string) =>
			(
				await AdminUserExtraPermissionModel.find({ userId, takenAwayAt: null }).sort({ code: 1 }).lean().exec()
			).map((row) => row.code);
		const extra = (userId: string, code: PermissionCode) => ({
			_id: `xp_${randomUUID()}`,
			userId,
			code,
			givenByUserId: null,
			givenAt: new Date(),
			takenAwayAt: null,
			takenAwayByUserId: null,
		});
		const keptRows = (targetUserId: string) =>
			audits('admin.user.extra.give', { targetUserId, 'metadata.reason': 'see_kept_for_extras' });
		const withoutSee = { permissions: ['order.index'] as PermissionCode[] };

		it('leaves the See once with each of many holders whose extra needs it, and gives nobody anything, when saved twice at once', async () => {
			const owner = await administrator();
			const edited = await role('staff', ['order.index', 'product.index']);
			// More than two pages of holders; every third holds an extra that needs the See the edit takes out.
			const holders = Array.from({ length: 205 }, () => `adm_${randomUUID()}`);
			const keepers = holders.filter((_, at) => at % 3 === 0);
			await AdminUserModel.insertMany(
				holders.map((id) => ({
					_id: id,
					email: `${id}@example.test`,
					emailVerified: true,
					displayName: 'Test Person',
					role: 'staff',
					status: 'active',
				})),
			);
			await AdminUserRoleAssignmentModel.insertMany(
				holders.map((userId) => ({
					_id: `ura_${randomUUID()}`,
					userId,
					roleId: edited,
					assignedByUserId: null,
					assignedAt: new Date(),
				})),
			);
			await AdminUserExtraPermissionModel.insertMany(keepers.map((userId) => extra(userId, 'product.edit')));
			// An extra of a module the role never let them see: the edit must not give that See.
			const never = holders[1] as string;
			await AdminUserExtraPermissionModel.create([extra(never, 'coupon.edit')]);
			// The role is above this one's level, so it gave them nothing to keep.
			const adminRole = await role('admin', ['product.index']);
			const above = await person('staff', adminRole);
			await AdminUserExtraPermissionModel.create([extra(above, 'product.edit')]);

			expect(await copy().roles.seeKept(edited, ['product.index'])).toEqual({ people: keepers.length });
			const saved = { ...withoutSee, expectedUpdatedAt: await copyOf(edited) };
			const results = await raceAtOnce(2, () => copy().roles.update(owner, edited, saved, null));
			await copy().roles.update(
				owner,
				adminRole,
				{ ...withoutSee, expectedUpdatedAt: await copyOf(adminRole) },
				null,
			);

			// The second press finds the role saved already; what it asked for stands.
			expect(results.filter((result) => result.ok)).toHaveLength(1);
			expect(results.find((result) => !result.ok)?.error).toMatchObject({
				response: { issues: [{ code: 'stale_revision' }] },
			});
			const sees = await AdminUserExtraPermissionModel.find({
				userId: { $in: holders },
				code: 'product.index',
				takenAwayAt: null,
			})
				.lean()
				.exec();
			expect(sees.map((row) => row.userId).sort()).toEqual([...keepers].sort());
			expect(await audits('admin.user.extra.give', { targetUserId: { $in: holders } })).toBe(keepers.length);
			expect(await keptRows(keepers[0] as string)).toBe(1);
			expect(await liveExtras(never)).toEqual(['coupon.edit']);
			expect(await liveExtras(above)).toEqual(['product.edit']);
			expect((await copy().access.of(keepers[0] as string))?.permissions).toEqual([
				'order.index',
				'product.edit',
				'product.index',
			]);
			expect((await copy().access.of(holders[1] as string))?.permissions).toEqual(['coupon.edit', 'order.index']);
		});

		it('never leaves an extra without its See when the extra, the role or the See changes hands at the same moment', async () => {
			const owner = await administrator();
			for (let round = 0; round < 5; round += 1) {
				const edited = await role('staff', ['order.index', 'product.index']);
				const other = await role('staff', ['order.index']);
				const [given, moved, joins, stripped] = await Promise.all([
					person('staff', edited),
					person('staff', edited),
					person('staff', other),
					person('staff', edited),
				]);
				await AdminUserExtraPermissionModel.insertMany([
					extra(moved, 'product.edit'),
					extra(stripped, 'product.edit'),
					extra(stripped, 'product.index'),
				]);

				const saved = { ...withoutSee, expectedUpdatedAt: await copyOf(edited) };
				const results = await raceAtOnce(5, async (index) => {
					if (index === 0) await copy().roles.update(owner, edited, saved, null);
					else if (index === 1) await copy().users.giveExtras(owner, given, ['product.edit'], null);
					else if (index === 2) await copy().users.setRole(owner, moved, other, null);
					else if (index === 3) await copy().users.setRole(owner, joins, edited, null);
					else await copy().users.takeExtraAway(owner, stripped, 'product.index', null);
				});

				// Only the See being taken away may be refused, in words, when the edit went first.
				expect(results.filter((result) => !result.ok && result.index !== 4)).toEqual([]);
				for (const userId of [given, moved, stripped])
					expect((await copy().access.of(userId))?.permissions).toEqual([
						'order.index',
						'product.edit',
						'product.index',
					]);
				expect((await copy().access.of(joins))?.permissions).toEqual(['order.index']);
				expect(await liveExtras(joins)).toEqual([]);
			}
		});
	});

	it('never gives a role and deletes it in the same moment', async () => {
		const owner = await administrator();
		const target = await person('staff');
		const doomed = await role('staff', ['attendance.use']);

		await raceAtOnce(2, async (index) => {
			if (index === 0) await copy().users.setRole(owner, target, doomed, null);
			else await copy().roles.remove(owner, doomed, null);
		});

		const exists = (await RoleModel.countDocuments({ _id: doomed })) === 1;
		const held = (await liveRoles(target)).some((row) => row.roleId === doomed);
		// Given and kept, or deleted and not given: never a person holding a role that is gone.
		expect(held).toBe(exists);
	});

	it('sends one invitation and one email when Send is pressed twice at once', async () => {
		const owner = await administrator();
		const packer = await role('staff', ['order.check']);
		const email = `${fresh('invite')}@example.test`;
		const sent: NotificationMessage[] = [];

		const results = await raceAtOnce(2, () =>
			copy(sent).invites.create({
				request: { email, firstName: 'Riya', surname: 'Dutta', roleId: packer },
				invitedByUserId: owner,
			}),
		);

		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(
			await AdminInviteModel.countDocuments({ emailNormalized: email, acceptedAt: null, revokedAt: null }),
		).toBe(1);
		expect(sent.filter((message) => message.destination === email)).toHaveLength(1);
	});

	it('makes one account, with its role, extras and staff ID, when an invitation is accepted twice at once', async () => {
		const owner = await administrator();
		const packer = await role('staff', ['order.check']);
		const email = `${fresh('accept')}@example.test`;
		const sent: NotificationMessage[] = [];
		const invite = await copy(sent).invites.create({
			request: { email, firstName: 'Priya', surname: 'Ghosh', roleId: packer, extras: ['stock.hold'] },
			invitedByUserId: owner,
		});
		const token = String(sent[0]?.variables?.['token']);

		const results = await raceAtOnce(2, () => copy().invites.accept({ token, password: PASSWORD }));

		expect(results.filter((result) => result.ok)).toHaveLength(1);
		const accounts = await AdminUserModel.find({ email }).lean().exec();
		expect(accounts).toHaveLength(1);
		const account = accounts[0];
		expect(account?.staffId).toBe(invite.staffId);
		expect(account?.staffId).toMatch(/^ghpr\d{4}$/);
		expect(account?.role).toBe('staff');
		expect((await liveRoles(String(account?._id))).map((row) => row.roleId)).toEqual([packer]);
		// The extra it carried, and its module's See, which the role does not give: one row each.
		const extras = await AdminUserExtraPermissionModel.find({ userId: account?._id, takenAwayAt: null })
			.lean()
			.exec();
		expect(extras.map((row) => row.code).sort()).toEqual(['stock.hold', 'stock.index']);
		expect(await audits('admin.invite.accept', { entityId: invite.id })).toBe(1);
	});

	it('refuses an invitation at acceptance when the person who sent it has since been switched off', async () => {
		const owner = await administrator();
		const inviter = await administrator();
		const packer = await role('staff', ['order.check']);
		const email = `${fresh('void')}@example.test`;
		const sent: NotificationMessage[] = [];
		await copy(sent).invites.create({
			request: { email, firstName: 'Arijit', surname: 'Paul', roleId: packer },
			invitedByUserId: inviter,
		});
		const token = String(sent[0]?.variables?.['token']);
		// Switching the inviter off withdraws what they sent, in the same transaction.
		await copy().users.setStatus(owner, inviter, 'disabled', null, null);

		await expect(copy().invites.accept({ token, password: PASSWORD })).rejects.toThrow();
		expect(await AdminUserModel.countDocuments({ email })).toBe(0);
		expect(await AdminInviteModel.countDocuments({ emailNormalized: email, revokedAt: { $ne: null } })).toBe(1);
	});

	it('gives a staff ID to one of two copies that draw the same one, and writes an account’s ID once', async () => {
		const reservations = () => new MongoStaffIdReservationRepository();
		const staffId = `zz${randomUUID()
			.replace(/[^a-z]/g, '')
			.padEnd(2, 'q')
			.slice(0, 2)}${1000 + Math.floor(Math.random() * 9000)}`;

		const claims = await raceAtOnce(6, (index) =>
			reservations().reserve({
				staffId,
				reservedFor: 'invite',
				refId: `inv_${index}`,
				at: new Date().toISOString(),
			}),
		);
		expect(claims.filter((claim) => claim.ok && claim.value === true)).toHaveLength(1);
		expect(claims.every((claim) => claim.ok)).toBe(true);

		const target = await person('staff');
		const writes = await raceAtOnce(2, (index) =>
			new MongoAdminUserRepository().setStaffId(target, index === 0 ? staffId : `${staffId.slice(0, 4)}0000`),
		);
		expect(writes.filter((write) => write.ok && write.value === true)).toHaveLength(1);
	});

	it('checks forty PIN guesses sent together five times, then locks the PIN and checks no more', async () => {
		const target = await person('staff');
		await PinCredentialModel.create({ _id: `pincred_${target}`, adminUserId: target, pinHash: PIN_HASH });
		let checked = 0;
		const auth = () =>
			new AuthService(
				{ cookies: { csrfSecret: 'test-key' }, jwt: { refreshSecret: 'test-refresh' } } as never,
				{
					// Counts only checks of the real PIN; the stand-in hash used to spend the same time is not a check.
					verifyPassword: async (plain: string, hash: string) => {
						if (hash !== PIN_HASH) return false;
						checked += 1;
						return plain === RIGHT_PIN;
					},
				} as never,
				{} as never,
				new MongoAdminUserAuthRepository(),
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				new MongoAuthRateLimitRepository(),
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				new LibphonenumberPhoneCodes(),
			);
		const state = (await new MongoAdminUserAuthRepository().findAuthStateById(target)) as AdminUserAuthState;

		const guesses = await raceAtOnce(40, (index) => auth().verifyAdminPin(state, String(100000 + index)));

		expect(guesses.every((guess) => guess.ok && guess.value !== 'ok')).toBe(true);
		expect(checked).toBe(PIN_MAX_ATTEMPTS);
		const record = await PinCredentialModel.findById(`pincred_${target}`).lean().exec();
		expect(record?.failedPinAttempts).toBe(PIN_MAX_ATTEMPTS);
		expect(record?.pinLockedUntil && record.pinLockedUntil.getTime() > Date.now()).toBe(true);
		// While locked even the right PIN is not looked at.
		expect(await auth().verifyAdminPin(state, RIGHT_PIN)).toBe('locked');
		expect(checked).toBe(PIN_MAX_ATTEMPTS);
	});

	it('lets exactly the limit through when thirty password-reset requests for one address arrive together', async () => {
		const auth = () =>
			new AuthService(
				{ cookies: { csrfSecret: 'test-key' }, jwt: { refreshSecret: 'test-refresh' } } as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				new MongoAuthRateLimitRepository(),
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				new LibphonenumberPhoneCodes(),
			);
		const identifier = `${fresh('reset')}@example.test`;

		const requests = await raceAtOnce(30, () =>
			auth().consumeRateLimit('password_reset', { identifier, ip: '203.0.113.7' }),
		);

		expect(requests.every((request) => request.ok)).toBe(true);
		const allowed = requests.filter((request) => request.ok && request.value.allowed);
		expect(allowed).toHaveLength(AUTH_RATE_LIMIT_POLICY.password_reset.identifier?.max ?? 0);
	});

	async function location(): Promise<string> {
		const id = `loc_${randomUUID()}`;
		const now = new Date().toISOString();
		await LocationModel.collection.insertOne({
			_id: id,
			name: 'Test shop',
			// The six characters a fresh name ends with: a short code is one location's alone.
			shortCode: fresh('T').slice(-6).toUpperCase(),
			warehouse: true,
			store: true,
			office: false,
			stateCode: '19',
			active: true,
			createdAt: now,
			updatedAt: now,
		} as never);
		return id;
	}

	it('writes a person’s places once when the same card is saved twice at once', async () => {
		const owner = await administrator();
		const target = await person('staff');
		const locationId = await location();

		const saves = await raceAtOnce(2, () =>
			copy().places.save(
				owner,
				target,
				{ worksAt: [locationId], looksAt: [], homeLocationId: locationId, expectedUpdatedAt: null },
				null,
			),
		);

		expect(saves.every((save) => save.ok)).toBe(true);
		expect(await audits('admin.user.places.change', { targetUserId: target })).toBe(1);
		expect((await copy().places.of(target)).worksAt).toEqual([locationId]);

		// Two people open the card. The first takes the location away; the second's card, still showing it, is refused.
		const opened = (await copy().places.of(target)).updatedAt;
		const card = { worksAt: [] as string[], looksAt: [] as string[], homeLocationId: null };
		const shown = { ...card, looksAt: [locationId], expectedUpdatedAt: opened };
		// The person moves their own pill meanwhile: that is no change of their locations.
		await new MongoLocationRepository().setChip(target, locationId);
		await copy().places.save(owner, target, { ...card, expectedUpdatedAt: opened }, null);
		await expect(copy().places.save(owner, target, shown, null)).rejects.toMatchObject({
			status: 409,
			response: { issues: [{ code: 'stale_revision' }] },
		});
		const gone = await copy().places.of(target);
		expect([gone.worksAt, gone.looksAt, gone.currentLocationId]).toEqual([[], [], null]);

		// Two different cards filled from the same copy and saved at the same moment: one is saved, the other refused.
		for (let round = 0; round < 5; round++) {
			const expectedUpdatedAt = (await copy().places.of(target)).updatedAt;
			const before = await audits('admin.user.places.change', { targetUserId: target });
			const cards = [
				{ ...card, worksAt: round % 2 ? [] : [locationId], everyPlace: 'none' as const, expectedUpdatedAt },
				{ ...card, everyPlace: round % 2 ? ('look' as const) : ('work' as const), expectedUpdatedAt },
			];
			const pair = await raceAtOnce(2, (index) =>
				copy().places.save(owner, target, cards[index] as (typeof cards)[number], null),
			);
			expect(pair.filter((save) => save.ok)).toHaveLength(1);
			expect(await audits('admin.user.places.change', { targetUserId: target })).toBe(before + 1);
			const won = cards[pair.findIndex((save) => save.ok)];
			const held = await copy().places.of(target);
			expect([held.worksAt, held.everyPlace]).toEqual([won?.worksAt, won?.everyPlace]);
		}
	});

	describe('Edit user saved in one press', () => {
		/** The rows each part writes, in the order the parts are saved. */
		const ROWS = [
			'admin.user.name.change',
			'admin.user.staff_id.give',
			'admin.user.role.assign',
			'admin.user.places.change',
			'admin.user.status.change',
		];
		/** Everything a Save of Edit user may write to a person. */
		async function all(userId: string) {
			const account = await AdminUserModel.findById(userId).lean().exec();
			const places = await AdminUserLocationsModel.findById(userId).lean().exec();
			return {
				account: [account?.displayName, account?.staffId ?? null, account?.role, account?.status],
				versions: [account?.permissionsVersion, account?.tokenVersion, account?.updatedAt],
				roles: (await liveRoles(userId)).map((row) => row.roleId),
				worksAt: places?.worksAt ?? null,
				rows: await Promise.all(ROWS.map((action) => audits(action, { targetUserId: userId }))),
			};
		}
		/** An owner, a person who has joined without a staff ID, and every part of them changed. */
		async function opened() {
			const owner = await administrator();
			const target = await person('staff', await role('staff', ['attendance.use']));
			const locationId = await location();
			const change = {
				expectedUpdatedAt: (await copy().users.authority(target)).updatedAt,
				name: { firstName: 'Changed', surname: 'Person' },
				roleId: await role('admin', ['order.index']),
				places: {
					worksAt: [locationId],
					looksAt: [],
					homeLocationId: locationId,
					everyPlace: 'none' as const,
					expectedUpdatedAt: null,
				},
				status: 'disabled' as const,
			};
			return { owner, target, change };
		}

		it('is one change of each part when it is pressed four times at once', async () => {
			const { owner, target, change } = await opened();
			const presses = await raceAtOnce(4, () => copy().users.save(owner, target, change, null));
			// Nobody is told it failed: the later presses find everything as they ask for it.
			expect(presses.flatMap((press) => (press.ok ? [] : [press.error]))).toEqual([]);
			expect(await all(target)).toMatchObject({
				account: ['Changed Person', expect.stringMatching(/^pech\d{4}$/), 'admin', 'disabled'],
				roles: [change.roleId],
				worksAt: change.places.worksAt,
				rows: [1, 1, 1, 1, 1],
			});
		});

		it('leaves nothing when the server stops between two parts, and the next press saves it all', async () => {
			const { owner, target, change } = await opened();
			const before = await all(target);
			for (const action of ROWS) {
				const stopped = copy([], new StopsAt(action)).users.save(owner, target, change, null);
				await expect(stopped).rejects.toThrow(`stopped at ${action}`);
				expect([action, await all(target)]).toEqual([action, before]);
			}
			await copy().users.save(owner, target, change, null);
			expect((await all(target)).rows).toEqual([1, 1, 1, 1, 1]);
		});

		it('leaves nothing when the last part is refused', async () => {
			const { target, change } = await opened();
			// A store manager who may change all four parts, and works nowhere: the location is not theirs to give.
			const manager = await person(
				'admin',
				await role('admin', [
					'admin_user.update',
					'admin_user_role.assign',
					'location.edit',
					'attendance.use',
					'order.index',
				]),
			);
			const before = await all(target);
			const { status: _later, ...threeParts } = change;
			await expect(copy().users.save(manager, target, threeParts, null)).rejects.toMatchObject({
				response: { issues: [{ path: 'places', code: 'places_beyond_own' }] },
			});
			expect(await all(target)).toEqual(before);

			// Two Administrators rename and switch off each other at the same moment: the one who comes second is no
			// longer active, so the other keeps their name too.
			const pair = [await administrator(), await administrator()];
			const stood = await Promise.all(pair.map(all));
			const opening = await Promise.all(pair.map((id) => copy().users.authority(id)));
			const presses = await raceAtOnce(2, (index) =>
				copy().users.save(
					pair[index] as string,
					pair[1 - index] as string,
					{
						expectedUpdatedAt: opening[1 - index]?.updatedAt ?? null,
						name: change.name,
						status: 'disabled',
					},
					null,
				),
			);
			expect(presses.filter((press) => press.ok)).toHaveLength(1);
			const winner = presses.findIndex((press) => press.ok);
			expect(await all(pair[winner] as string)).toEqual(stood[winner]);
			expect((await all(pair[1 - winner] as string)).account).toEqual([
				'Changed Person',
				expect.any(String),
				'admin',
				'disabled',
			]);
		});

		it('saves one of two people who opened the same copy, and the other’s whole form is refused', async () => {
			for (let round = 0; round < 5; round++) {
				const { owner, target, change } = await opened();
				const forms = [
					{ ...change, name: undefined, places: undefined, status: undefined },
					{ ...change, roleId: undefined, name: { firstName: 'Other', surname: 'Name' } },
				];
				const pair = await raceAtOnce(2, (index) =>
					copy().users.save(owner, target, forms[index] as (typeof forms)[number], null),
				);
				expect(pair.filter((press) => press.ok)).toHaveLength(1);
				expect(pair.flatMap((press) => (press.ok ? [] : [press.error]))).toMatchObject([
					{ status: 409, response: { issues: [{ code: 'stale_revision' }] } },
				]);
				// The one saved is there whole, and nothing of the other.
				expect((await all(target)).rows).toEqual(pair[0]?.ok ? [0, 0, 1, 0, 0] : [1, 1, 0, 1, 1]);
			}
		});

		it('a permission given and a role taken away meanwhile stand; signing in meanwhile is no change', async () => {
			const { owner, target, change } = await opened();
			await copy().adminAuth.recordSuccessfulLogin(target, new Date().toISOString(), 'password');
			expect((await copy().users.authority(target)).updatedAt).toBe(change.expectedUpdatedAt);
			await copy().users.giveExtras(owner, target, ['order.edit'], null);
			const given = await all(target);
			await expect(copy().users.save(owner, target, change, null)).rejects.toMatchObject({ status: 409 });
			expect(await all(target)).toEqual(given);
		});
	});

	it('changes nothing when the two release migrations run a second time', async () => {
		const migration = (id: string) => {
			const found = DATA_MIGRATIONS.find((one) => one.id === id);
			if (!found) throw new Error(`no migration ${id}`);
			return found;
		};
		// A role made before the build: "Change order status", a books permission and one that nothing uses.
		const old = await role('admin', ['order.update', 'accounts.lock', 'tax.index']);
		const named = await person('staff', undefined, { firstName: 'Moulik', surname: 'Patra' });
		const unnamed = await person('staff');
		const inviteId = `inv_${randomUUID()}`;
		await AdminInviteModel.create({
			_id: inviteId,
			emailNormalized: `${fresh('old')}@example.test`,
			role: 'staff',
			invitedByUserId: named,
			tokenHash: fresh('hash'),
			expiresAt: new Date(Date.now() + 60_000),
		});

		await migration('0043-users-and-roles-roles').up();
		await migration('0044-users-and-roles-people').up();
		const after = (await RoleModel.findById(old).lean().exec())?.permissions ?? [];
		expect(after).toEqual(
			expect.arrayContaining([
				'order.check',
				'order.invoice',
				'order.ship',
				'order.cancel',
				'payroll.approve',
				'gst_return.approve',
			]),
		);
		expect(after).not.toContain('tax.index');
		const staffId = (await AdminUserModel.findById(named).lean().exec())?.staffId;
		expect(staffId).toMatch(/^pamo\d{4}$/);
		expect((await AdminUserModel.findById(unnamed).lean().exec())?.staffId ?? null).toBeNull();
		const roleCount = await RoleModel.countDocuments({});

		// The owner takes one of the split permissions back off the role; a second run must not put it back.
		await RoleModel.updateOne({ _id: old }, { $pull: { permissions: 'order.invoice' } }).exec();
		await migration('0043-users-and-roles-roles').up();
		await migration('0044-users-and-roles-people').up();

		expect((await RoleModel.findById(old).lean().exec())?.permissions).not.toContain('order.invoice');
		expect(await RoleModel.countDocuments({})).toBe(roleCount);
		expect((await AdminUserModel.findById(named).lean().exec())?.staffId).toBe(staffId);
		expect((await AdminInviteModel.findById(inviteId).lean().exec())?.revokedAt).not.toBeNull();
		expect(await audits('admin.invite.revoke', { entityId: inviteId })).toBe(1);
	});

	it('gives each older extra its See once when the release step runs on three copies at once, and nothing when it runs again', async () => {
		const step = DATA_MIGRATIONS.find((one) => one.id === '0086-see-with-every-extra');
		if (!step) throw new Error('no migration 0086');
		const seesProducts = await role('staff', ['product.index']);
		const aboveLevel = await role('admin', ['product.index']);
		const [alone, byRole, byExtra, above] = await Promise.all([
			person('staff'),
			person('staff', seesProducts),
			person('staff'),
			person('staff', aboveLevel),
		]);
		const older = (userId: string, code: string) => ({
			_id: `xp_${randomUUID()}`,
			userId,
			code,
			givenByUserId: null,
			givenAt: new Date(),
		});
		await AdminUserExtraPermissionModel.insertMany([
			older(alone, 'product.edit'),
			older(alone, 'product.price'),
			// Its See is not in use, and this one left the registry: neither brings anything.
			older(alone, 'refund.action'),
			older(alone, 'order.retired'),
			older(byRole, 'product.edit'),
			older(byExtra, 'product.edit'),
			older(byExtra, 'product.index'),
			older(above, 'product.edit'),
		]);
		const held = async (userId: string) =>
			(await AdminUserExtraPermissionModel.find({ userId, takenAwayAt: null }).lean().exec())
				.map((row) => row.code)
				.sort();
		const version = async (userId: string) =>
			(await AdminUserModel.findById(userId).lean().exec())?.permissionsVersion;

		const results = await raceAtOnce(3, () => step.up());

		const check = async () => {
			expect(await held(alone)).toEqual([
				'order.retired',
				'product.edit',
				'product.index',
				'product.price',
				'refund.action',
			]);
			expect(await held(byRole)).toEqual(['product.edit']);
			expect(await held(byExtra)).toEqual(['product.edit', 'product.index']);
			// A role above the person's level gives nothing, so the See was missing.
			expect(await held(above)).toEqual(['product.edit', 'product.index']);
			for (const [userId, times] of [
				[alone, 1],
				[byRole, 0],
				[byExtra, 0],
				[above, 1],
			] as const) {
				expect(await audits('admin.user.extra.give', { targetUserId: userId, 'metadata.by': 'release' })).toBe(
					times,
				);
				expect(await version(userId)).toBe(times);
			}
		};
		expect(results.filter((result) => !result.ok)).toEqual([]);
		await check();
		expect(await step.up()).toBe('every extra permission already has its module’s See');
		await check();
	});
});
