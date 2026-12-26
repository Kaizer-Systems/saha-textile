import { AuthRateLimitModel, OtpChallengeModel, PendingSignupModel } from '@saha-textile/adapters-db-mongo';
import { AUTH_RATE_LIMIT_POLICY } from '@saha-textile/core-domain';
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
	newNetwork,
	newPhone,
	openDatabase,
	refusalOf,
	shopper,
} from './shopper-identity-stack';

// Its own database: other test files run beside this one and empty theirs.
process.env.MONGODB_DB_NAME = 'saha_textile_it_signup_code_limits';

/**
 * What sign-up codes can cost, and how often one can be guessed, on the replica set. Anybody may ask for a sign-up
 * code, and every one of them is paid for, so:
 *
 * - presses sent together on one sign-up send one message, and every other press is answered in words;
 * - a new sign-up (another cookie) gives no new budget: the address, the caller and the shop are counted in one place;
 * - a code is guessed within one budget per address, whatever the sign-up, and a used-up budget opens nothing;
 * - nothing stays counted when nothing was sent.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_signup_limits_it -- pnpm --filter @saha-textile/api exec vitest run test/signup-code-limits-replica-set.test.ts
 */
const ROUNDS = 30;
const PER_ADDRESS = AUTH_RATE_LIMIT_POLICY.otp_request.identifier?.max as number;
const PER_CALLER = AUTH_RATE_LIMIT_POLICY.otp_request.ip?.max as number;
const PER_SHOP = AUTH_RATE_LIMIT_POLICY.signup_code.shop?.max as number;
const TRIES = AUTH_RATE_LIMIT_POLICY.otp_verify.identifier?.max as number;

type Copy = ReturnType<typeof identityCopy>;

