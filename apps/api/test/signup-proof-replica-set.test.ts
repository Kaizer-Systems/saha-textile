import { AsyncLocalStorage } from 'node:async_hooks';

import { CustomerModel, MongoPendingSignupRepository, PendingSignupModel } from '@saha-textile/adapters-db-mongo';
import type { PendingSignup, PendingSignupFieldName, ProvenSignupValues } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import {
	browser,
	clearLimits,
	closeDatabase,
	codeSentTo,
	hasMongoEnv,
	identityCopy,
	newEmail,
	newPhone,
	openDatabase,
	refusalOf,
	shopper,
} from './shopper-identity-stack';

// Its own database: other test files run beside this one and empty theirs.
process.env.MONGODB_DB_NAME = 'saha_textile_it_signup_proof';

/**
 * A sign-up code proves the address it was sent to and nothing else, on the replica set.
 *
 * One browser sends two ordinary requests at the same moment: "this is my code" and "my email is another one". The
 * code must never make the other address count as proved: a proved address opens the account it belongs to
 * (`signup/sign-in-existing`) and becomes a verified address of a new account (`signup/finalise`). Each race runs 30
 * times on real timing, and once with the other request put exactly between the check and the write.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_signup_proof_it -- pnpm --filter @saha-textile/api exec vitest run test/signup-proof-replica-set.test.ts
 */
const ROUNDS = 30;

/** Taken before any step runs: another request's save, never part of the step it lands in. */
const elsewhere = AsyncLocalStorage.snapshot();

/** Runs another request once, between what a request read and the write that rests on it. */
class InterruptedSignups extends MongoPendingSignupRepository {
	before: { markVerified?: () => Promise<unknown>; consume?: () => Promise<unknown> } = {};

	override async markVerified(
		id: string,
		field: PendingSignupFieldName,
		provenValue: string,
		expiresAt: string,
	): Promise<PendingSignup | null> {
		await this.once('markVerified');
		return super.markVerified(id, field, provenValue, expiresAt);
	}

	override async consume(id: string, proven: ProvenSignupValues): Promise<PendingSignup | null> {
		await this.once('consume');
		return super.consume(id, proven);
	}

	/** Once: a step that runs again finds the other request's save done. */
	private async once(at: 'markVerified' | 'consume'): Promise<void> {
		const other = this.before[at];
		this.before[at] = undefined;
		if (other) await elsewhere(other);
	}
}

