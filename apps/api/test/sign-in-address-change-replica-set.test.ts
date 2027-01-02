import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException } from '@nestjs/common';
import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import {
	AuditLogModel,
	AuthSessionModel,
	buildMongoConfig,
	connectMongo,
	CustomerModel,
	disconnectMongo,
	getMongoose,
	MarketingConsentEventModel,
	MarketingConsentModel,
	MongoAuditLogRepository,
	MongoAuthIdentityRepository,
	MongoAuthSessionRepository,
	MongoCustomerRepository,
	MongoEmailVerificationTokenRepository,
	MongoLegalPageRepository,
	MongoMarketingConsentRepository,
	MongoOtpChallengeRepository,
	MongoPasswordResetTokenRepository,
	MongoPendingContactChangeRepository,
	MongoTermsAcceptanceRepository,
	MongoTransactionManager,
	MongoWaitingMessageRepository,
} from '@saha-textile/adapters-db-mongo';
import type { NotificationMessage } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CustomerLifecycleService } from '../src/admin/customer-lifecycle.service';
import { ContactChangeNotices } from '../src/auth/contact-change-notices';
import { MarketingConsentService } from '../src/consent/marketing-consent.service';
import { OfferLinks } from '../src/consent/offer-links';
import { WaitingMessages } from '../src/infra/waiting-messages';
import { CONSENT_CONFIG } from './consent-memory';

// Its own database: other test files run beside this one and empty theirs.
process.env.MONGODB_DB_NAME = 'saha_textile_it_address_change';
// A busy machine takes longer than the usual five seconds over these.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 180_000 });

/**
 * Staff change a shopper's sign-in email or mobile, pressed several times at once and on several API copies, on the
 * replica set (audit A-54, 24 Dec 2026). Each "copy" is its own lifecycle service over the one test database; the
 * customer row, its unique indexes, the transaction, the audit trail and the session store are real; only the
 * message sender is a stand-in that keeps what it was given.
 *
 * - eight saves of one change at once move the address once: one audit row, one warning to the old address, the
 *   token version raised once, the "proved" flag cleared, every session ended;
 * - two customers given the same new email at once: the unique index lets one have it, the other is refused and gets
 *   no audit row and no warning;
 * - offers to the changed address stop with it: pressed twice at once the yes ends once, and when it can't be ended the
 *   address stays as it was.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s21b_address_it -- pnpm --filter @saha-textile/api exec vitest run test/sign-in-address-change-replica-set.test.ts
 */
function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const actor = { actorUserId: 'adm_support', requestId: null };

/** The consent records as the app wires them. */
function offers() {
	const config = CONSENT_CONFIG as never;
	return new MarketingConsentService(
		new MongoMarketingConsentRepository(),
		new MongoTermsAcceptanceRepository(),
		new MongoTransactionManager(),
		new MongoCustomerRepository(),
		new MongoLegalPageRepository(),
		config,
		new OfferLinks(config),
	);
}

/** One API copy: its own service and repositories over the shared database. */
function copy(sent: NotificationMessage[]) {
	const notifications = {
		send: async (message: NotificationMessage) => {
			sent.push(message);
			return { status: 'sent' as const, providerMessageId: 'test', outboxEntryId: 'test' };
		},
	};
	return new CustomerLifecycleService(
		new MongoTransactionManager(),
		new MongoCustomerRepository(),
		new MongoAuthIdentityRepository(),
		new MongoAuthSessionRepository(),
		new MongoPasswordResetTokenRepository(),
		new MongoEmailVerificationTokenRepository(),
		new MongoOtpChallengeRepository(),
		new MongoPendingContactChangeRepository(),
		new MongoAuditLogRepository(),
		new LibphonenumberPhoneCodes(),
		offers(),
		new ContactChangeNotices(
			new WaitingMessages(new MongoWaitingMessageRepository()),
			notifications,
			new MongoCustomerRepository(),
			new MongoPendingContactChangeRepository(),
			new MongoAuditLogRepository(),
		),
	);
}

