import 'dotenv/config';
import 'reflect-metadata';

import {
	MongoAdminInviteRepository,
	MongoAdminUserAuthRepository,
	MongoAdminUserExtraPermissionRepository,
	MongoAdminUserRepository,
	MongoAdminUserRoleAssignmentRepository,
	MongoAuditLogRepository,
	MongoAuthRateLimitRepository,
	MongoAuthSessionRepository,
	MongoCustomerAuthRepository,
	MongoCustomerRepository,
	MongoEmailVerificationTokenRepository,
	MongoLocationRepository,
	MongoOtpChallengeRepository,
	MongoPasswordResetTokenRepository,
	MongoPendingAccountMessageRepository,
	MongoRoleRepository,
	MongoStaffIdReservationRepository,
	MongoTransactionManager,
	MongoWaitingMessageRepository,
	connectMongo,
	disconnectMongo,
} from '@saha-textile/adapters-db-mongo';
import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import { AdminRole } from '@saha-textile/contracts';
import {
	isAdministratorRole,
	type NotificationMessage,
	type NotificationPort,
	type NotificationResult,
} from '@saha-textile/core-domain';

import { AccessService } from './access/access.service';
import { StaffIdService } from './access/staff-id.service';
import { AdminInviteService } from './auth/admin-invite.service';
import { AuthService } from './auth/auth.service';
import { loadConfig } from './config/app-config';
import { Argon2JwtAuth } from './infra/argon2-jwt.auth';
import { WaitingMessages } from './infra/waiting-messages';

/**
 * LOCAL-ONLY: creates an admin invitation and prints its accept link once.
 *
 *   pnpm --filter @saha-textile/api invite:local-admin -- \
 *     --i-am-local --email pin-check@saha-textile.test [--role staff|admin | --role-key store-manager] \
 *     [--first-name Pin --surname Check] [--admin-url https://localhost:4300]
 *
 * Since the Users and Roles build an invitation gives a ROLE and is held to the grant rules, here as everywhere: it
 * is sent in the name of an active Administrator found in the local database (make one first with
 * `bootstrap:first-admin`). `--role staff` gives the system Staff role and `--role admin` the Administrator role;
 * `--role-key` names any other role by its key. The staff ID comes from the two names.
 *
 * ## Why this exists
 *
 * An invitation's token leaves the API exactly once, inside the `admin_invite` email, and the
 * console notification adapter deliberately withholds every variable so tokens never reach a
 * log. That is right for the application and leaves local QA with no way to follow an invite:
 * without MSG91 there is no email, and without the email there is no link. This tool runs the
 * REAL `AdminInviteService.create` — same token shape, same HMAC, same audit row — and swaps
 * only the delivery: the notification port here hands the token back instead of sending it.
 *
 * In staging and production the API sends the whole link in the `admin_invite` email as `invite_url`, built from
 * `ADMIN_ORIGIN` (`<admin host>/auth/accept-invite?token=…`, owner 23 Dec 2026: "Code sends the link"); this tool
 * builds the same link from `--admin-url` and the token, which the email also carries on its own.
 *
 * Refuses production, non-loopback Mongo and non-`_local` databases, like the other local
 * tools. Excluded from `nest build`.
 */

function readArgument(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	return index >= 0 ? process.argv[index + 1] : undefined;
}

function assertLocalOnly(): void {
	if (!process.argv.includes('--i-am-local')) {
		throw new Error('Refused: pass --i-am-local (this tool is for local Docker Mongo only).');
	}
	if (process.env.NODE_ENV === 'production') {
		throw new Error('Refused: NODE_ENV=production.');
	}
	const host = (process.env.MONGODB_HOST || '127.0.0.1').toLowerCase();
	if (!new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0']).has(host)) {
		throw new Error(`Refused: MONGODB_HOST=${host} is not a loopback host.`);
	}
	if (!(process.env.MONGODB_DB_NAME ?? '').endsWith('_local')) {
		throw new Error('Refused: MONGODB_DB_NAME must end in _local.');
	}
}

/** Keeps the invitation's variables instead of delivering them. */
class CapturingNotifications implements NotificationPort {
	public captured: NotificationMessage | null = null;

