import { randomUUID } from 'node:crypto';

import { PERMISSION_CODES, PERMISSIONS_NOT_IN_USE, PermissionCode } from '@saha-textile/contracts';
import { extrasWithSee, isWithinTier } from '@saha-textile/core-domain';

import {
	AdminUserExtraPermissionModel,
	AdminUserModel,
	AdminUserRoleAssignmentModel,
	AuditLogModel,
	RoleModel,
	type AdminUserDoc,
	type RoleDoc,
} from '../models/index';

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * Gives one See as an extra with no giver, on the live row the database keeps unique per person and permission.
 * True only when this call wrote it: a row already there, or written by another runner at the same moment (the
 * unique index refuses the second insert), counts as not added.
 */
async function giveSee(userId: string, code: PermissionCode, at: Date): Promise<boolean> {
	const result = await AdminUserExtraPermissionModel.updateOne(
		{ userId, code, takenAwayAt: null },
		{ $setOnInsert: { _id: `xp_${randomUUID()}`, givenByUserId: null, givenAt: at, takenAwayByUserId: null } },
		{ upsert: true },
	)
		.exec()
		.catch((error: unknown) => {
			if ((error as { code?: number }).code === 11000) return { upsertedCount: 0 };
			throw error;
		});
	return result.upsertedCount > 0;
}

/**
 * An extra permission comes with its module's See (owner, 24 Dec 2026). The server gives the See with every extra
 * (core `extrasWithSee`); this step does the same for the extras given before: each person who holds an extra whose
 * module's See neither their role nor another extra gives is given that See as an extra of its own, with no giver
 * (it is the release's), and one audit row per person names the Sees given and the extras they came for.
 *
 * The See is a record of its own from here on: it stays until someone takes it away on Edit user, which the server
 * refuses while an extra of that module still needs it. It follows nothing afterwards (kept as given on purpose,
 * like every extra).
 *
 * What a person holds is worked out as the server works it out: their live roles that are within their level, and
 * their live extras. A code that has left the registry, or that nothing uses yet, opens nothing and brings no See.
 * Nobody loses anything. Safe to run twice, and with two runners at once: each See is one upsert on the live row the
 * database keeps unique per person and permission, and a person is written (their permission version, the audit
 * row) only when this run really added a See.
 */
export async function giveSeeWithExtras(): Promise<string> {
	const extras = await AdminUserExtraPermissionModel.find({ takenAwayAt: null }, { userId: 1, code: 1 })
		.lean<{ userId: string; code: string }[]>()
		.exec();
	if (!extras.length) return 'nobody holds an extra permission';
	const byPerson = new Map<string, PermissionCode[]>();
	for (const extra of extras) {
		const parsed = PermissionCode.safeParse(extra.code);
		if (!parsed.success || PERMISSIONS_NOT_IN_USE.includes(parsed.data)) continue;
		byPerson.set(extra.userId, [...(byPerson.get(extra.userId) ?? []), parsed.data]);
	}
	const roles = new Map(
		(
			await RoleModel.find({}, { permissions: 1, baseRole: 1 })
				.lean<Pick<RoleDoc, '_id' | 'permissions' | 'baseRole'>[]>()
				.exec()
		).map((role) => [role._id, role]),
	);
	const now = new Date();
	const given: string[] = [];
	for (const [userId, codes] of byPerson) {
		const person = await AdminUserModel.findById(userId, { role: 1 })
			.lean<Pick<AdminUserDoc, '_id' | 'role'>>()
			.exec();
		if (!person) continue;
		const assignments = await AdminUserRoleAssignmentModel.find({ userId, revokedAt: null }, { roleId: 1 })
			.lean<{ roleId: string }[]>()
			.exec();
		const fromRoles = assignments.flatMap((assignment) => {
			const role = roles.get(assignment.roleId);
			return role && isWithinTier(role.baseRole, person.role) ? role.permissions : [];
		});
		const missing = extrasWithSee(codes, [...fromRoles, ...codes], PERMISSION_CODES, PERMISSIONS_NOT_IN_USE).filter(
			(code) => !codes.includes(code),
		);
		const added: PermissionCode[] = [];
		for (const code of missing) if (await giveSee(userId, code, now)) added.push(code);
		if (!added.length) continue;
		// Their next request reads what they hold again.
		await AdminUserModel.updateOne({ _id: userId }, { $inc: { permissionsVersion: 1 } }).exec();
		await AuditLogModel.create([
			{
				_id: `audit_${randomUUID()}`,
				actorUserId: null,
				targetUserId: userId,
				audience: 'admin',
				action: 'admin.user.extra.give',
				entityType: 'adminUserRoleAssignment',
				entityId: null,
				severity: 'warn',
				retentionTier: 'financial_security',
				diffs: [{ field: 'extras', before: [...codes].sort(), after: [...codes, ...added].sort() }],
				metadata: { reason: 'see_comes_with_an_extra', by: 'release', sees: added },
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: now,
			},
		]);
		given.push(`${userId} (${added.join(', ')})`);
	}
	return given.length
		? `${plural(given.length, 'person', 'people')} given the See of a module they held an extra of: ${given.join('; ')}`
		: 'every extra permission already has its module’s See';
}
