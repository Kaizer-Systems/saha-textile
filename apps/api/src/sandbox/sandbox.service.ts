import { randomBytes, randomUUID } from 'node:crypto';

import {
	ForbiddenException,
	Inject,
	Injectable,
	Logger,
	type OnApplicationBootstrap,
	type OnApplicationShutdown,
	ServiceUnavailableException,
} from '@nestjs/common';
import type {
	SandboxOutboxResponse,
	SandboxResetResponse,
	SandboxRole,
	SandboxSignInResponse,
	SandboxSnapshotFile,
	SandboxStatusResponse,
} from '@saha-textile/contracts';
import type {
	AdminUserAuthRepository,
	AdminUserRepository,
	AdminUserRoleAssignmentRepository,
	AuthPort,
	CustomerAuthRepository,
	CustomerRepository,
	RoleRepository,
	SandboxStore,
} from '@saha-textile/core-domain';
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { SessionService } from '../auth/session.service';
import type { CookieAudience, RequestWithCookieAudience } from '../common/cookies';
import {
	ADMIN_USER_AUTH_REPOSITORY,
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUTH_PORT,
	CUSTOMER_AUTH_REPOSITORY,
	CUSTOMER_REPOSITORY,
	ROLE_REPOSITORY,
} from '../infra/tokens';
import {
	ADMINISTRATOR_ROLE_KEY,
	nextResetAt,
	SANDBOX_CUSTOMER,
	SANDBOX_ROLE_DEFINITIONS,
	SANDBOX_ROLES,
	SANDBOX_STAFF,
	type SandboxStaff,
} from './sandbox-people';

export const SANDBOX_STORE = Symbol('SandboxStore');
/** Reads the saved demo copy (SANDBOX_SNAPSHOT_FILE). */
export const SANDBOX_SNAPSHOT = Symbol('SandboxSnapshot');
/** Rebuilds the sandbox's own search index from its database after a reset. */
export const SANDBOX_REINDEX = Symbol('SandboxReindex');
/** The clock, so the nightly reset can be tested without waiting for 03:00. */
export const SANDBOX_CLOCK = Symbol('SandboxClock');

export type SnapshotReader = () => Promise<SandboxSnapshotFile>;
export type Reindex = () => Promise<string>;
export interface SandboxClock {
	now(): Date;
	setTimeout(run: () => void, ms: number): { unref?: () => void };
	clearTimeout(handle: unknown): void;
}

/** Newest entries "Would have sent" shows. */
const OUTBOX_LIMIT = 50;

/**
 * The sandbox's own behaviour (sandbox brief S2–S4): sign in as a demo person with one click, read
 * "Would have sent", and put the demo data back, now (Administrator only) or every night at 03:00
 * India time. Exists only when SANDBOX_MODE is on: `SandboxModule` is not even imported otherwise.
 *
 * Signing in goes through the same `SessionService.establish` a password sign-in uses, so the
 * session, cookies, CSRF token, permission checks and rate limits are the live API's own.
 */
@Injectable()
export class SandboxService implements OnApplicationBootstrap, OnApplicationShutdown {
	private readonly logger = new Logger('Sandbox');
	private lastResetAt: string | null = null;
	private resetting: Promise<SandboxResetResponse> | null = null;
	private timer: unknown = null;

	constructor(
		@Inject(SANDBOX_STORE) private readonly store: SandboxStore,
		@Inject(SANDBOX_SNAPSHOT) private readonly snapshot: SnapshotReader,
		@Inject(SANDBOX_REINDEX) private readonly reindex: Reindex,
		@Inject(SANDBOX_CLOCK) private readonly clock: SandboxClock,
		private readonly sessions: SessionService,
		@Inject(AUTH_PORT) private readonly auth: Pick<AuthPort, 'hashPassword'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findByEmail' | 'save'>,
		@Inject(ADMIN_USER_AUTH_REPOSITORY)
		private readonly adminAuth: Pick<AdminUserAuthRepository, 'findAuthStateById' | 'setPasswordHash'>,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: Pick<CustomerRepository, 'findByEmail' | 'create'>,
		@Inject(CUSTOMER_AUTH_REPOSITORY)
		private readonly customerAuth: Pick<CustomerAuthRepository, 'findAuthStateById'>,
		@Inject(ROLE_REPOSITORY) private readonly roles: Pick<RoleRepository, 'findByKey' | 'create'>,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: Pick<AdminUserRoleAssignmentRepository, 'findActive' | 'assign'>,
	) {}

