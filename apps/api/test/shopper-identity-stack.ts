import { randomUUID } from 'node:crypto';

import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import {
	AuditLogModel,
	AuthRateLimitModel,
	buildMongoConfig,
	connectMongo,
	CustomerModel,
	disconnectMongo,
	EmailVerificationTokenModel,
	getMongoose,
	MongoAdminUserAuthRepository,
	MongoAdminUserRepository,
	MongoAuditLogRepository,
	MongoAuthRateLimitRepository,
	MongoAuthSessionRepository,
	MongoCustomerAuthRepository,
	MongoCustomerRepository,
	MongoEmailVerificationTokenRepository,
	MongoLegalPageRepository,
	MongoMarketingConsentRepository,
	MongoOtpChallengeRepository,
	MongoPasswordResetTokenRepository,
	MongoPendingAccountMessageRepository,
	MongoPendingContactChangeRepository,
	MongoPendingSignupRepository,
	MongoTermsAcceptanceRepository,
	MongoTransactionManager,
	MongoWaitingMessageRepository,
	OtpChallengeModel,
	PasswordResetTokenModel,
	PendingAccountMessageModel,
	PendingContactChangeModel,
	PendingSignupModel,
} from '@saha-textile/adapters-db-mongo';
import type {
	AuthPort,
	NotificationMessage,
	NotificationResult,
	PendingContactChangeRepository,
	PendingSignupRepository,
	TokenClaims,
} from '@saha-textile/core-domain';

import { AuthService } from '../src/auth/auth.service';
import { ContactChangeNotices } from '../src/auth/contact-change-notices';
import { SignupService } from '../src/auth/signup.service';
import { StorefrontAuthController } from '../src/auth/storefront-auth.controller';
import { cookieNames } from '../src/common/cookies';
import { loadConfig } from '../src/config/app-config';
import { MarketingConsentService } from '../src/consent/marketing-consent.service';
import { OfferLinks } from '../src/consent/offer-links';
import { WaitingMessages } from '../src/infra/waiting-messages';
import { LanguageStore } from '../src/languages/language-store';
import { ContactChangeService } from '../src/storefront/contact-change.service';

/**
 * One API copy's sign-up and sign-in over a real test database, for the double-run tests of the shopper's identity:
 * the controllers, the services, the repositories, the unique indexes and the transactions are the real ones. Three
 * things stand in: the message sender keeps what it was given (that is how a test reads a code), the password check
 * is a plain comparison (a real one takes a third of a second each), and a session only records whose it is.
 */
export const config = loadConfig({ JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32) });

export function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

export async function openDatabase(): Promise<void> {
	await connectMongo({ autoIndex: false });
	await getMongoose().connection.db?.dropDatabase();
	await Promise.all([
		CustomerModel.syncIndexes(),
		PendingSignupModel.syncIndexes(),
		PendingContactChangeModel.syncIndexes(),
		AuditLogModel.syncIndexes(),
		OtpChallengeModel.syncIndexes(),
		PasswordResetTokenModel.syncIndexes(),
		PendingAccountMessageModel.syncIndexes(),
		EmailVerificationTokenModel.syncIndexes(),
		AuthRateLimitModel.syncIndexes(),
	]);
}

/** Every count of the shared limiter gone: each test begins with the whole budget. */
export async function clearLimits(): Promise<void> {
	await AuthRateLimitModel.deleteMany({});
}

export async function closeDatabase(): Promise<void> {
	await getMongoose().connection.db?.dropDatabase();
	await disconnectMongo();
}

const noTokens = async (): Promise<never> => {
	throw new Error('no session token is made in these tests');
};

const passwords: AuthPort = {
	hashPassword: async (plain: string) => `plain:${plain}`,
	verifyPassword: async (plain: string, hash: string) => hash === `plain:${plain}`,
	signAccessToken: noTokens,
	signRefreshToken: noTokens,
	verifyToken: noTokens as (token: string) => Promise<TokenClaims>,
	verifyRefreshToken: noTokens as (token: string) => Promise<TokenClaims>,
};

export interface IdentityCopyOptions {
	pending?: PendingSignupRepository;
	pendingContact?: PendingContactChangeRepository;
	/** What the provider answers for a message; "sent" when absent. */
	delivery?: (message: NotificationMessage) => NotificationResult['status'] | Promise<NotificationResult['status']>;
}