	async send(message: NotificationMessage): Promise<NotificationResult> {
		this.captured = message;
		return { status: 'sent', providerMessageId: 'local_invite_tool', outboxEntryId: 'local_invite_tool' };
	}

	async isChannelEnabled(): Promise<boolean> {
		return true;
	}
}

async function main(): Promise<void> {
	assertLocalOnly();

	const email = readArgument('--email');
	if (!email || !email.includes('@')) throw new Error('Refused: --email is required.');
	const level = AdminRole.parse(readArgument('--role') ?? 'staff');
	const roleKey = readArgument('--role-key');
	const firstName = readArgument('--first-name') ?? 'Local';
	const surname = readArgument('--surname') ?? 'Tester';
	const adminUrl = new URL(readArgument('--admin-url') ?? 'https://localhost:4300');

	await connectMongo();
	try {
		const config = loadConfig();
		const notifications = new CapturingNotifications();
		const auth = new AuthService(
			config,
			new Argon2JwtAuth(config),
			new MongoCustomerAuthRepository(),
			new MongoAdminUserAuthRepository(),
			new MongoCustomerRepository(),
			new MongoAdminUserRepository(),
			new MongoOtpChallengeRepository(),
			new MongoPasswordResetTokenRepository(),
			new MongoEmailVerificationTokenRepository(),
			new MongoAuthRateLimitRepository(),
			notifications,
			new MongoPendingAccountMessageRepository(),
			new MongoTransactionManager(),
			new MongoAuthSessionRepository(),
			new LibphonenumberPhoneCodes(),
		);
		const roles = new MongoRoleRepository();
		const assignments = new MongoAdminUserRoleAssignmentRepository();
		const extras = new MongoAdminUserExtraPermissionRepository();
		const adminAuth = new MongoAdminUserAuthRepository();
		const locations = new MongoLocationRepository();
		const access = new AccessService(roles, assignments, extras, adminAuth, locations);
		const invites = new AdminInviteService(
			auth,
			new MongoAdminInviteRepository(),
			adminAuth,
			new MongoAdminUserRepository(),
			new MongoAuditLogRepository(),
			notifications,
			new MongoTransactionManager(),
			roles,
			assignments,
			extras,
			locations,
			access,
			new StaffIdService(new MongoStaffIdReservationRepository()),
			new WaitingMessages(new MongoWaitingMessageRepository()),
		);

		const all = await roles.listAll();
		const administratorRole = all.find(isAdministratorRole);
		const role = roleKey
			? all.find((candidate) => candidate.key === roleKey)
			: level === 'admin'
				? administratorRole
				: all.find((candidate) => candidate.isSystem && candidate.baseRole === 'staff');
		if (!role) throw new Error(`Refused: no role "${roleKey ?? level}" in this database (run the release steps).`);
		const holders = administratorRole ? await assignments.listActiveForRole(administratorRole.id) : [];
		const [inviter] = await adminAuth.activeAmong(holders.map((holder) => holder.userId));
		if (!inviter) throw new Error('Refused: no active Administrator to send it as (run bootstrap:first-admin).');

		const invite = await invites.create({
			request: { email, firstName, surname, roleId: role.id },
			invitedByUserId: inviter,
		});
		const token = notifications.captured?.variables?.['token'];
		if (typeof token !== 'string') throw new Error('The invitation was created but no token was captured.');

		const link = new URL('/auth/accept-invite', adminUrl);
		link.searchParams.set('token', token);
		process.stdout.write(
			[
				'',
				'Local admin invitation created (link shown once).',
				'',
				`  email:   ${invite.emailNormalized}`,
				`  role:    ${role.label}`,
				`  staff ID: ${invite.staffId ?? ''}`,
				`  expires: ${invite.expiresAt}`,
				`  link:    ${link.toString()}`,
				'',
				'Never commit this output. Use for local browser QA only.',
				'',
			].join('\n'),
		);
	} finally {
		await disconnectMongo();
	}
}

main().catch((error: unknown) => {
	process.stderr.write(`invite-local-admin failed: ${error instanceof Error ? error.message : String(error)}\n`);
	process.exitCode = 1;
});