describe.runIf(hasMongoEnv())('a sign-in address changed by staff, pressed twice at once, changes once (rs0)', () => {
	async function customer(): Promise<{ id: string; email: string; phone: string }> {
		const id = `cus_${randomUUID()}`;
		const email = `${id}@example.test`;
		const phone = `+9198${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
		await CustomerModel.create({
			_id: id,
			email,
			emailVerified: true,
			phone,
			phoneVerified: true,
			displayName: 'Ananya Das',
			status: 'active',
			tokenVersion: 0,
		});
		return { id, email, phone };
	}

	async function signedIn(userId: string): Promise<void> {
		const now = Date.now();
		await AuthSessionModel.create({
			_id: `ses_${randomUUID()}`,
			userId,
			audience: 'storefront',
			refreshTokenHash: `refresh-${randomUUID()}`,
			refreshFamilyId: `fam_${randomUUID()}`,
			csrfSecretHash: `csrf-${randomUUID()}`,
			device: { label: 'Phone', userAgentHash: 'ua' },
			createdAt: new Date(now),
			lastSeenAt: new Date(now),
			expiresAt: new Date(now + 3_600_000),
			absoluteExpiresAt: new Date(now + 86_400_000),
			revokedAt: null,
		});
	}

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		for (const model of [
			CustomerModel,
			AuditLogModel,
			AuthSessionModel,
			MarketingConsentModel,
			MarketingConsentEventModel,
		])
			await model.syncIndexes();
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it('moves the email once when the save is pressed eight times at once', async () => {
		const { id, email } = await customer();
		await signedIn(id);
		await signedIn(id);
		const sent: NotificationMessage[] = [];
		const wanted = `moved-${randomUUID().slice(0, 8)}@example.test`;

		const saves = await raceAtOnce(8, () => copy(sent).changeSignInAddress(id, { email: wanted }, actor));

		expect(saves.every((save) => save.ok && save.value.email === wanted)).toBe(true);
		const row = await CustomerModel.findById(id).lean();
		expect(row?.email).toBe(wanted);
		expect(row?.emailVerified).toBe(false);
		expect(row?.phoneVerified).toBe(true);
		expect(row?.tokenVersion).toBe(1);
		expect(await AuditLogModel.countDocuments({ action: 'customer.contact.change', entityId: id })).toBe(1);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({
			channel: 'email',
			destination: email,
			templateKey: 'contact_change_requested',
		});
		expect(JSON.stringify(sent[0]?.variables)).not.toContain(wanted);
		expect(await AuthSessionModel.countDocuments({ userId: id, revokedAt: null })).toBe(0);
	});

	it('gives a new email to one of two customers who are given it at the same moment', async () => {
		const first = await customer();
		const second = await customer();
		const sent: NotificationMessage[] = [];
		const wanted = `shared-${randomUUID().slice(0, 8)}@example.test`;

		const saves = await raceAtOnce(2, (index) =>
			copy(sent).changeSignInAddress(index === 0 ? first.id : second.id, { email: wanted }, actor),
		);

		expect(saves.filter((save) => save.ok)).toHaveLength(1);
		const refused = saves.find((save) => !save.ok);
		// The unique index decides a race the courtesy check cannot see; a later read gets the plain clash answer.
		const error = refused && !refused.ok ? refused.error : null;
		expect(
			error instanceof ConflictException ||
				(error instanceof BadRequestException &&
					JSON.stringify(error.getResponse()).includes('customer_identifier_taken')),
		).toBe(true);
		expect(await CustomerModel.countDocuments({ email: wanted })).toBe(1);
		const holder = await CustomerModel.findOne({ email: wanted }).lean();
		const other = holder?._id === first.id ? second : first;
		expect((await CustomerModel.findById(other.id).lean())?.email).toBe(other.email);
		expect((await CustomerModel.findById(other.id).lean())?.tokenVersion).toBe(0);
		expect(
			await AuditLogModel.countDocuments({
				action: 'customer.contact.change',
				entityId: { $in: [first.id, second.id] },
			}),
		).toBe(1);
		expect(sent).toHaveLength(1);
	});

	describe('with offers on to both of the old details', () => {
		async function onOffers() {
			const made = await customer();
			for (const channel of ['email', 'sms'] as const)
				await offers().setFromAccount(made.id, { channel, on: true }, { locale: 'en' });
			return made;
		}
		const stops = async (id: string) =>
			MarketingConsentEventModel.countDocuments({
				consentId: (await new MongoMarketingConsentRepository().findByCustomer(id))?.id,
				source: 'contact_change',
			});

		it('stops those to the changed one in the same save, once when it is pressed twice at once', async () => {
			const { id, phone } = await onOffers();
			const wanted = `offers-${randomUUID().slice(0, 8)}@example.test`;
			await raceAtOnce(2, () => copy([]).changeSignInAddress(id, { email: wanted }, actor));
			const record = await new MongoMarketingConsentRepository().findByCustomer(id);
			expect(record?.email).toMatchObject({ state: 'off', address: wanted });
			expect(record?.sms).toMatchObject({ state: 'on', address: phone });
			expect(await stops(id)).toBe(1);
		});

		it('leaves the account and its offers as they were when they cannot be stopped', async () => {
			const { id, email, phone } = await onOffers();
			const save = vi
				.spyOn(MongoMarketingConsentRepository.prototype, 'save')
				.mockRejectedValueOnce(new Error('the server stops'));
			const sent: NotificationMessage[] = [];
			await expect(copy(sent).changeSignInAddress(id, { phone: '+919800000001' }, actor)).rejects.toThrow(
				'the server stops',
			);
			save.mockRestore();
			expect(await CustomerModel.findById(id).lean()).toMatchObject({ email, phone, tokenVersion: 0 });
			expect(await offers().offersOf(id)).toEqual({ email: true, sms: true });
			expect(await stops(id)).toBe(0);
			expect(sent).toEqual([]);
		});
	});

	it('leaves the account alone when the mobile is sent written another way', async () => {
		const { id, phone } = await customer();
		await signedIn(id);
		const sent: NotificationMessage[] = [];

		const spaced = `${phone.slice(0, 3)} ${phone.slice(3)}`;
		await copy(sent).changeSignInAddress(id, { phone: spaced }, actor);

		expect((await CustomerModel.findById(id).lean())?.tokenVersion).toBe(0);
		expect(await AuthSessionModel.countDocuments({ userId: id, revokedAt: null })).toBe(1);
		expect(sent).toHaveLength(0);
	});
});
