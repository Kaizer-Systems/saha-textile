import type { AdminUser, PageQuery, Paginated } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/**
 * Public operator persistence (`adminUsers` collection).
 *
 * Credential material and version counters are reachable only through
 * `AdminUserAuthRepository`. This port returns the sanitized `AdminUser` shape
 * (`DEC-ACCOUNT-SEPARATION` D3 — operators only).
 */
/** The Users list's filters (`AdminUserListQuery`), with the role and location boxes already turned into people. */
export interface AdminUserListFilter extends PageQuery {
	/** Words found in the name, the email or the staff ID. */
	search?: string;
	status?: AdminUser['status'];
	/** Only these people (the role box and the location box); an empty list lists nobody. */
	ids?: readonly string[];
}

export interface AdminUserRepository {
	findById(id: string): Promise<AdminUser | null>;
	findByEmail(email: string): Promise<AdminUser | null>;
	findByUsername(username: string): Promise<AdminUser | null>;
	/** Paginated operator directory for `GET /admin/users`. */
	list(query: AdminUserListFilter): Promise<Paginated<AdminUser>>;
	/** Names of these people, for "given by" and audit lines. */
	namesOf(ids: readonly string[], context?: TransactionContext): Promise<Map<string, string>>;
	/**
	 * Writes the whole account from the copy given. Only for making an account that does not exist yet from a script
	 * (the first Administrator, local test accounts): a save of an account read earlier would write back its status and
	 * level as they were, and could switch a person just switched off back on. Changes use the field writes below.
	 */
	save(adminUser: AdminUser): Promise<AdminUser>;
	/**
	 * Makes a new account, inside the caller's transaction when its context is passed. Refused with `AccountAlreadyExistsError` when the email,
	 * username or staff ID is taken, by the database's unique indexes.
	 */
	create(adminUser: AdminUser, context?: TransactionContext): Promise<AdminUser>;
	/** The person's own profile fields, and nothing else of the record. Null when there is no such account. */
	setProfile(
		id: string,
		fields: { displayName: string; phone?: string | null },
		context?: TransactionContext,
	): Promise<AdminUser | null>;
	/** The first name and surname an Administrator or a manager types, and the display name made from them. */
	setName(
		id: string,
		fields: { firstName: string; surname: string; displayName: string },
		context?: TransactionContext,
	): Promise<AdminUser | null>;
	/**
	 * Gives the account its staff ID, only while it has none: an ID is never changed. False when the account already
	 * has one (another request gave it first) or is not there.
	 */
	setStaffId(id: string, staffId: string, context?: TransactionContext): Promise<boolean>;
	/** Accounts with no staff ID yet: the release step and the "waiting for a name" list read them. */
	listWithoutStaffId(): Promise<AdminUser[]>;
}

/** The email, username or staff ID of a new account is already another account's. */
export class AccountAlreadyExistsError extends Error {
	constructor() {
		super('An account with that email, username or staff ID already exists');
		this.name = 'AccountAlreadyExistsError';
	}
}

/**
 * The one place staff IDs are given out (`staffIdReservations`; Users and Roles R2). An ID is made when an
 * invitation is sent and belongs to the account from acceptance on, so two unique indexes (one on invitations, one
 * on accounts) could not keep it unique; one record per ID does. A record is never deleted: an ID is never reused,
 * even when the invitation is withdrawn or the person leaves.
 */
export interface StaffIdReservationRepository {
	/**
	 * Claims an ID with one insert. False when it is already claimed: by another invitation or account, or by the
	 * same request sent twice on another API copy.
	 */
	reserve(input: { staffId: string; reservedFor: 'invite' | 'account'; refId: string; at: string }): Promise<boolean>;
	/**
	 * Whether the text is already somebody's sign-in name in another form: an older username, or the part of an
	 * account's or a waiting invitation's email before the @. A staff ID is never made equal to one.
	 */
	signInNameTaken(candidate: string): Promise<boolean>;
}
