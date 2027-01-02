import { randomUUID } from 'node:crypto';

import { HttpException, UnauthorizedException } from '@nestjs/common';
import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import {
	AuthRateLimitModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
	MongoAuthRateLimitRepository,
} from '@saha-textile/adapters-db-mongo';
import { EmailOtpVerifyRequest, PasswordLoginRequest } from '@saha-textile/contracts';
import { AUTH_RATE_LIMIT_POLICY } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AuthService } from '../src/auth/auth.service';
import { StorefrontAuthController } from '../src/auth/storefront-auth.controller';
import { MediaSharingService } from '../src/media/media-sharing.service';

// Its own database: other test files run beside this one and empty theirs.
process.env.MONGODB_DB_NAME = 'saha_textile_it_sign_in_limits';
// A busy machine takes longer than the usual five seconds over these.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 180_000 });

/**
 * The sign-in limits raced on the replica set (audit N-1 and B-20, 24 Dec 2026): tries sent together, on any number
 * of API copies, get exactly the limit between them, because each is reserved by one atomic step in the shared
 * counter store before the secret is looked at. Each "copy" is its own AuthService over the one test database; the
 * counter store is the real Mongo repository with its real indexes, and the rest are stand-ins that count what they
 * were asked.
 *
 * - forty password sign-ins for one account at once, half by its email and half by its mobile: the account has one
 *   budget, and exactly the limit of them are judged;
 * - thirty code checks for one address at once: exactly the limit of codes are tried;
 * - thirty wrong passwords on one share link at once: exactly the limit are checked; a right password gives back the
 *   one it took and no more, so the guesses already counted stay counted;
 * - a given-back try never takes the count below nought, and nothing is given back once the window has run out.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s21b_limits_it -- pnpm --filter @saha-textile/api exec vitest run test/sign-in-limits-replica-set.test.ts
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

const config = {
	cookies: {
		accessName: 'st_access',
		refreshName: 'st_refresh',
		csrfName: 'st_csrf',
		guestName: 'st_guest',
		signupName: 'st_signup',
		secure: false,
		csrfSecret: 'replica-set-test-token-key',
	},
	jwt: { refreshSecret: 'replica-set-test-refresh-key' },
};

/** Lets every caller through together once `count` of them have arrived. */
function meetingPoint(count: number): () => Promise<void> {
	let arrived = 0;
	let open: () => void = () => undefined;
	const gate = new Promise<void>((resolve) => {
		open = resolve;
	});
	return async () => {
		arrived += 1;
		if (arrived === count) open();
		await gate;
	};
}

/** One API copy's AuthService: the real limiter over the shared store, stand-ins for what each case counts. */
function authCopy(parts: { auth?: object; customerAuth?: object; customers?: object; otps?: object } = {}) {
	return new AuthService(
		config as never,
		(parts.auth ?? {}) as never,
		(parts.customerAuth ?? {}) as never,
		{} as never,
		(parts.customers ?? {}) as never,
		{} as never,
		(parts.otps ?? {}) as never,
		{} as never,
		{} as never,
		new MongoAuthRateLimitRepository(),
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		new LibphonenumberPhoneCodes(),
	);
}

const reply = { setCookie: () => reply, header: () => reply };
const request = (ip: string) => ({ ip, cookies: {}, headers: {} });

