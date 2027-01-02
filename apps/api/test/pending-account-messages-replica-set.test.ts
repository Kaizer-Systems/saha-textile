import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import {
	CustomerModel,
	MessageOutboxModel,
	MongoAdminUserAuthRepository,
	MongoAdminUserRepository,
	MongoAuthRateLimitRepository,
	MongoAuthSessionRepository,
	MongoCustomerAuthRepository,
	MongoCustomerRepository,
	MongoEmailVerificationTokenRepository,
	MongoMessageOutboxRepository,
	MongoOtpChallengeRepository,
	MongoPasswordResetTokenRepository,
	MongoPendingAccountMessageRepository,
	MongoTransactionManager,
	OtpChallengeModel,
	PasswordResetTokenModel,
	PendingAccountMessageModel,
} from '@saha-textile/adapters-db-mongo';
import { Msg91NotificationAdapter } from '@saha-textile/adapters-notifications-msg91';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../src/auth/auth.service';
import { closeDatabase, config, hasMongoEnv, openDatabase } from './shopper-identity-stack';

// Its own database: other test files run beside this one and empty theirs.
process.env.MONGODB_DB_NAME = 'saha_textile_it_pending_messages';
// A busy machine takes longer than the usual five seconds over these.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 180_000 });

const KNOWN = 'known@example.test';

