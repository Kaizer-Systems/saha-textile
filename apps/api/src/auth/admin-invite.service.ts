import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ForbiddenException,
	Inject,
	Injectable,
	Logger,
	UnauthorizedException,
} from '@nestjs/common';
import {
	type AccessChangeReason,
	type AdminInvite,
	type AdminInviteAcceptRequest,
	type AdminInviteRequest,
	type AdminInviteView,
	type AdminUser,
	type AuditLog,
	type MessageOutboxStatus,
	type MessageWent,
	PermissionCode,
	PERMISSION_CODES,
	PERMISSIONS_NOT_IN_USE,
	type Role,
} from '@saha-textile/contracts';
import {
	AccountAlreadyExistsError,
	type AdminInviteRepository,
	type AdminUserAuthRepository,
	type AdminUserExtraPermissionRepository,
	type AdminUserRepository,
	type AdminUserRoleAssignmentRepository,
	type AuditLogRepository,
	extrasWithSee,
	homeOf,
	InvitePendingError,
	type LocationRepository,
	mayGivePermissions,
	mayGiveRole,
	type NotificationPort,
	placesRefusal,
	type PlacesWrite,
	type RoleRepository,
	type TransactionContext,
	type TransactionManagerPort,
	type WaitingMessage,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { AccessService, type PersonAccess, refuseGrant } from '../access/access.service';
import { EXTRA_PERMISSION_REPOSITORY } from '../access/access.tokens';
import { StaffIdService } from '../access/staff-id.service';
import {
	ADMIN_INVITE_REPOSITORY,
	ADMIN_USER_AUTH_REPOSITORY,
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	LOCATION_REPOSITORY,
	NOTIFICATION_PORT,
	ROLE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { sendAndTell, WaitingMessages } from '../infra/waiting-messages';
import { AuthService } from './auth.service';
import { domainRefusal } from './domain-refusal';
import { assertPasswordAcceptable } from './password-policy';
import { assertPinAcceptable } from './pin-policy';

/** Invites expire after seven days — long enough to be actioned, short enough to matter. */
const INVITE_TTL_HOURS = 24 * 7;

/** What an invitation that can no longer be used answers. One message for every reason it became void. */
const VOID_INVITATION = 'This invitation can no longer be used. Ask for a new one.';

const ACCOUNT_EXISTS = 'An account already exists for that address';

/** Thrown inside the acceptance transaction so everything it did, the link's use included, is rolled back. */
class InvitationVoid extends Error {
	constructor(readonly invite: AdminInvite) {
		super(VOID_INVITATION);
	}
}

/** The email of an invitation, as it waits to be sent: the id alone. */
const emailOf = ({ id }: AdminInvite): WaitingMessage => ({
	id: `admin_invite:${id}`,
	kind: 'admin_invite',
	recordId: id,
	about: {},
});

/** An invitation just sent, and what became of its email. The invitation waits either way, and can be sent again. */
export type SentInvite = AdminInvite & { emailStatus: MessageWent };

/** The places an invitation carries, in the one shape the grant rule and the save read. */
const placesOf = (write: NonNullable<AdminInviteRequest['places']>): PlacesWrite => ({
	worksAt: write.worksAt,
	looksAt: write.looksAt ?? [],
	homeLocationId: homeOf(write),
	// The older "may see all" spelling reads as "works at every location" when the new choice is not sent.
	everyPlace: write.everyPlace ?? (write.maySeeAll ? 'work' : 'none'),
});

/**
 * Invitations: the ONLY way a staff or admin account comes into existence (owner lock: no admin self-registration),
 * so this is a privilege-granting surface held to the same grant rules as Edit user (Users and Roles, approved 22
 * Dec 2026; the invite gap of 22 Dec is closed here, "with the roles build").
 *
 * An invitation carries the person's names, their role, any extra permissions and their places. All of it is checked
 * against the inviter when it is sent (only what they hold; never a role above their level; places they have
 * themselves) and AGAIN when it is accepted, up to seven days later: the inviter must still be active and still be
 * allowed to give every part, the role must still exist, and each place must still be active. Otherwise the
 * invitation is void. Acceptance is one transaction: the link is used up and the account, its password, role,
 * extras, places, staff ID and audit row are made together, or none of them is.
 */
@Injectable()
export class AdminInviteService {
	private readonly logger = new Logger(AdminInviteService.name);

	constructor(
		private readonly auth: AuthService,
		@Inject(ADMIN_INVITE_REPOSITORY) private readonly invites: AdminInviteRepository,
		@Inject(ADMIN_USER_AUTH_REPOSITORY) private readonly authUsers: AdminUserAuthRepository,
		@Inject(ADMIN_USER_REPOSITORY) private readonly users: AdminUserRepository,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		@Inject(NOTIFICATION_PORT) private readonly notifications: NotificationPort,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(ROLE_REPOSITORY) private readonly roles: RoleRepository,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY) private readonly assignments: AdminUserRoleAssignmentRepository,
		@Inject(EXTRA_PERMISSION_REPOSITORY) private readonly extras: AdminUserExtraPermissionRepository,
		@Inject(LOCATION_REPOSITORY) private readonly locations: LocationRepository,
		private readonly access: AccessService,
		private readonly staffIds: StaffIdService,
		private readonly waiting: WaitingMessages,
	) {
		waiting.onSend('admin_invite', async (message) => ((await this.email(message)) === 'queued' ? 'held' : 'done'));
	}

	/**
	 * Sends an invitation.
	 *
	 * The plaintext token leaves in the invitation email alone; only its HMAC is persisted, so a database read cannot
	 * yield a usable invite. It is made from the invitation's id with a key only the server holds, so the copy that
	 * sends the email for a stopped one makes the same link. The staff ID is claimed first, through the reservation invitations and
	 * accounts share, so the email can show it and the account takes exactly that ID on acceptance.
	 *
	 * One invitation waits per address. A live one is refused in words, so pressing Send twice sends one email (sending
	 * again is `resend`); an expired one is withdrawn, with its audit row, in the transaction that writes this one.
	 */
	async create(input: {
		request: AdminInviteRequest;
		invitedByUserId: string;
		requestId?: string | null;
	}): Promise<SentInvite> {
		const emailNormalized = this.auth.normalizeEmail(input.request.email);

		// An existing operator account is not re-invited: changing an established user's role
		// is a different, separately audited operation.
		const existing = await this.authUsers.findAuthStateByIdentifier(emailNormalized);
		if (existing) throw new BadRequestException(codedRefusal('account_exists', ACCOUNT_EXISTS, 'email'));

		// Checked before the ID is claimed, so a refused invitation does not use a number up; checked again inside
		// the transaction, on what is true at that moment.
		await this.checkGrant(input.invitedByUserId, input.request);

		const inviteId = `inv_${randomUUID()}`;
		const staffId = await this.staffIds.reserve({
			firstName: input.request.firstName,
			surname: input.request.surname,
			reservedFor: 'invite',
			refId: inviteId,
		});
		const nowMs = Date.now();
		const at = new Date(nowMs).toISOString();

		const invite = await this.write(emailNormalized, async (context) => {
			const granted = await this.checkGrant(input.invitedByUserId, input.request, context);
			const invite: AdminInvite = {
				id: inviteId,
				emailNormalized,
				// The level as the role has it today; acceptance reads it from the role again.
				role: granted.role.baseRole,
				permissions: [],
				roleId: granted.role.id,
				// Each extra with its module's See, as checked against the inviter (core `extrasWithSee`).
				extras: granted.extras,
				places: granted.places,
				firstName: input.request.firstName,
				surname: input.request.surname,
				staffId,
				invitedByUserId: input.invitedByUserId,
				tokenHash: this.tokenHash(inviteId),
				createdAt: at,
				expiresAt: new Date(nowMs + INVITE_TTL_HOURS * 3600_000).toISOString(),
				acceptedAt: null,
				revokedAt: null,
			};
			// One outstanding invitation per address (a partial unique index). A live one is refused in words: pressing Send
			// twice sends one email, and sending again is its own step (`resend`). An expired one is withdrawn here, audited
			// like any withdrawal, so the address can be invited again.
			for (const waiting of await this.invites.listPending(context)) {
				if (waiting.emailNormalized !== emailNormalized) continue;
				if (Date.parse(waiting.expiresAt) > nowMs) throw new InvitePendingError(emailNormalized);
				if (await this.invites.revoke(waiting.id, at, context))
					await this.audit.append(
						this.auditEntry(input.invitedByUserId, 'admin.invite.revoke', waiting, input.requestId, {
							reason: 'expired' satisfies AccessChangeReason,
						}),
						context,
					);
			}
			await this.invites.create(invite, context);
			// The invite and its audit record commit together: a granted privilege must never
			// exist without the evidence of who granted it.
			await this.audit.append(
				this.auditEntry(input.invitedByUserId, 'admin.invite.create', invite, input.requestId, {
					roleKey: granted.role.key,
				}),
				context,
			);
			await this.waiting.keep(emailOf(invite), context);
			return invite;
		});

		return { ...invite, emailStatus: await this.sendNow(invite) };
	}

	/**
	 * Sends an invitation again (the Users list's envelope on an "Invited" row): the old link ends and a new one
	 * starts in ONE transaction, with the same names, role, extras, places and staff ID, checked against the person
	 * pressing the button, who becomes its inviter. Pressing twice sends one email: the second press finds the old
	 * invitation already withdrawn and does nothing.
	 */
	async resend(inviteId: string, actorUserId: string, requestId?: string | null): Promise<SentInvite | null> {
		const sent = await this.transactions.withTransaction(async (context) => {
			const old = await this.invites.findById(inviteId, context);
			if (!old || !old.roleId) return null;
			const nowMs = Date.now();
			const at = new Date(nowMs).toISOString();
			const granted = await this.checkGrant(
				actorUserId,
				{
					roleId: old.roleId,
					extras: old.extras as AdminInviteRequest['extras'],
					places: old.places ?? undefined,
				},
				context,
			);
			// The claim: only the press that withdraws the old invitation goes on to send.
			if (!(await this.invites.revoke(old.id, at, context))) return null;
			await this.audit.append(
				this.auditEntry(actorUserId, 'admin.invite.revoke', old, requestId, {
					reason: 'sent_again' satisfies AccessChangeReason,
				}),
				context,
			);
			const newId = `inv_${randomUUID()}`;
			const invite: AdminInvite = {
				...old,
				id: newId,
				role: granted.role.baseRole,
				extras: granted.extras,
				places: granted.places,
				invitedByUserId: actorUserId,
				tokenHash: this.tokenHash(newId),
				createdAt: at,
				expiresAt: new Date(nowMs + INVITE_TTL_HOURS * 3600_000).toISOString(),
				acceptedAt: null,
				revokedAt: null,
			};
			await this.invites.create(invite, context);
			await this.audit.append(
				this.auditEntry(actorUserId, 'admin.invite.create', invite, requestId, {
					roleKey: granted.role.key,
					resendOf: old.id,
				}),
				context,
			);
			await this.waiting.keep(emailOf(invite), context);
			return invite;
		});
		return sent && { ...sent, emailStatus: await this.sendNow(sent) };
	}

	private sendNow(invite: AdminInvite): Promise<MessageWent> {
		const message = emailOf(invite);
		return sendAndTell(this.waiting, message, () => this.email(message));
	}

	/** The invitation's transaction, with "an invitation already waits for that address" answered in words. */
	private async write<T>(emailNormalized: string, work: (context: TransactionContext) => Promise<T>): Promise<T> {
		try {
			return await this.transactions.withTransaction(work);
		} catch (error) {
			if (error instanceof InvitePendingError && error.emailNormalized === emailNormalized)
				throw new BadRequestException(
					codedRefusal('invite_pending', 'An invitation is already pending for that address', 'email'),
				);
			throw error;
		}
	}

	private tokenHash(inviteId: string): string {
		return this.auth.hash(this.auth.messageSecrets(inviteId)[0]);
	}

	/**
	 * The invitation's email, right after its step or by the round of another copy. Nothing goes once the invitation was
	 * accepted, withdrawn or ran out, or its role is gone: its link would open nothing. Answers what the sender made of
	 * it, or null when none was to go.
	 */
	private async email({ id, recordId }: WaitingMessage): Promise<MessageOutboxStatus | null> {
		const invite = await this.invites.findById(recordId);
		if (!invite || invite.acceptedAt || invite.revokedAt || Date.parse(invite.expiresAt) <= Date.now()) return null;
		const role = await this.roles.findById(invite.roleId as string);
		// Made again as it was made then: with the key before today's when the key was changed in between.
		const token = this.auth
			.messageSecrets(invite.id)
			.find((secret) => this.auth.hashMatches(secret, invite.tokenHash));
		if (!role || !token) {
			this.logger.warn(`Invitation ${invite.id} was not sent: its ${role ? 'link' : 'role'} is gone`);
			return null;
		}
		const { status } = await this.notifications.send({
			channel: 'email',
			category: 'transactional',
			templateKey: 'admin_invite',
			destination: invite.emailNormalized,
			// `token` alone is for the MSG91 version that built the link itself, until the one with `invite_url` is approved.
			// `role` is the role's name as the admin shows it, in English like the email (templates brief question i, 23 Dec
			// 2026: "as Store manager"). `staff_id` is sent for the template version that prints it, once that version is
			// registered at MSG91; until then the acceptance page shows the ID.
			variables: {
				invite_url: this.auth.accountLink('admin', '/auth/accept-invite', token),
				token,
				role: role.label,
				...(invite.staffId ? { staff_id: invite.staffId } : {}),
			},
			idempotencyKey: id,
		});
		return status;
	}

	/**
	 * Accepts an invitation and makes the account, in one transaction.
	 *
	 * BOTH credentials are judged for strength FIRST, and the password is hashed, before the transaction opens: a
	 * refusal must not spend the invitation, and nothing slow runs while the transaction is open.
	 *
	 * Inside it: the link is used up by one conditional write (two people racing the same link cannot both pass),
	 * the grant is checked again against the inviter as they are NOW, and the account, password, PIN, role, extras,
	 * places and audit row are written. An invitation that fails the second check is withdrawn, with its audit row,
	 * and answers that it can no longer be used.
	 */
	async accept(request: AdminInviteAcceptRequest): Promise<AdminUser> {
		assertPasswordAcceptable(request.password);
		if (request.pin) assertPinAcceptable(request.pin);
		// A link the server never issued is turned away before any password is hashed: the route is public, and hashing
		// is the slow part. The link is still used up only inside the transaction below.
		const known = await this.auth.findByHash(request.token, (hash) => this.invites.findByTokenHash(hash));
		if (!known) throw new UnauthorizedException('Invalid or expired invitation');
		const passwordHash = await this.auth.hashPassword(request.password);
		const pinHash = request.pin ? await this.auth.hashPassword(request.pin) : null;

		let user: AdminUser;
		try {
			user = await this.transactions.withTransaction((context) =>
				this.acceptWithin(request, { passwordHash, pinHash }, context),
			);
		} catch (error) {
			// The address got an account since the invitation was sent. Said in words: only somebody holding the link sent
			// to that mailbox reads this. The invitation is not used up; whoever sent it can withdraw it.
			if (error instanceof AccountAlreadyExistsError) throw domainRefusal('account_exists', ACCOUNT_EXISTS);
			if (!(error instanceof InvitationVoid)) throw error;
			// Everything the transaction did was rolled back, the link's use included. The invitation is withdrawn here so
			// it stops waiting: one conditional write, and its audit row only when that write withdrew it.
			await this.transactions.withTransaction(async (context) => {
				if (await this.invites.revoke(error.invite.id, new Date().toISOString(), context))
					await this.audit.append(
						this.auditEntry(error.invite.invitedByUserId, 'admin.invite.revoke', error.invite, null, {
							reason: 'grant_no_longer_stands' satisfies AccessChangeReason,
						}),
						context,
					);
			});
			throw domainRefusal('invitation_void', VOID_INVITATION);
		}
		this.logger.log(`Admin invite accepted for account ${user.id}`);
		return user;
	}

	private async acceptWithin(
		request: AdminInviteAcceptRequest,
		hashes: { passwordHash: string; pinHash: string | null },
		context: TransactionContext,
	): Promise<AdminUser> {
		const { passwordHash, pinHash } = hashes;
		const at = new Date().toISOString();
		const invite = await this.auth.findByHash(request.token, (hash) => this.invites.consume(hash, at, context));
		// One message for expired, revoked, already-accepted and unknown alike.
		if (!invite) throw new UnauthorizedException('Invalid or expired invitation');

		const granted = await this.grantStillStands(invite, context);
		if (!granted) throw new InvitationVoid(invite);

		const userId = `adm_${randomUUID()}`;
		const firstName = invite.firstName as string;
		const surname = invite.surname as string;
		const user = await this.users.create(
			{
				id: userId,
				email: invite.emailNormalized,
				// Accepting the invite proves control of the mailbox it was sent to.
				emailVerified: true,
				username: null,
				// Kept as reserved when the invitation was sent: the ID in the email is the ID of the account.
				staffId: invite.staffId,
				firstName,
				surname,
				// A person with a one-word name has no surname: no trailing space.
				displayName: `${firstName} ${surname}`.trim(),
				// The level comes from the role (Users and Roles Q4), as the role has it now.
				role: granted.role.baseRole,
				status: 'active',
				pinConfigured: false,
				preferredLoginMethod: 'password',
				lastLoginAt: null,
				adminProfile: {
					employeeCode: null,
					department: null,
					invitedByUserId: invite.invitedByUserId,
					acceptedInviteAt: at,
				},
			},
			context,
		);
		await this.authUsers.setPasswordHash(userId, passwordHash, context);
		if (pinHash) await this.authUsers.setPinHash(userId, pinHash, context);
		if (request.preferredLoginMethod && pinHash)
			await this.authUsers.setPreferredLoginMethod(userId, request.preferredLoginMethod, context);

		// The role's own record is written first, as every change of who holds a role does.
		await this.roles.markHoldersChanging(granted.role.id, context);
		await this.assignments.assign(
			{
				id: `ura_${randomUUID()}`,
				userId,
				roleId: granted.role.id,
				assignedByUserId: invite.invitedByUserId,
				assignedAt: at,
				revokedAt: null,
				revokedByUserId: null,
				revokeReason: null,
			},
			context,
		);
		// Each extra comes with its module's See where the role does not give it (`grantStillStands` adds and checks it).
		for (const code of granted.extras) {
			await this.extras.give(
				{
					id: `xp_${randomUUID()}`,
					userId,
					code,
					givenByUserId: invite.invitedByUserId,
					givenAt: at,
					takenAwayAt: null,
					takenAwayByUserId: null,
				},
				context,
			);
		}
		if (invite.places) {
			await this.locations.saveAdminUserPlaces(
				userId,
				{
					worksAt: invite.places.worksAt,
					looksAt: invite.places.looksAt,
					homeLocationId: invite.places.homeLocationId,
					everyPlace: invite.places.everyPlace,
					maySeeAll: invite.places.everyPlace === 'work',
					// Kept for older readers of the record; the pill shows for anyone with two or more locations.
					maySwitch: invite.places.worksAt.length + invite.places.looksAt.length > 1,
					updatedAt: at,
				},
				{ resetChip: true },
				context,
			);
		}
		await this.audit.append(
			{
				...this.auditEntry(userId, 'admin.invite.accept', invite, null, { roleKey: granted.role.key }),
				targetUserId: userId,
			},
			context,
		);
		return user;
	}

	/** The invitations still waiting, as the Users list shows them. `tokenHash` never reaches a response. */
	async listPending(): Promise<AdminInviteView[]> {
		const invites = await this.invites.listPending();
		const roles = new Map((invites.length ? await this.roles.listAll() : []).map((role) => [role.id, role]));
		return invites.map((invite) => ({
			id: invite.id,
			emailNormalized: invite.emailNormalized,
			firstName: invite.firstName,
			surname: invite.surname,
			staffId: invite.staffId,
			role: invite.role,
			roleId: invite.roleId,
			roleLabel: invite.roleId ? (roles.get(invite.roleId)?.label ?? null) : null,
			extras: invite.extras,
			places: invite.places,
			invitedByUserId: invite.invitedByUserId,
			createdAt: invite.createdAt,
			expiresAt: invite.expiresAt,
		}));
	}

	/** Withdraws an invitation still waiting. A second press finds nothing to withdraw and writes no second row. */
	async revoke(inviteId: string, actorUserId: string, requestId?: string | null): Promise<void> {
		await this.transactions.withTransaction(async (context) => {
			const invite = await this.invites.findById(inviteId, context);
			if (!invite) return;
			if (!(await this.invites.revoke(inviteId, new Date().toISOString(), context))) return;
			await this.audit.append(this.auditEntry(actorUserId, 'admin.invite.revoke', invite, requestId), context);
		});
	}

	/**
	 * The grant rules for what an invitation carries, against the inviter as they are when this is read: the role,
	 * each extra, and the places. Refuses in words; returns the role and the places as they will be saved.
	 */
	private async checkGrant(
		inviterUserId: string,
		request: Pick<AdminInviteRequest, 'roleId' | 'extras' | 'places'>,
		context?: TransactionContext,
	): Promise<{ role: Role; places: AdminInvite['places']; extras: PermissionCode[] }> {
		const inviter = await this.access.of(inviterUserId, context);
		if (!inviter || inviter.status !== 'active') throw new ForbiddenException('Your account is not active');
		const role = await this.roles.findById(request.roleId, context);
		if (!role) throw domainRefusal('role_not_found', 'That role does not exist any more.');
		// An extra comes with its module's See where the role does not give it, checked against the inviter with the rest.
		const extras = extrasWithSee(request.extras ?? [], role.permissions, PERMISSION_CODES, PERMISSIONS_NOT_IN_USE);
		const refusal =
			mayGiveRole(this.access.giver(inviter), role) ??
			mayGivePermissions(this.access.giver(inviter), extras, PERMISSIONS_NOT_IN_USE);
		if (refusal) refuseGrant(refusal);
		const asked = request.places ? placesOf(request.places) : null;
		const places: AdminInvite['places'] = asked
			? { ...asked, worksAt: [...asked.worksAt], looksAt: [...asked.looksAt] }
			: null;
		if (places) {
			// Setting where a person works needs its own permission, as on Edit user.
			if (!inviter.permissions.includes('location.edit'))
				throw new ForbiddenException(
					codedRefusal('places_not_yours', 'You may not set where people work', 'places'),
				);
			const refused = await this.placesRefused(inviter, places, context);
			if (refused) refuseGrant(refused);
		}
		return { role, places, extras };
	}

	private async placesRefused(inviter: PersonAccess, places: PlacesWrite, context?: TransactionContext) {
		const { reach, activeIds } = await this.access.reach(inviter, context);
		return placesRefusal({ administrator: inviter.administrator, reach }, null, places, activeIds);
	}

	/**
	 * The second check, at acceptance: is every part of this invitation still the inviter's to give? Null when it is
	 * not (the inviter was switched off or lost a permission, the role was deleted, a place was switched off), or
	 * when the invitation is from before the build and carries no role.
	 */
	private async grantStillStands(
		invite: AdminInvite,
		context: TransactionContext,
	): Promise<{ role: Role; extras: PermissionCode[] } | null> {
		// An empty surname is a person with a one-word name; a missing one is an invitation from before the build.
		if (!invite.roleId || !invite.firstName || invite.surname == null || !invite.staffId) return null;
		const inviter = await this.access.of(invite.invitedByUserId, context);
		if (!inviter || inviter.status !== 'active') return null;
		const role = await this.roles.findById(invite.roleId, context);
		if (!role) return null;
		// A code that has left the registry since the invitation was sent gives nothing and is left out. Each extra
		// comes with its module's See where the role as it is now does not give it (an invitation sent before that
		// rule carries none), and the inviter must still hold every code given.
		const extras = extrasWithSee(
			invite.extras.filter((code): code is PermissionCode => PermissionCode.safeParse(code).success),
			role.permissions,
			PERMISSION_CODES,
			PERMISSIONS_NOT_IN_USE,
		);
		const giver = this.access.giver(inviter);
		if (
			mayGiveRole(giver, role) ??
			mayGivePermissions(giver, [...invite.extras, ...extras], PERMISSIONS_NOT_IN_USE)
		)
			return null;
		if (invite.places) {
			if (!inviter.permissions.includes('location.edit')) return null;
			if (await this.placesRefused(inviter, invite.places, context)) return null;
		}
		return { role, extras };
	}

	/**
	 * Audit rows for privilege changes use the SEVEN-year tier: who was granted admin
	 * access, by whom, and when is security evidence, not routine catalog churn. The email
	 * is recorded because the invite itself is the grant; no token material is ever logged.
	 */
	private auditEntry(
		actorUserId: string,
		action: string,
		invite: AdminInvite,
		requestId?: string | null,
		metadata: Record<string, unknown> = {},
	): AuditLog {
		return {
			id: `audit_${randomUUID()}`,
			actorUserId,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'adminInvite',
			entityId: invite.id,
			severity: 'warn',
			retentionTier: 'financial_security',
			diffs: [
				{ field: 'role', after: invite.role },
				{ field: 'roleId', after: invite.roleId },
				{ field: 'extras', after: invite.extras },
				{ field: 'places', after: invite.places },
				{ field: 'staffId', after: invite.staffId },
				{ field: 'emailNormalized', after: invite.emailNormalized },
			],
			metadata,
			requestId: requestId ?? null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
	}
}
