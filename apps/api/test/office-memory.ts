import {
	AdminUserLocations,
	PERMISSION_CODES,
	type AdminInvite,
	type AuditLog,
	type Role,
} from '@saha-textile/contracts';
import { ExtraAlreadyGivenError, InvitePendingError } from '@saha-textile/core-domain';
import { vi } from 'vitest';

import { AccessService } from '../src/access/access.service';
import { PeoplePlacesService } from '../src/access/people-places.service';
import { StaffIdService } from '../src/access/staff-id.service';
import { AdminUsersService } from '../src/admin/admin-users.service';
import { RolesService } from '../src/admin/roles.service';
import { AdminInviteService } from '../src/auth/admin-invite.service';
import type { AuthService } from '../src/auth/auth.service';
import { waitingMessagesInMemory } from './waiting-messages-copy';

/**
 * An office kept in memory: its people, roles, extra permissions, places, invitations and audit rows, behind the same
 * ports the database serves, with the real access, users, roles, places and staff ID services on top. One person in
 * each: `boss` (the Administrator), `keeper` (runs the store: products, orders and people), `packer` (orders only).
 */
/** When every role and every account of the office was last saved: the copy a form was filled from. */
export const AT = '2026-01-01T00:00:00.000Z';

export interface Person {
	id: string;
	role: 'admin' | 'staff';
	status: 'active' | 'disabled';
	email: string;
	displayName: string | null;
	firstName?: string | null;
	surname?: string | null;
	staffId?: string | null;
	permissionsVersion: number;
	tokenVersion: number;
	/** The account's last change; every write to it moves it on. */
	updatedAt: string;
}

interface Held {
	id: string;
	userId: string;
	roleId: string;
	assignedAt: string;
	assignedByUserId: string | null;
	revokedAt: string | null;
	revokeReason?: string | null;
}

interface Extra {
	id: string;
	userId: string;
	code: string;
	givenByUserId: string | null;
	givenAt: string;
	takenAwayAt: string | null;
}

export const roleOf = (over: Partial<Role> & Pick<Role, 'id'>): Role => ({
	key: over.id,
	label: over.id,
	description: null,
	baseRole: 'staff',
	permissions: [],
	isSystem: false,
	createdAt: AT,
	updatedAt: AT,
	...over,
});