// A busy machine's replica set can take half a minute to drop a database or build its indexes.
describe.runIf(hasMongoEnv())(
	'a sign-up code proves only the address it was sent to (rs0)',
	{ timeout: 240_000 },
	() => {
		beforeAll(openDatabase, 180_000);
		beforeEach(clearLimits);
		afterAll(closeDatabase, 180_000);

		const start = { marketingOptIn: false } as const;
		const accept = {
			displayName: 'Asha Sen',
			termsAccepted: true,
			offers: false,
			password: 'a long enough passphrase 47',
		} as const;

		/** A stranger with a sign-up in hand for their own email, its code asked for and read from their own mailbox. */
		async function strangerWithCode(pending?: MongoPendingSignupRepository) {
			const copy = identityCopy({ pending });
			const at = browser();
			const own = newEmail('stranger');
			await copy.shop.startSignup({ ...start, email: own }, at.request, at.reply);
			await copy.shop.requestSignupOtp({ field: 'email' }, at.request);
			return { ...copy, at, own, code: codeSentTo(copy.sent, own) };
		}

		/** The same, with both fields already proved: ready to press Sign Up. */
		async function strangerReady(pending?: MongoPendingSignupRepository) {
			const copy = identityCopy({ pending });
			const at = browser();
			const email = newEmail('stranger');
			const phone = newPhone();
			await copy.shop.startSignup({ ...start, email, phone }, at.request, at.reply);
			for (const [field, value] of [
				['email', email],
				['phone', phone],
			] as const) {
				await copy.shop.requestSignupOtp({ field }, at.request);
				await copy.shop.verifySignupOtp({ field, code: codeSentTo(copy.sent, value) }, at.request, at.reply);
			}
			return { ...copy, at, email, phone };
		}

		const recordOf = (key: string | null) => PendingSignupModel.findOne({ sessionKey: key }).lean();

		it('never opens another person’s account when the email is changed while its code is checked', async () => {
			for (let round = 0; round < ROUNDS; round += 1) {
				const victim = await shopper();
				const s = await strangerWithCode();

				await raceAtOnce(2, async (index) =>
					index === 0
						? s.shop.verifySignupOtp({ field: 'email', code: s.code }, s.at.request, s.at.reply)
						: s.shop.updateSignupField({ field: 'email', value: victim.email }, s.at.request),
				);

				const record = await recordOf(s.at.signupKey());
				if (record?.email.value === victim.email) expect(record.email.verified).toBe(false);
				await expect(
					s.shop.signInFromSignup({ field: 'email' }, s.at.request, s.at.reply),
					`round ${round}`,
				).rejects.toThrow();
				expect(s.opened).toEqual([]);
			}
		});

		it('refuses the code in words when the change lands between its check and the write', async () => {
			const victim = await shopper();
			const pending = new InterruptedSignups();
			const s = await strangerWithCode(pending);
			pending.before.markVerified = () =>
				s.shop.updateSignupField({ field: 'email', value: victim.email }, s.at.request);

			const answer = await s.shop
				.verifySignupOtp({ field: 'email', code: s.code }, s.at.request, s.at.reply)
				.catch(refusalOf);

			expect(answer).toBe('otp_invalid');
			expect((await recordOf(s.at.signupKey()))?.email).toMatchObject({ value: victim.email, verified: false });
			expect(await s.shop.signInFromSignup({ field: 'email' }, s.at.request, s.at.reply).catch(refusalOf)).toBe(
				'signup_incomplete',
			);
			expect(s.opened).toEqual([]);
		});

		it('opens only the account of the address that was spent, also when it changes before the spend', async () => {
			const own = await shopper();
			const victim = await shopper();
			const pending = new InterruptedSignups();
			const copy = identityCopy({ pending });
			const at = browser();
			await copy.shop.startSignup({ ...start, email: own.email }, at.request, at.reply);
			await copy.shop.requestSignupOtp({ field: 'email' }, at.request);
			await copy.shop.verifySignupOtp(
				{ field: 'email', code: codeSentTo(copy.sent, own.email) },
				at.request,
				at.reply,
			);

			pending.before.consume = () =>
				copy.shop.updateSignupField({ field: 'email', value: victim.email }, at.request);
			expect(await copy.shop.signInFromSignup({ field: 'email' }, at.request, at.reply).catch(refusalOf)).toBe(
				'signup_incomplete',
			);
			expect(copy.opened).toEqual([]);

			// Their own address, proved again, opens their own account and nothing else.
			await copy.shop.updateSignupField({ field: 'email', value: own.email }, at.request);
			await copy.shop.requestSignupOtp({ field: 'email' }, at.request).catch(refusalOf);
			await PendingSignupModel.updateOne({ sessionKey: at.signupKey() }, { $set: { 'email.lastSentAt': null } });
			await copy.shop.requestSignupOtp({ field: 'email' }, at.request);
			await copy.shop.verifySignupOtp(
				{ field: 'email', code: codeSentTo(copy.sent, own.email) },
				at.request,
				at.reply,
			);
			await copy.shop.signInFromSignup({ field: 'email' }, at.request, at.reply);
			expect(copy.opened).toEqual([own.id]);
		});

		it('never makes an account with an address or number nobody proved when it is changed while Sign Up is pressed', async () => {
			for (let round = 0; round < ROUNDS; round += 1) {
				const s = await strangerReady();
				const field = round % 2 === 0 ? 'email' : 'phone';
				const foreign = field === 'email' ? newEmail('somebody') : newPhone();

				await raceAtOnce(2, async (index) =>
					index === 0
						? s.shop.finaliseSignup(accept, s.at.request, s.at.reply)
						: s.shop.updateSignupField({ field, value: foreign }, s.at.request),
				);

				expect(await CustomerModel.countDocuments({ [field]: foreign }), `round ${round}`).toBe(0);
				const made = await CustomerModel.find({ $or: [{ email: s.email }, { phone: s.phone }] }).lean();
				expect(made.length).toBeLessThanOrEqual(1);
				for (const account of made) expect(account).toMatchObject({ email: s.email, phone: s.phone });
				expect(s.opened).toHaveLength(made.length);
			}
		});

		it('keeps the sign-up when a value changes between the check and Sign Up, and asks for the new one’s code', async () => {
			const pending = new InterruptedSignups();
			const s = await strangerReady(pending);
			const foreign = newEmail('somebody');
			pending.before.consume = () => s.shop.updateSignupField({ field: 'email', value: foreign }, s.at.request);

			const answer = await s.shop.finaliseSignup(accept, s.at.request, s.at.reply).catch(refusalOf);

			expect(answer).toBe('signup_incomplete');
			expect(await CustomerModel.countDocuments({ $or: [{ email: foreign }, { phone: s.phone }] })).toBe(0);
			expect(await recordOf(s.at.signupKey())).toMatchObject({
				email: { value: foreign, verified: false },
				phone: { value: s.phone, verified: true },
			});
		});

		it('makes one account when Sign Up is pressed twice at once, in every round', async () => {
			for (let round = 0; round < ROUNDS; round += 1) {
				const s = await strangerReady();

				const presses = await raceAtOnce(2, () => s.shop.finaliseSignup(accept, s.at.request, s.at.reply));

				expect(presses.filter((press) => press.ok)).toHaveLength(1);
				const refused = presses.find((press) => !press.ok);
				expect(['signup_expired', 'signup_identifier_taken']).toContain(
					refusalOf(refused && !refused.ok ? refused.error : null),
				);
				expect(await CustomerModel.countDocuments({ email: s.email })).toBe(1);
			}
		});

		it('a stranger who only types another person’s details neither opens nor claims that account', async () => {
			const victim = await shopper();
			const copy = identityCopy();
			const at = browser();
			await copy.shop.startSignup({ ...start, email: victim.email, phone: victim.phone }, at.request, at.reply);
			await copy.shop.requestSignupOtp({ field: 'email' }, at.request);
			await copy.shop.requestSignupOtp({ field: 'phone' }, at.request);

			// The codes went to the shopper. Wrong ones prove nothing, and nothing says that the address has an account.
			for (const field of ['email', 'phone'] as const) {
				const right = codeSentTo(copy.sent, victim[field]);
				const wrong = right === '000000' ? '111111' : '000000';
				expect(
					await copy.shop.verifySignupOtp({ field, code: wrong }, at.request, at.reply).catch(refusalOf),
				).toBe('otp_invalid');
				expect(await copy.shop.signInFromSignup({ field }, at.request, at.reply).catch(refusalOf)).toBe(
					'signup_incomplete',
				);
			}
			expect(await copy.shop.finaliseSignup(accept, at.request, at.reply).catch(refusalOf)).toBe(
				'signup_incomplete',
			);

			expect(copy.opened).toEqual([]);
			expect(await CustomerModel.countDocuments({ email: victim.email })).toBe(1);
			expect(await CustomerModel.findById(victim.id).lean()).toMatchObject({
				email: victim.email,
				phone: victim.phone,
				tokenVersion: 0,
			});
		});
	},
);
