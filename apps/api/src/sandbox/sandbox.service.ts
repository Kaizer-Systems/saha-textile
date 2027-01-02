import { randomBytes, randomUUID } from 'node:crypto';

import {
	ForbiddenException,
	Inject,
	Injectable,
	Logger,
	type OnModuleInit,
	Optional,
	ServiceUnavailableException,
} from '@nestjs/common';
import { SANDBOX_DATABASE_NAME } from '@saha-textile/adapters-db-mongo';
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
	AuditLogRepository,
	AuthPort,
	CustomerAuthRepository,
	CustomerRepository,
	RoleRepository,
	SandboxStore,
} from '@saha-textile/core-domain';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { tooManyRequests } from '../auth/rate-limit-response';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { SessionService } from '../auth/session.service';
import { TokenHasher } from '../auth/token-hasher';
import type { CookieAudience, RequestWithCookieAudience } from '../common/cookies';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import {
	ADMIN_USER_AUTH_REPOSITORY,
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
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
/** The clock, so the reset's times can be tested without waiting for 03:00. */
export const SANDBOX_CLOCK = Symbol('SandboxClock');

export type SnapshotReader = () => Promise<SandboxSnapshotFile>;
export type Reindex = () => Promise<string>;
export interface SandboxClock {
	now(): Date;
}

/** The nightly reset's lease: one copy resets, even if the sandbox ever runs more than one (A-09). */
export const SANDBOX_RESET_LEASE_MS = 30 * 60_000;

/** Newest entries "Would have sent" shows. */
const OUTBOX_LIMIT = 50;

/**
 * Reset now waits this long after any reset (16.3, owner-approved 3 Dec 2026). Kept in memory, not in
 * `authRateLimits`: a reset empties every collection, so a stored counter would wipe itself. The sandbox
 * is one process, so one clock is the whole limit.
 */
export const RESET_NOW_PAUSE_MS = 5 * 60 * 1000;

/** What started a reset, as the audit trail names it. */
type ResetTrigger = 'now' | 'nightly';

/**
 * The sandbox's own behaviour (sandbox brief S2–S4): sign in as a demo person with one click, read
 * "Would have sent", and put the demo data back, now (Administrator only) or every night at 03:00
 * India time. Exists only when SANDBOX_MODE is on: `SandboxModule` is not even imported otherwise.
 *
 * Signing in goes through the same `SessionService.establish` a password sign-in uses, so the
 * session, cookies, CSRF token, permission checks and rate limits are the live API's own.
 */
@Injectable()
export class SandboxService implements OnModuleInit {
	private readonly logger = new Logger('Sandbox');
	private lastResetAt: string | null = null;
	private resetting: Promise<SandboxResetResponse> | null = null;
	private readonly hasher: TokenHasher;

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
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(APP_CONFIG) config: Pick<AppConfig, 'cookies' | 'jwt'>,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {
		this.hasher = new TokenHasher(config);
	}

	/** The nightly reset is a timed job at 03:00 India time, under its own lease (A-09). */
	onModuleInit(): void {
		this.logger.warn(
			'Sandbox mode: demo data only, nothing is ever sent; the demo data resets nightly at 03:00 IST.',
		);
		this.jobs?.register(
			defineJob({
				name: 'sandbox-nightly-reset',
				at: nextResetAt,
				leaseMs: SANDBOX_RESET_LEASE_MS,
				run: () => this.nightly(),
			}),
		);
	}

	/** One nightly reset, recorded in the audit trail; what it put back, for the run record. */
	async nightly(): Promise<string> {
		const done = await this.reset();
		await this.record('nightly', done, null, null);
		return `${done.documents} documents put back in ${done.collections} collections`;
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
			activatedAt: new Date().toISOString(),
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

	/**
	 * Reset now (sandbox brief S3, brief 16.3): the Administrator's alone, as the live admin's own super-admin
	 * actions are; only on a sandbox database; at most once every five minutes; and written to the audit trail.
	 * A press while a reset is running joins that reset.
	 */
	async resetNow(
		principal: AuthenticatedPrincipal | undefined,
		request: Pick<FastifyRequest, 'ip' | 'headers'>,
		reply?: FastifyReply,
	): Promise<SandboxResetResponse> {
		this.mustBeSandbox();
		const userId = await this.administrator(principal);
		if (!userId) throw new ForbiddenException('Only the Administrator demo role can reset the sandbox.');
		if (this.resetting) return this.resetting;
		const waitMs = this.lastResetAt
			? Date.parse(this.lastResetAt) + RESET_NOW_PAUSE_MS - this.clock.now().getTime()
			: 0;
		if (waitMs > 0) {
			throw tooManyRequests({ allowed: false, scope: 'ip', retryAfterSeconds: Math.ceil(waitMs / 1000) }, reply);
		}
		const done = await this.reset();
		await this.record('now', done, userId, request);
		this.logger.warn(`Reset now by ${userId}: ${done.documents} documents put back.`);
		return done;
	}

	/** The signed-in person's id when they hold the Administrator role, else null. */
	private async administrator(principal: AuthenticatedPrincipal | undefined): Promise<string | null> {
		const role = await this.roles.findByKey(ADMINISTRATOR_ROLE_KEY);
		if (!principal || !role) return null;
		return (await this.assignments.findActive(principal.userId, role.id)) ? principal.userId : null;
	}

	/** The store checks again before it writes; this refuses before anything is read. */
	private mustBeSandbox(): void {
		let name = '';
		try {
			name = this.store.databaseName();
		} catch {
			// The store refuses any database that is not a sandbox one.
		}
		if (!SANDBOX_DATABASE_NAME.test(name)) {
			throw new ForbiddenException('Reset is refused: this API is not on a sandbox database.');
		}
	}

	/**
	 * One audit row per reset, written after the data is back (a reset empties the audit trail too), so it
	 * stays until the next reset; the log line stays in the container's log. Address and browser as keyed
	 * hashes, never in the clear, as the sign-in records do.
	 */
	private async record(
		trigger: ResetTrigger,
		done: SandboxResetResponse,
		actorUserId: string | null,
		request: Pick<FastifyRequest, 'ip' | 'headers'> | null,
	): Promise<void> {
		const userAgent = request?.headers['user-agent'];
		const ipHash = request?.ip ? this.hasher.hash(`ip:${request.ip}`) : null;
		const userAgentHash = userAgent ? this.hasher.hash(`ua:${userAgent}`) : null;
		try {
			await this.audit.append({
				id: `aud_${randomUUID()}`,
				actorUserId,
				targetUserId: null,
				audience: actorUserId ? 'admin' : 'system',
				action: 'sandbox.reset',
				entityType: 'sandbox',
				entityId: null,
				severity: 'warn',
				retentionTier: 'financial_security',
				diffs: [],
				metadata: {
					trigger,
					database: this.store.databaseName(),
					collections: done.collections,
					documents: done.documents,
				},
				requestId: null,
				ipHash,
				userAgentHash,
				createdAt: done.resetAt,
			});
		} catch (error) {
			// The data is back either way; the log line below still says who reset it.
			this.logger.error(`The reset's audit row was not written: ${(error as Error).message}`);
		}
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