export function office() {
	const people = new Map<string, Person>();
	const roles = new Map<string, Role>();
	const held: Held[] = [];
	const extras: Extra[] = [];
	const places = new Map<string, AdminUserLocations>();
	const invites: AdminInvite[] = [];
	const rows: AuditLog[] = [];
	const locations = [
		{ id: 'loc_a', active: true },
		{ id: 'loc_b', active: true },
		{ id: 'loc_off', active: false },
	];
	let next = 0;

	const hire = (id: string, roleId: string | null, over: Partial<Person> = {}) => {
		people.set(id, {
			id,
			role: roleId ? (roles.get(roleId)?.baseRole ?? 'staff') : 'staff',
			status: 'active',
			email: `${id}@example.test`,
			displayName: id,
			permissionsVersion: 1,
			tokenVersion: 1,
			updatedAt: AT,
			...over,
		});
		if (roleId) give(id, roleId);
	};
	const give = (userId: string, roleId: string, at = AT) =>
		held.push({ id: `h${(next += 1)}`, userId, roleId, assignedAt: at, assignedByUserId: null, revokedAt: null });
	const extra = (userId: string, code: string, givenByUserId: string | null = null) =>
		extras.push({ id: `x${(next += 1)}`, userId, code, givenByUserId, givenAt: AT, takenAwayAt: null });
	const live = () => held.filter((row) => !row.revokedAt);
	const liveExtras = () => extras.filter((row) => !row.takenAwayAt);

	const rolesRepo = {
		findById: vi.fn(async (id: string) => roles.get(id) ?? null),
		findByKey: vi.fn(async (key: string) => [...roles.values()].find((role) => role.key === key) ?? null),
		listAll: vi.fn(async () => [...roles.values()]),
		create: vi.fn(async (role: Role) => {
			roles.set(role.id, role);
			return role;
		}),
		update: vi.fn(async (id: string, change: Partial<Role>): Promise<Role | null> => {
			const role = roles.get(id);
			if (!role) return null;
			roles.set(id, { ...role, ...change });
			return roles.get(id) as Role;
		}),
		deleteById: vi.fn(async (id: string) => roles.delete(id)),
		markHoldersChanging: vi.fn(async (id: string) => roles.has(id)),
	};
	const assignmentsRepo = {
		listActiveForUser: vi.fn(async (userId: string) => live().filter((row) => row.userId === userId)),
		listActiveForUsers: vi.fn(async (ids: string[]) => live().filter((row) => ids.includes(row.userId))),
		listActiveForRole: vi.fn(async (roleId: string) => live().filter((row) => row.roleId === roleId)),
		pageActiveForRole: vi.fn(async (roleId: string, page: { afterId: string | null }) => {
			const all = live().filter((row) => row.roleId === roleId);
			// Two a page, so a role with three holders is read in more than one.
			const from = page.afterId ? all.findIndex((row) => row.id === page.afterId) + 1 : 0;
			return all.slice(from, from + 2);
		}),
		assign: vi.fn(async (row: Held) => {
			held.push(row);
			return row;
		}),
		revoke: vi.fn(async (ask: { userId: string; roleId: string; reason: string; revokedAt: string }) => {
			const row = live().find((one) => one.userId === ask.userId && one.roleId === ask.roleId);
			if (row) Object.assign(row, { revokedAt: ask.revokedAt, revokeReason: ask.reason });
			return row ?? null;
		}),
		revokeAllForUser: vi.fn(async (ask: { userId: string; reason: string; revokedAt: string }) => {
			const mine = live().filter((one) => one.userId === ask.userId);
			for (const row of mine) Object.assign(row, { revokedAt: ask.revokedAt, revokeReason: ask.reason });
			return mine;
		}),
	};
	/** A person about to be written to: every write is a later copy of the account. */
	let writes = 0;
	const written = (id: string) => {
		const person = people.get(id) as Person;
		person.updatedAt = new Date(Date.parse(AT) + (writes += 1)).toISOString();
		return person;
	};
	const bump = (id: string, field: 'permissionsVersion' | 'tokenVersion') => (written(id)[field] += 1);
	const usersRepo = {
		// A copy, as a database gives: a later write doesn't change what was read.
		findStanding: vi.fn(async (id: string) => {
			const person = people.get(id);
			return person ? { firstName: null, surname: null, staffId: null, ...person } : null;
		}),
		findAuthStateById: vi.fn(async (id: string) => people.get(id) ?? null),
		findAuthStateByIdentifier: vi.fn(
			async (email: string) => [...people.values()].find((one) => one.email === email) ?? null,
		),
		activeAmong: vi.fn(async (ids: string[]) => ids.filter((id) => people.get(id)?.status === 'active')),
		setLevel: vi.fn(async (id: string, level: Person['role']) => {
			(people.get(id) as Person).role = level;
			bump(id, 'permissionsVersion');
		}),
		changeStatus: vi.fn(async (id: string, from: string, to: Person['status']) => {
			if (people.get(id)?.status !== from) return false;
			written(id).status = to;
			return true;
		}),
		bumpPermissionsVersion: vi.fn(async (id: string) => bump(id, 'permissionsVersion')),
		bumpPermissionsVersions: vi.fn(async (ids: string[]) => {
			for (const id of ids) bump(id, 'permissionsVersion');
			return ids.length;
		}),
		bumpTokenVersion: vi.fn(async (id: string) => bump(id, 'tokenVersion')),
		setPasswordHash: vi.fn(async (_id: string, _hash: string) => undefined),
		setPinHash: vi.fn(async (_id: string, _hash: string) => undefined),
		setPreferredLoginMethod: vi.fn(async (_id: string, _method: string) => undefined),
	};
	const adminUsersRepo = {
		list: vi.fn(async (query: { page: number; pageSize: number; ids?: string[] }) => {
			const items = [...people.values()].filter((one) => !query.ids || query.ids.includes(one.id));
			return { items, meta: { page: query.page, pageSize: query.pageSize, total: items.length } };
		}),
		findById: vi.fn(async (id: string) => people.get(id) ?? null),
		listWithoutStaffId: vi.fn(async () => [...people.values()].filter((one) => !one.staffId)),
		namesOf: vi.fn(async (ids: string[]) => {
			const known = ids.filter((id) => people.has(id));
			return new Map(known.map((id) => [id, (people.get(id) as Person).displayName]));
		}),
		setName: vi.fn(async (id: string, name: { firstName: string; surname: string; displayName: string }) => {
			const person = people.get(id);
			if (!person) return false;
			// A new record, so what was read before keeps the old name.
			people.set(id, { ...person, ...name });
			written(id);
			return true;
		}),
		setStaffId: vi.fn(async (id: string, staffId: string) => {
			if (people.get(id)?.staffId) return false;
			written(id).staffId = staffId;
			return true;
		}),
		create: vi.fn(async (person: Person) => {
			people.set(person.id, { ...person, permissionsVersion: 1, tokenVersion: 1, updatedAt: AT });
			return person;
		}),
	};
	const extrasRepo = {
		listLiveForUser: vi.fn(async (userId: string) => liveExtras().filter((row) => row.userId === userId)),
		listLiveForUsers: vi.fn(async (ids: string[]) => liveExtras().filter((row) => ids.includes(row.userId))),
		listLiveForCode: vi.fn(async (code: string) => liveExtras().filter((row) => row.code === code)),
		give: vi.fn(async (row: Extra) => {
			if (liveExtras().some((one) => one.userId === row.userId && one.code === row.code))
				throw new ExtraAlreadyGivenError(row.userId, row.code);
			extras.push(row);
		}),
		takeAway: vi.fn(async (ask: { userId: string; code: string; takenAwayAt: string }) => {
			const row = liveExtras().find((one) => one.userId === ask.userId && one.code === ask.code);
			if (row) row.takenAwayAt = ask.takenAwayAt;
			return row ?? null;
		}),
	};
	const waiting = () => invites.filter((one) => !one.acceptedAt && !one.revokedAt);
	const invitesRepo = {
		findById: vi.fn(async (id: string) => invites.find((one) => one.id === id) ?? null),
		findByTokenHash: vi.fn(async (hash: string) => waiting().find((one) => one.tokenHash === hash) ?? null),
		listPending: vi.fn(async () => waiting()),
		create: vi.fn(async (invite: AdminInvite) => {
			if (waiting().some((one) => one.emailNormalized === invite.emailNormalized))
				throw new InvitePendingError(invite.emailNormalized);
			invites.push(invite);
		}),
		revoke: vi.fn(async (id: string, at: string) => {
			const invite = waiting().find((one) => one.id === id);
			if (invite) invite.revokedAt = at;
			return !!invite;
		}),
		consume: vi.fn(async (hash: string, at: string) => {
			const invite = waiting().find((one) => one.tokenHash === hash && one.expiresAt > at);
			if (invite) invite.acceptedAt = at;
			return invite ?? null;
		}),
	};
	const locationsRepo = {
		list: vi.fn(async () => locations),
		allAdminUserLocations: vi.fn(async () => [...places.values()]),
		adminUserLocations: vi.fn(async (userId: string) => places.get(userId) ?? null),
		saveAdminUserPlaces: vi.fn(async (userId: string, write: object, options: { resetChip: boolean }) => {
			const before = places.get(userId) ?? AdminUserLocations.parse({ userId });
			places.set(userId, {
				...before,
				...write,
				...(options.resetChip ? { currentLocationId: null } : {}),
			} as AdminUserLocations);
		}),
	};
	const audit = {
		append: vi.fn(async (row: AuditLog) => {
			rows.push(row);
			return row;
		}),
	};
	const taken = new Set<string>();
	const reservations = {
		signInNameTaken: vi.fn(async (_name: string) => false),
		reserve: vi.fn(async (ask: { staffId: string }) => {
			if (taken.has(ask.staffId)) return false;
			taken.add(ask.staffId);
			return true;
		}),
	};
	const sessions = { revokeAllForUser: vi.fn(async (_id: string, _reason: string, _at: string) => 3) };
	const signals = { bump: vi.fn(async (_topic: string) => undefined) };
	const transactions = { withTransaction: async <T>(work: (context: never) => Promise<T>) => work({} as never) };

	const access = new AccessService(
		rolesRepo as never,
		assignmentsRepo as never,
		extrasRepo as never,
		usersRepo as never,
		locationsRepo as never,
	);
	const staffIds = new StaffIdService(reservations as never);
	const peoplePlaces = new PeoplePlacesService(locationsRepo as never, audit as never, transactions as never, access);
	const users = new AdminUsersService(
		rolesRepo as never,
		assignmentsRepo as never,
		usersRepo as never,
		adminUsersRepo as never,
		sessions as never,
		audit as never,
		extrasRepo as never,
		invitesRepo as never,
		locationsRepo as never,
		transactions as never,
		access,
		staffIds,
		peoplePlaces,
		signals as never,
	);
	const rolesService = new RolesService(
		rolesRepo as never,
		assignmentsRepo as never,
		usersRepo as never,
		audit as never,
		transactions as never,
		access,
	);

	for (const role of [
		roleOf({
			id: 'r_admin',
			key: 'administrator',
			label: 'Administrator',
			baseRole: 'admin',
			isSystem: true,
			// As the first release seeds it: everything there is.
			permissions: [...PERMISSION_CODES],
		}),
		roleOf({
			id: 'r_store',
			key: 'store-manager',
			label: 'Store manager',
			permissions: [
				'admin_user.index',
				'admin_user.update',
				'order.index',
				'product.index',
				'product.edit',
				'location.edit',
			],
		}),
		roleOf({ id: 'r_packer', key: 'packer', label: 'Packer', permissions: ['order.index'] }),
	])
		roles.set(role.id, role);
	hire('boss', 'r_admin');
	hire('keeper', 'r_store');
	hire('packer', 'r_packer');

	/** Everyone's permissions in effect, and the audit actions so far. */
	const holds = async (id: string) => (await access.of(id))?.permissions ?? [];
	const actions = () => rows.map((row) => row.action);
	/** A refusal's code, as the screens read it. */
	const refused = async (work: Promise<unknown>): Promise<string> => {
		const error = await work.then(
			() => null,
			(reason: unknown) => reason,
		);
		if (!error) return 'not refused';
		const body = (
			error as { getResponse?: () => { issues?: { code: string }[]; message?: string } }
		).getResponse?.();
		return body?.issues?.[0]?.code ?? body?.message ?? (error as Error).message;
	};

	return {
		people,
		roles,
		held,
		extras,
		places,
		invites,
		rows,
		hire,
		give,
		extra,
		holds,
		actions,
		refused,
		rolesRepo,
		assignmentsRepo,
		usersRepo,
		adminUsersRepo,
		extrasRepo,
		invitesRepo,
		locationsRepo,
		audit,
		reservations,
		sessions,
		signals,
		transactions,
		access,
		staffIds,
		users,
		rolesService,
		peoplePlaces,
	};
}