	onApplicationBootstrap(): void {
		this.logger.warn(
			'Sandbox mode: demo data only, nothing is ever sent; the demo data resets nightly at 03:00 IST.',
		);
		this.schedule();
	}

	onApplicationShutdown(): void {
		this.clock.clearTimeout(this.timer);
	}

	/** The next nightly reset, then the one after (each re-arms itself). */
	private schedule(): void {
		const now = this.clock.now();
		const handle = this.clock.setTimeout(
			() => {
				void this.reset()
					.catch((error: unknown) => this.logger.error(`Nightly reset failed: ${(error as Error).message}`))
					.finally(() => this.schedule());
			},
			nextResetAt(now).getTime() - now.getTime(),
		);
		handle.unref?.();
		this.timer = handle;
	}

	async status(): Promise<SandboxStatusResponse> {
		const { total } = await this.store.listOutbox(1);
		return {
			mode: 'sandbox',
			roles: [...SANDBOX_ROLES],
			lastResetAt: this.lastResetAt,
			nextResetAt: nextResetAt(this.clock.now()).toISOString(),
			outboxTotal: total,
		};
	}

	outbox(): Promise<SandboxOutboxResponse> {
		return this.store.listOutbox(OUTBOX_LIMIT);
	}

	/** Ends the sessions of both audiences this browser holds, the way sign-out does. */
	private async signOutEverywhere(request: FastifyRequest, reply: FastifyReply): Promise<void> {
		const target = request as FastifyRequest & RequestWithCookieAudience;
		const routeAudience = target.cookieAudience;
		for (const audience of ['admin', 'storefront'] as CookieAudience[]) {
			target.cookieAudience = audience;
			await this.sessions.revoke(request, reply, 'logout');
		}
		target.cookieAudience = routeAudience;
	}

	/** A password nobody knows: demo people sign in only through the bar. */
	private async unusablePassword(): Promise<string> {
		return this.auth.hashPassword(randomBytes(32).toString('base64url'));
	}

	private async roleIdFor(key: string): Promise<string> {
		const existing = await this.roles.findByKey(key);
		if (existing) return existing.id;
		const definition = SANDBOX_ROLE_DEFINITIONS.find((role) => role.key === key);
		if (!definition) throw new ServiceUnavailableException(`The ${key} role is missing from the demo data.`);
		const now = new Date().toISOString();
		const created = await this.roles.create({
			id: `role_${randomUUID()}`,
			key: definition.key,
			label: definition.label,
			description: definition.description,
			baseRole: 'admin',
			permissions: [...definition.permissions],
			isSystem: false,
			createdAt: now,
			updatedAt: now,
		});
		return created.id;
	}

	/** The demo staff member for a role, created on first use with that role assigned. */
	private async staff(person: SandboxStaff) {
		let user = await this.admins.findByEmail(person.email);
		if (!user) {
			const now = new Date().toISOString();
			user = await this.admins.save({
				id: `adm_${randomUUID()}`,
				email: person.email,
				emailVerified: true,
				username: null,
				displayName: person.name,
				role: person.tier,
				status: 'active',
				pinConfigured: false,
				preferredLoginMethod: 'password',
				lastLoginAt: null,
				createdAt: now,
			});
			await this.adminAuth.setPasswordHash(user.id, await this.unusablePassword());
		}
		const roleId = await this.roleIdFor(person.roleKey);
		if (!(await this.assignments.findActive(user.id, roleId))) {
			await this.assignments.assign({
				id: `ura_${randomUUID()}`,
				userId: user.id,
				roleId,
				assignedByUserId: null,
				assignedAt: new Date().toISOString(),
				revokedAt: null,
				revokedByUserId: null,
				revokeReason: null,
			});
		}
		const state = await this.adminAuth.findAuthStateById(user.id);
		if (!state) throw new ServiceUnavailableException('The demo person could not be read back.');
		return { id: user.id, state };
	}