describe.runIf(hasMongoEnv())('sign-in limits: tries sent together get exactly the limit (rs0)', () => {
	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await AuthRateLimitModel.syncIndexes();
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it('judges exactly the limit of forty password sign-ins sent together for one account, by email and by mobile', async () => {
		const id = `cus_${randomUUID()}`;
		const email = `${id}@example.test`;
		const phone = '+919830012345';
		const account = { id, status: 'active', tokenVersion: 0, email, phone, passwordHash: 'account-hash' };
		const tries = 40;
		const allTogether = meetingPoint(tries);
		let judged = 0;
		const controller = () =>
			new StorefrontAuthController(
				authCopy({
					auth: {
						// Every try reaches the hash (the answer takes as long either way); the meeting point holds them until
						// all forty have reserved, so a success clearing the budget cannot let a later one through.
						verifyPassword: async () => {
							await allTogether();
							judged += 1;
							return true;
						},
					},
					customerAuth: {
						findAuthStateByIdentifier: async (value: string) =>
							value === email || value === phone ? account : null,
						recordSuccessfulLogin: async () => undefined,
					},
					customers: { findById: async () => ({ id, email, phone }) },
				}),
				{
					establish: async () => ({
						session: { audience: 'storefront', expiresAt: 'e', absoluteExpiresAt: 'a', userId: id },
					}),
				} as never,
				{ mergeGuestCartForUser: async () => null } as never,
				{} as never,
				{} as never,
				{} as never,
				config as never,
				{} as never,
			);

		const answers = await raceAtOnce(tries, (index) =>
			controller().login(
				PasswordLoginRequest.parse({ identifier: index % 2 === 0 ? email : phone, password: 'right-password' }),
				request(`198.51.100.${index}`) as never,
				reply as never,
			),
		);

		expect(judged).toBe(tries);
		const max = AUTH_RATE_LIMIT_POLICY.storefront_login.identifier?.max ?? 0;
		expect(answers.filter((answer) => answer.ok)).toHaveLength(max);
		const refused = answers.filter((answer) => !answer.ok);
		expect(refused).toHaveLength(tries - max);
		expect(refused.every((answer) => !answer.ok && answer.error instanceof UnauthorizedException)).toBe(true);
	});

	it('tries exactly the limit of thirty code checks sent together for one address', async () => {
		const identifier = `${randomUUID()}@example.test`;
		let tried = 0;
		const controller = () =>
			new StorefrontAuthController(
				authCopy({
					otps: {
						findActive: async () => {
							tried += 1;
							return null;
						},
					},
				}),
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				config as never,
				{} as never,
			);

		const answers = await raceAtOnce(30, (index) =>
			controller().verifyOtp(
				EmailOtpVerifyRequest.parse({ identifier, code: String(100000 + index) }),
				request(`198.51.100.${index}`) as never,
				reply as never,
			),
		);

		expect(answers.every((answer) => !answer.ok && answer.error instanceof UnauthorizedException)).toBe(true);
		expect(tried).toBe(AUTH_RATE_LIMIT_POLICY.otp_verify.identifier?.max ?? 0);
	});

	describe('a share link’s password', () => {
		const code = 'A1b2C3d4E5f6G7h8J9k0';
		function sharing(linkId: string, checked: { count: number }) {
			const link = {
				id: linkId,
				assetId: 'asset_1',
				passwordHash: 'share-hash',
				who: 'anyone',
				stoppedAt: null,
				expiresAt: null,
			};
			const asset = {
				id: 'asset_1',
				slug: 'saree-photo',
				displayName: null,
				trashedAt: null,
				deletedAt: null,
				originalStorageKey: 'media/asset_1/original',
				originalFormat: 'image/jpeg',
				originalByteSize: 1024,
				processing: { state: 'ready' },
			};
			return new MediaSharingService(
				{ findByCodeHash: async () => link, countOpen: async () => undefined } as never,
				{ findById: async () => asset } as never,
				{ createSignedDownloadUrl: async () => 'https://files.example.test/one-time' } as never,
				{
					verifyPassword: async (plain: string) => {
						checked.count += 1;
						return plain === 'the-right-password';
					},
				} as never,
				{} as never,
				authCopy(),
				{} as never,
			);
		}
		const counted = async (linkId: string) =>
			(await AuthRateLimitModel.findOne({ key: `identifier:share_password:${authCopy().hash(linkId)}` }).lean())
				?.count ?? 0;

		it('checks exactly the limit of thirty wrong passwords sent together', async () => {
			const linkId = `share_${randomUUID()}`;
			const checked = { count: 0 };

			const answers = await raceAtOnce(30, (index) =>
				sharing(linkId, checked).open(code, {
					password: `guess-${index}`,
					signedInAdmin: false,
					ip: `203.0.113.${index}`,
				}),
			);

			const max = AUTH_RATE_LIMIT_POLICY.share_password.identifier?.max ?? 0;
			expect(checked.count).toBe(max);
			expect(answers.filter((answer) => answer.ok && answer.value.state === 'password')).toHaveLength(max);
			const refused = answers.filter((answer) => !answer.ok);
			expect(refused).toHaveLength(30 - max);
			expect(
				refused.every(
					(answer) => !answer.ok && answer.error instanceof HttpException && answer.error.getStatus() === 429,
				),
			).toBe(true);
			expect(await counted(linkId)).toBe(max);
		});

		it('gives back only the one try a right password took, so the wrong ones stay counted', async () => {
			const linkId = `share_${randomUUID()}`;
			const checked = { count: 0 };
			for (const index of [1, 2, 3, 4]) {
				await sharing(linkId, checked).open(code, {
					password: `guess-${index}`,
					signedInAdmin: false,
					ip: `203.0.113.${index}`,
				});
			}
			expect(await counted(linkId)).toBe(4);

			const opened = await raceAtOnce(3, (index) =>
				sharing(linkId, checked).open(code, {
					password: 'the-right-password',
					signedInAdmin: false,
					ip: `203.0.113.${50 + index}`,
				}),
			);

			expect(opened.every((answer) => answer.ok && answer.value.state === 'open')).toBe(true);
			expect(await counted(linkId)).toBe(4);
		});
	});

	it('never gives back below nought, and gives nothing back once the window has run out', async () => {
		const store = new MongoAuthRateLimitRepository();
		const key = `identifier:share_password:give-back-${randomUUID()}`;
		const at = new Date();
		const now = at.toISOString();
		await store.take(key, 10, 900, now);

		await raceAtOnce(5, () => store.giveBack(key, now));
		expect((await AuthRateLimitModel.findOne({ key }).lean())?.count).toBe(0);

		for (let index = 0; index < 3; index += 1) await store.take(key, 10, 900, now);
		const afterTheWindow = new Date(at.getTime() + 901 * 1000).toISOString();
		await store.giveBack(key, afterTheWindow);
		expect((await AuthRateLimitModel.findOne({ key }).lean())?.count).toBe(3);
	});
});