interface Sent {
	templateKey: string;
	destination: string;
	variables: Record<string, string>;
}

/** A password the policy allows, as the acceptance page sends it. */
export const INVITED_PASSWORD = 'CorrectHorse12';

/** The invitation service on an office of its own, with every email it sent. */
export function invitations() {
	const o = office();
	const sent: Sent[] = [];
	const auth = {
		normalizeEmail: (email: string) => email.trim().toLowerCase(),
		hash: (value: string) => `hash(${value})`,
		hashMatches: (value: string, stored: string) => stored === `hash(${value})`,
		messageSecrets: vi.fn((id: string) => [`secret-of-${id}`]),
		findByHash: (value: string, lookup: (hash: string) => unknown) => lookup(`hash(${value})`),
		hashPassword: vi.fn(async (value: string) => `argon2(${value})`),
		accountLink: (audience: string, page: string, token: string) =>
			`https://${audience}.example${page}?token=${token}`,
	};
	const notifications = {
		send: vi.fn(async (message: Sent) => {
			sent.push(message);
			return { status: 'sent' as const, providerMessageId: 'p', outboxEntryId: 'o' };
		}),
	};
	const waiting = waitingMessagesInMemory();
	const service = new AdminInviteService(
		auth as unknown as AuthService,
		o.invitesRepo as never,
		o.usersRepo as never,
		o.adminUsersRepo as never,
		o.audit as never,
		notifications as never,
		o.transactions as never,
		o.rolesRepo as never,
		o.assignmentsRepo as never,
		o.extrasRepo as never,
		o.locationsRepo as never,
		o.access,
		o.staffIds,
		waiting.service,
	);
	const ask = (over: object = {}) =>
		({
			email: 'new.person@example.test',
			firstName: 'Test',
			surname: 'Person',
			roleId: 'r_packer',
			...over,
		}) as never;
	/** The service's own answer, with what became of the email. */
	const invite = (over: object = {}, invitedByUserId = 'boss', requestId?: string) =>
		service.create({ request: ask(over), invitedByUserId, requestId });
	/** The invitation as it is stored, which a test may change. */
	const create = async (...asked: Parameters<typeof invite>) => {
		const { id } = await invite(...asked);
		return o.invites.find((row) => row.id === id) as AdminInvite;
	};
	const accept = (over: object = {}) =>
		service.accept({ token: sent.at(-1)?.variables.token, password: INVITED_PASSWORD, ...over } as never);
	return { ...o, service, auth, sent, invite, create, accept, waiting, notifications };
}