/** One API copy. `sent` holds every message handed to the provider, in order. */
export function identityCopy(options: IdentityCopyOptions = {}) {
	const sent: NotificationMessage[] = [];
	/** The keys already sent: like the outbox, one message goes once under its key, and a failed one may go again. */
	const keys = new Set<string>();
	const notifications = {
		send: async (message: NotificationMessage): Promise<NotificationResult> => {
			const answer = (status: NotificationResult['status']) => ({
				status,
				providerMessageId: 'test',
				outboxEntryId: `outbox_${randomUUID()}`,
			});
			const key = message.idempotencyKey ?? randomUUID();
			if (keys.has(key)) return answer('sent');
			keys.add(key);
			const status = (await options.delivery?.(message)) ?? 'sent';
			if (status !== 'sent') keys.delete(key);
			if (!status.startsWith('suppressed')) sent.push(message);
			return answer(status);
		},
		isChannelEnabled: async () => true,
	};
	const customers = new MongoCustomerRepository();
	const customerAuth = new MongoCustomerAuthRepository();
	const auth = new AuthService(
		config,
		passwords,
		customerAuth,
		new MongoAdminUserAuthRepository(),
		customers,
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
	const signup = new SignupService(
		config,
		options.pending ?? new MongoPendingSignupRepository(),
		customers,
		customerAuth,
		auth,
		{ refuseMobile: async () => undefined },
	);
	/** Whose account each session that was opened belongs to. */
	const opened: string[] = [];
	const sessions = {
		establish: async ({ user, alongside }: { user: { id: string }; alongside?: () => Promise<void> }) => {
			// Like the real one: what is saved with the session is saved in its step, and no session without it.
			await new MongoTransactionManager().withTransaction(async () => alongside?.());
			opened.push(user.id);
			return { session: { audience: 'storefront', expiresAt: 'later', absoluteExpiresAt: 'much later' } };
		},
	};
	const shop = new StorefrontAuthController(
		auth,
		sessions as unknown as ConstructorParameters<typeof StorefrontAuthController>[1],
		{ mergeGuestCartForUser: async () => null } as unknown as ConstructorParameters<
			typeof StorefrontAuthController
		>[2],
		signup,
		{} as unknown as ConstructorParameters<typeof StorefrontAuthController>[4],
		new MongoTransactionManager(),
		config,
		LanguageStore.fixed(['en', 'bn']),
	);
	const pendingContact = options.pendingContact ?? new MongoPendingContactChangeRepository();
	const offers = new MarketingConsentService(
		new MongoMarketingConsentRepository(),
		new MongoTermsAcceptanceRepository(),
		new MongoTransactionManager(),
		customers,
		new MongoLegalPageRepository(),
		config,
		new OfferLinks(config),
	);
	const contact = new ContactChangeService(
		pendingContact,
		customers,
		customerAuth,
		new ContactChangeNotices(
			new WaitingMessages(new MongoWaitingMessageRepository()),
			notifications,
			customers,
			pendingContact,
			new MongoAuditLogRepository(),
		),
		new MongoAuditLogRepository(),
		new MongoTransactionManager(),
		auth,
		offers,
	);
	return { auth, signup, shop, contact, offers, sent, opened, customers, customerAuth };
}

/** Another network each time, so one test's callers never share a caller's budget by chance. */
export const newNetwork = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 254) + 1).join('.')}`;

/** One browser: its sign-up cookie, and the network it comes from. */
export function browser(ip = newNetwork()) {
	const cookies: Record<string, string> = {};
	const request = { cookies, ip, query: {}, headers: {} };
	const reply = {
		setCookie: (name: string, value: string) => {
			if (value) cookies[name] = value;
			else delete cookies[name];
			return reply;
		},
		header: () => reply,
	};
	return {
		request: request as unknown as Parameters<StorefrontAuthController['startSignup']>[1],
		reply: reply as unknown as Parameters<StorefrontAuthController['startSignup']>[2],
		signupKey: () => cookies[cookieNames(config).signup] ?? null,
		/** Hands the browser the cookie of a sign-up made without the start route. */
		holds: (sessionKey: string) => {
			cookies[cookieNames(config).signup] = sessionKey;
		},
	};
}

export const newEmail = (who: string) => `${who}-${randomUUID().slice(0, 8)}@example.test`;
export const newPhone = () => `+9198${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

/** A shopper who already has an account. */
export async function shopper(over: Record<string, unknown> = {}) {
	const id = `cus_${randomUUID()}`;
	const email = newEmail('shopper');
	const phone = newPhone();
	await CustomerModel.create({
		_id: id,
		email,
		emailVerified: true,
		phone,
		phoneVerified: true,
		displayName: 'Ananya Das',
		status: 'active',
		tokenVersion: 0,
		...over,
	});
	return { id, email, phone };
}

/** The code of the last message sent to an address. */
export function codeSentTo(sent: readonly NotificationMessage[], destination: string): string {
	const message = sent.findLast((one) => one.destination === destination);
	const code = message?.variables?.code;
	if (typeof code !== 'string') throw new Error('no code was sent to that address');
	return code;
}

/** The stable code of a refusal, read where `domainRefusal` puts it; the HTTP status when it has none. */
export function refusalOf(error: unknown): string {
	const problem = error as {
		getResponse?: () => { issues?: { code?: string }[] };
		getStatus?: () => number;
		message?: string;
	};
	const response = problem.getResponse?.();
	return response?.issues?.[0]?.code ?? (problem.getStatus ? String(problem.getStatus()) : String(problem.message));
}