// A busy machine's replica set can take half a minute to drop a database or build its indexes.
describe.runIf(hasMongoEnv())('what sign-up codes can cost (rs0)', { timeout: 240_000 }, () => {
	beforeAll(openDatabase, 180_000);
	beforeEach(clearLimits);
	afterAll(closeDatabase, 180_000);

	/** A sign-up of its own, as a browser that sends no cookie gets: started, its code not asked for yet. */
	async function newSignup(copy: Copy, details: { email?: string; phone?: string }, ip?: string) {
		const at = browser(ip);
		// The start is not what these count: the route's own limit is a caller's, checked below.
		const record = await copy.signup.start({
			sessionKey: copy.signup.newSessionKey(),
			origin: 'password',
			marketingOptIn: false,
			...details,
		});
		at.holds(record.sessionKey);
		return at;
	}

	const outcomes = (results: Awaited<ReturnType<typeof raceAtOnce<unknown>>>) =>
		results.map((one) => (one.ok ? 'sent' : refusalOf(one.error))).toSorted();

	it('sends one message for many presses at the same moment, and answers the rest in words', async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			const copy = identityCopy();
			const phone = newPhone();
			const at = await newSignup(copy, { phone });

			const presses = await raceAtOnce(12, () => copy.shop.requestSignupOtp({ field: 'phone' }, at.request));

			expect(copy.sent, `round ${round}`).toHaveLength(1);
			expect(outcomes(presses)).toEqual([...Array.from({ length: 11 }, () => 'otp_just_sent'), 'sent']);
			// One send is counted, once, everywhere; and the one code that was sent works.
			const record = await PendingSignupModel.findOne({ sessionKey: at.signupKey() }).lean();
			expect(record?.phone.sends).toBe(1);
			const state = await copy.shop.verifySignupOtp(
				{ field: 'phone', code: codeSentTo(copy.sent, phone) },
				at.request,
				at.reply,
			);
			expect(state.state.phone.verified).toBe(true);
		}
		expect(await AuthRateLimitModel.countDocuments({ count: { $gt: ROUNDS } })).toBe(0);
	});

	it('sends one number no more than its limit, with a new sign-up, another network and another spelling each time', async () => {
		const phone = newPhone();
		const digits = phone.slice(1);
		const spellings = [
			phone,
			`+${digits.slice(0, 2)} ${digits.slice(2)}`,
			`${digits.slice(0, 7)}-${digits.slice(7)}`,
		];
		const copy = identityCopy();
		const signups = await Promise.all(
			Array.from({ length: 25 }, (_, index) => newSignup(copy, { phone: spellings[index % 3] })),
		);

		const presses = await raceAtOnce(25, (index) =>
			copy.shop.requestSignupOtp({ field: 'phone' }, (signups[index] as (typeof signups)[number]).request),
		);

		expect(copy.sent).toHaveLength(PER_ADDRESS);
		expect(outcomes(presses).filter((outcome) => outcome !== 'sent')).toEqual(
			Array.from({ length: 25 - PER_ADDRESS }, () => 'otp_send_limit_reached'),
		);
		// A sign-in code to that number is one of the same budget: refused like a real send, and not sent.
		await copy.shop.requestOtp({ identifier: phone, purpose: 'login' }, browser().request);
		expect(copy.sent).toHaveLength(PER_ADDRESS);
	});

	it('sends one caller no more than its limit, whatever the numbers, and leaves those numbers their budget', async () => {
		const copy = identityCopy();
		const ip = newNetwork();
		const numbers = Array.from({ length: PER_CALLER + 10 }, () => newPhone());
		const signups = await Promise.all(numbers.map((phone) => newSignup(copy, { phone }, ip)));

		const presses = await raceAtOnce(numbers.length, (index) =>
			copy.shop.requestSignupOtp({ field: 'phone' }, (signups[index] as (typeof signups)[number]).request),
		);

		expect(copy.sent).toHaveLength(PER_CALLER);
		const refused = numbers[presses.findIndex((press) => !press.ok)] as string;
		// The person whose number it is, on their own network, still gets every code of theirs.
		for (let send = 0; send < PER_ADDRESS; send += 1) {
			const own = await newSignup(copy, { phone: refused });
			await copy.shop.requestSignupOtp({ field: 'phone' }, own.request);
		}
		expect(copy.sent).toHaveLength(PER_CALLER + PER_ADDRESS);
	});

	it('stops at the shop’s ceiling when many networks ask together, and still sends a customer their sign-in code', async () => {
		const copy = identityCopy();
		const customer = await shopper();
		const callers = PER_SHOP + 15;
		const signups = await Promise.all(
			Array.from({ length: callers }, () => newSignup(copy, { phone: newPhone() })),
		);

		const presses = await raceAtOnce(callers, (index) =>
			copy.shop.requestSignupOtp({ field: 'phone' }, (signups[index] as (typeof signups)[number]).request),
		);

		expect(copy.sent).toHaveLength(PER_SHOP);
		expect(outcomes(presses).filter((outcome) => outcome !== 'sent')).toEqual(
			Array.from({ length: 15 }, () => 'otp_send_limit_reached'),
		);
		// The ceiling answers alike for an address with an account and one without.
		for (const phone of [customer.phone, newPhone()]) {
			const at = await newSignup(copy, { phone });
			expect(await copy.shop.requestSignupOtp({ field: 'phone' }, at.request).catch(refusalOf)).toBe(
				'otp_send_limit_reached',
			);
		}
		await copy.shop.requestOtp({ identifier: customer.phone, purpose: 'login' }, browser().request);
		await expect.poll(() => copy.sent.at(-1)?.destination).toBe(customer.phone);
	});

	it('limits the guesses at a code per address, whatever the sign-up, and then not even the right one works', async () => {
		const customer = await shopper();
		const copy = identityCopy();
		let guesses = 0;
		while (guesses < TRIES) {
			const at = await newSignup(copy, { phone: customer.phone });
			await copy.shop.requestSignupOtp({ field: 'phone' }, at.request);
			const wrong = codeSentTo(copy.sent, customer.phone) === '000000' ? '111111' : '000000';
			// Each code has five tries of its own; the address has its limit across all of them.
			const tried = await raceAtOnce(5, () =>
				copy.shop.verifySignupOtp({ field: 'phone', code: wrong }, at.request, at.reply),
			);
			expect(outcomes(tried)).toEqual(Array.from({ length: 5 }, () => 'otp_invalid'));
			guesses += 5;
		}

		const at = await newSignup(copy, { phone: customer.phone });
		await copy.shop.requestSignupOtp({ field: 'phone' }, at.request);
		const right = codeSentTo(copy.sent, customer.phone);
		expect(
			await copy.shop.verifySignupOtp({ field: 'phone', code: right }, at.request, at.reply).catch(refusalOf),
		).toBe('otp_invalid');
		expect(await copy.shop.signInFromSignup({ field: 'phone' }, at.request, at.reply).catch(refusalOf)).toBe(
			'signup_incomplete',
		);
		expect(copy.opened).toEqual([]);
	});

	it('gives everything back when nothing was sent, says so, and the next press sends', async () => {
		let stopped = true;
		const copy = identityCopy({ delivery: () => (stopped ? 'suppressed_use_disabled' : 'sent') });
		const at = await newSignup(copy, { email: newEmail('new') });

		expect(await copy.shop.requestSignupOtp({ field: 'email' }, at.request).catch(refusalOf)).toBe('otp_not_sent');

		expect(await AuthRateLimitModel.countDocuments({ count: { $gt: 0 } })).toBe(0);
		const record = await PendingSignupModel.findOne({ sessionKey: at.signupKey() }).lean();
		expect(record?.email).toMatchObject({ sends: 0, lastSentAt: null });
		stopped = false;
		const state = await copy.shop.requestSignupOtp({ field: 'email' }, at.request);
		expect(state.email.codeSent).toBe(true);
		expect(copy.sent).toHaveLength(1);
	});

	it('limits how many sign-ups one caller starts', async () => {
		const copy = identityCopy();
		const at = browser();
		const starts = AUTH_RATE_LIMIT_POLICY.storefront_register.ip?.max as number;

		const presses = await raceAtOnce(starts + 5, () =>
			copy.shop.startSignup({ marketingOptIn: false, email: newEmail('new') }, at.request, at.reply),
		);

		expect(outcomes(presses).filter((outcome) => outcome !== 'sent')).toEqual(
			Array.from({ length: 5 }, () => '429'),
		);
	});

	it('leaves one active code, and refuses nobody, when two are asked for at the same moment', async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			const copy = identityCopy();
			const email = newEmail('twice');

			const asked = await raceAtOnce(4, () =>
				copy.auth.issueOtp({ identifier: email, purpose: 'login', channel: 'email', userId: 'cus_1' }),
			);

			expect(asked.map((one) => (one.ok ? one.value : one.error))).toEqual(['sent', 'sent', 'sent', 'sent']);
			expect(
				await OtpChallengeModel.countDocuments({ identifier: copy.auth.hash(email), consumedAt: null }),
			).toBe(1);
		}
	});
});