	/** The demo customer, created on first use. */
	private async customer() {
		let customer = await this.customers.findByEmail(SANDBOX_CUSTOMER.email);
		customer ??= await this.customers.create({
			id: `cus_${randomUUID()}`,
			email: SANDBOX_CUSTOMER.email,
			emailVerified: true,
			phone: null,
			phoneVerified: false,
			displayName: SANDBOX_CUSTOMER.name,
			status: 'active',
			identities: [],
			addresses: [],
			contacts: [],
			savedSizes: [],
			measurementProfiles: [],
			guestCartId: null,
			createdAt: new Date().toISOString(),
		});
		const state = await this.customerAuth.findAuthStateById(customer.id);
		return { id: customer.id, tokenVersion: state?.tokenVersion ?? 0 };
	}

	/**
	 * One click, no password (sandbox brief S2): ends whatever this browser was signed in as, then
	 * opens a real session for the demo person, exactly as their own sign-in would.
	 */
	async signInAs(role: SandboxRole, request: FastifyRequest, reply: FastifyReply): Promise<SandboxSignInResponse> {
		await this.signOutEverywhere(request, reply);
		if (role === 'signed-out') return { role, audience: null, name: null, email: null, csrfToken: null };
		if (role === 'customer') {
			const customer = await this.customer();
			const { csrfToken } = await this.sessions.establish({
				user: { id: customer.id, role: null, tokenVersion: customer.tokenVersion, permissionsVersion: 0 },
				audience: 'storefront',
				request,
				reply,
				persistent: true,
			});
			return {
				role,
				audience: 'storefront',
				name: SANDBOX_CUSTOMER.name,
				email: SANDBOX_CUSTOMER.email,
				csrfToken,
			};
		}
		const person = SANDBOX_STAFF[role];
		const { id, state } = await this.staff(person);
		const { csrfToken } = await this.sessions.establish({
			user: {
				id,
				role: state.role,
				tokenVersion: state.tokenVersion,
				permissionsVersion: state.permissionsVersion,
			},
			audience: 'admin',
			request,
			reply,
			persistent: true,
		});
		return { role, audience: 'admin', name: person.name, email: person.email, csrfToken };
	}

	/** Reset now is the Administrator's alone (sandbox brief S3), as the live admin's own super-admin actions are. */
	async resetNow(principal: AuthenticatedPrincipal | undefined): Promise<SandboxResetResponse> {
		const administrator = await this.roles.findByKey(ADMINISTRATOR_ROLE_KEY);
		const allowed =
			!!principal && !!administrator && !!(await this.assignments.findActive(principal.userId, administrator.id));
		if (allowed) return this.reset();
		throw new ForbiddenException('Only the Administrator demo role can reset the sandbox.');
	}

	/** Puts the saved demo copy back; one reset at a time. */
	reset(): Promise<SandboxResetResponse> {
		this.resetting ??= this.restore().finally(() => {
			this.resetting = null;
		});
		return this.resetting;
	}

	private async restore(): Promise<SandboxResetResponse> {
		const snapshot = await this.snapshot();
		const { collections, documents } = await this.store.restore(snapshot);
		const resetAt = this.clock.now().toISOString();
		this.lastResetAt = resetAt;
		this.logger.log(`Demo data put back: ${documents} documents in ${collections} collections.`);
		try {
			this.logger.log(await this.reindex());
		} catch (error) {
			// The data is back; search catches up on its own nightly check if the engine is away now.
			this.logger.warn(`Search index not rebuilt after the reset: ${(error as Error).message}`);
		}
		return { resetAt, collections, documents };
	}
}