/** An API copy of its own, with the real MSG91 sender and the real send record: what MSG91 is asked is in `asked`. */
function copy(asked: { template_id: string; to: string }[], options: { answer?: () => Promise<Response> } = {}) {
	const notifications = new Msg91NotificationAdapter({
		config: { authKey: 'test-key', emailFromFor: () => 'no-reply@example.test', emailDomain: 'example.test' },
		settings: {
			findSettings: async () => null,
			incrementUsage: async () => {},
			releaseUsage: async () => {},
		} as never,
		templates: {
			findByKey: async (key: string, channel: string) => ({
				key,
				channel,
				status: 'approved',
				emailTemplateId: `tpl_${key}`,
			}),
		} as never,
		outbox: new MongoMessageOutboxRepository(),
		offers: {} as never,
		fetchImpl: (async (_url: string, init: { body: string }) => {
			const body = JSON.parse(init.body) as {
				template_id: string;
				recipients: { to: { email: string }[]; variables: Record<string, string> }[];
			};
			asked.push({ template_id: body.template_id, to: body.recipients[0]?.to[0]?.email ?? '' });
			codes.push(body.recipients[0]?.variables['code'] ?? '');
			return (await options.answer?.()) ?? Response.json({ status: 'success', data: { unique_id: 'u1' } });
		}) as never,
	});
	return new AuthService(
		config,
		{} as never,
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
}
let codes: string[] = [];

/** A copy that stops the moment it has answered: nothing it left for after the answer runs. */
async function stopsAfterAnswering(ask: (auth: AuthService) => Promise<void>): Promise<void> {
	const auth = copy([]);
	vi.spyOn(auth as unknown as { sendPending: () => Promise<boolean> }, 'sendPending').mockResolvedValue(false);
	await ask(auth);
}

/** The time a stopped copy holds its message passes. */
const holdsLapse = () =>
	PendingAccountMessageModel.updateMany({}, { $set: { heldUntil: new Date(Date.now() - 1_000) } }).exec();

describe.runIf(hasMongoEnv())('a code or reset link asked for is not lost with the copy that took it (rs0)', () => {
	beforeAll(async () => {
		await openDatabase();
		await MessageOutboxModel.syncIndexes();
		await CustomerModel.collection.insertOne({
			_id: 'cus_known',
			email: KNOWN,
			phone: '+919830012345',
			status: 'active',
			emailVerified: true,
		} as never);
	}, 60_000);
	afterAll(closeDatabase, 60_000);
	beforeEach(async () => {
		codes = [];
		await Promise.all([
			PendingAccountMessageModel.deleteMany({}),
			OtpChallengeModel.deleteMany({}),
			PasswordResetTokenModel.deleteMany({}),
			MessageOutboxModel.deleteMany({}),
		]);
	});

	it('is sent once by the copies left, however many look for it at that moment', async () => {
		await stopsAfterAnswering((auth) => auth.queueSignInCode(KNOWN));
		await stopsAfterAnswering((auth) => auth.queuePasswordReset(KNOWN));
		// No address, code or link can be read from what waits.
		const waiting = await PendingAccountMessageModel.find({}).lean().exec();
		expect(waiting).toHaveLength(2);
		expect(JSON.stringify(waiting)).not.toContain('example.test');

		const asked: { template_id: string; to: string }[] = [];
		const copies = [copy(asked), copy(asked), copy(asked), copy(asked)];
		// Held by the copy that took them until its time is up.
		await Promise.all(copies.map((auth) => auth.sendPendingMessages()));
		expect(asked).toEqual([]);

		await holdsLapse();
		await Promise.all(copies.map((auth) => auth.sendPendingMessages()));
		expect(asked.map((one) => one.template_id).sort()).toEqual(['tpl_otp_login', 'tpl_password_reset']);
		expect(await PendingAccountMessageModel.countDocuments({})).toBe(0);
		const code = codes.find(Boolean) ?? '';
		expect(await copies[0]?.verifyOtp({ identifier: KNOWN, purpose: 'login', code })).toEqual({
			userId: 'cus_known',
		});
	});

	it('is sent once when a slow copy is overtaken, and both would send the same code', async () => {
		const asked: { template_id: string; to: string }[] = [];
		let answer = () => {};
		const slow = copy(asked, {
			answer: () =>
				new Promise((resolve) => {
					answer = () => resolve(Response.json({ status: 'success', data: { unique_id: 'u1' } }));
				}),
		});
		await slow.queueSignInCode(KNOWN);
		await vi.waitFor(() => expect(asked).toHaveLength(1), 5_000);

		await holdsLapse();
		expect(await copy(asked).sendPendingMessages()).toBe(0);
		expect(asked).toHaveLength(1);
		answer();
		await vi.waitFor(async () => expect(await PendingAccountMessageModel.countDocuments({})).toBe(0), 5_000);
		expect(await slow.verifyOtp({ identifier: KNOWN, purpose: 'login', code: codes[0] ?? '' })).not.toBeNull();
	});

	it('sends nothing for a code already used, an address with no account, or one asked for too long ago', async () => {
		const asked: { template_id: string; to: string }[] = [];
		const auth = copy(asked);
		// Sent and used, and the copy stopped before it could take the message off the list.
		vi.spyOn(MongoPendingAccountMessageRepository.prototype, 'remove').mockRejectedValueOnce(new Error('stopped'));
		await auth.queueSignInCode(KNOWN);
		await vi.waitFor(() => expect(codes).toHaveLength(1), 5_000);
		await vi.waitFor(async () => expect(await MessageOutboxModel.countDocuments({ status: 'sent' })).toBe(1));
		expect(await auth.verifyOtp({ identifier: KNOWN, purpose: 'login', code: codes[0] ?? '' })).not.toBeNull();
		await stopsAfterAnswering((stopped) => stopped.queueSignInCode('stranger@example.test'));
		await stopsAfterAnswering((stopped) => stopped.queuePasswordReset('stranger@example.test'));
		await holdsLapse();
		expect(await auth.sendPendingMessages()).toBe(3);

		await stopsAfterAnswering((stopped) => stopped.queueSignInCode(KNOWN));
		await PendingAccountMessageModel.updateMany({}, { $set: { sendBy: new Date(Date.now() - 1_000) } }).exec();
		await holdsLapse();
		expect(await auth.sendPendingMessages()).toBe(0);
		expect(asked).toHaveLength(1);
		expect(await OtpChallengeModel.countDocuments({ consumedAt: null })).toBe(0);
	});
});
