import { Observable } from 'rxjs';

import type {
	AdminGivableResponse,
	AdminInviteRequest,
	AdminInviteView,
	AdminUserAuthorityResponse,
	AdminUserListQuery,
	AdminUserListResponse as PeopleListResponse,
	AdminUserLocationsWrite,
	MessageWent,
	Role,
} from '@saha-textile/contracts';

/** One page of the Users list as the server sends it: each person with their role, extras count and locations. */
export type PeoplePage = PeopleListResponse;
export type PersonRow = PeopleListResponse['items'][number];
/** Everything one person holds: role, extras with who gave each, locations, and the resolved permissions. */
export type PersonAuthority = AdminUserAuthorityResponse;
export type PeopleQuery = Partial<AdminUserListQuery>;
/** An invitation to send: names, the one role, and optionally extras and locations. */
export type InviteToSend = Pick<AdminInviteRequest, 'email' | 'firstName' | 'surname' | 'roleId'> & {
	extras?: string[];
	places?: AdminUserLocationsWrite;
};
export type PendingInvite = AdminInviteView;
export interface InviteSent {
	id: string;
	staffId: string | null;
	expiresAt: string;
	emailStatus: MessageWent;
}
export interface InviteSentAgain {
	sent: boolean;
	emailStatus: MessageWent;
}
export type RoleWithPermissions = Role;
/** The roles and extra permissions the signed-in person may give, as the server's own grant rules work them out. */
export type Givable = AdminGivableResponse;

export interface AdminUserListItem {
	id: string;
	email: string;
	emailVerified: boolean;
	username: string | null;
	displayName: string | null;
	role: 'staff' | 'admin';
	status: 'active' | 'disabled' | 'pending' | 'locked' | 'deleted';
	pinConfigured: boolean;
	preferredLoginMethod: string;
	adminProfile?: Record<string, unknown>;
	lastLoginAt: string | null;
	createdAt?: string;
}

export interface AdminUserListResponse {
	items: AdminUserListItem[];
	meta: {
		total: number;
		page: number;
		pageSize: number;
	};
}

export interface AdminUserRoleSummary {
	roleId: string;
	key: string;
	label: string;
	baseRole: 'staff' | 'admin';
	assignedAt: string;
	assignedByUserId: string | null;
}

export interface AdminUserAuthority {
	userId: string;
	role: 'staff' | 'admin';
	status: string;
	roles: AdminUserRoleSummary[];
	effectivePermissions: string[];
	/** @deprecated use effectivePermissions — kept for older call sites */
	permissions?: string[];
}

export interface AdminUserStatusInput {
	status: 'active' | 'disabled' | 'pending';
	reason?: string;
}

export interface RoleListItem {
	id: string;
	key: string;
	label: string;
	description?: string | null;
	baseRole: 'staff' | 'admin';
}

export interface RoleListResponse {
	items: RoleListItem[];
}

/**
 * Admin user management gateway — operator CRUD and invites.
 *
 * Separate from commerce customer management (the future `/admin/customers/**`). This
 * administers back-office operators only: staff and admin roles, invite provisioning,
 * status control, and authority inspection.
 */
export abstract class AdminUsersGateway {
	abstract list(params: { page?: number; pageSize?: number }): Observable<AdminUserListResponse>;

	abstract authority(userId: string): Observable<AdminUserAuthority>;

	abstract setStatus(userId: string, input: AdminUserStatusInput): Observable<void>;

	abstract listRoles(): Observable<RoleListResponse>;

	abstract assignRole(userId: string, roleId: string): Observable<AdminUserAuthority>;

	abstract revokeRole(userId: string, roleId: string): Observable<AdminUserAuthority>;

	// ---- Users and Roles build (23 Dec 2026). Every call below is quiet: the screen words a refusal itself. ----

	/** The Users list, with its role, location and status filters and its search. */
	abstract people(query: PeopleQuery): Observable<PeoplePage>;

	/** One person: role, extras, locations and what it all comes to. */
	abstract person(userId: string): Observable<PersonAuthority>;

	/** Gives a person their one role; the role held ends and the level follows, in one step on the server. */
	abstract setRole(userId: string, roleId: string): Observable<PersonAuthority>;

	abstract giveExtras(userId: string, codes: string[]): Observable<PersonAuthority>;

	abstract takeExtraAway(userId: string, code: string): Observable<PersonAuthority>;

	/** First name and surname; an account without a staff ID gets one from them. */
	abstract setName(userId: string, name: { firstName: string; surname: string }): Observable<PersonAuthority>;

	/** Switches a person on or off. Refused for the last active Administrator and for one's own account. */
	abstract switchPerson(userId: string, status: 'active' | 'disabled'): Observable<PersonAuthority>;

	/** Every role with its permissions (needs "See roles"). */
	abstract roles(): Observable<RoleWithPermissions[]>;

	/**
	 * What the signed-in person may give: the roles and the extra permissions (needs "Give roles and extras", and no
	 * right to see the Roles pages). Add user and Edit user offer exactly these.
	 */
	abstract givable(): Observable<Givable>;

	abstract invites(): Observable<PendingInvite[]>;

	/** Invites somebody. `emailStatus`: what became of the email; the invitation waits either way. */
	abstract invite(body: InviteToSend): Observable<InviteSent>;

	/**
	 * Sends an invitation again: the old link ends and a new one starts. `sent` is false when it no longer waits, and
	 * `emailStatus` says what became of the new one's email.
	 */
	abstract resendInvite(inviteId: string): Observable<InviteSentAgain>;

	abstract withdrawInvite(inviteId: string): Observable<void>;
}
