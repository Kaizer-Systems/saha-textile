import { AuthRateLimitModel, CustomerModel } from '@saha-textile/adapters-db-mongo';
import { FinaliseSignupRequest, PasswordLoginRequest } from '@saha-textile/contracts';
import { AUTH_RATE_LIMIT_POLICY } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import {
	browser,
	clearLimits,
	closeDatabase,
	codeSentTo,
	hasMongoEnv,
	identityCopy,
	newEmail,
	openDatabase,
	refusalOf,
	shopper,
} from './shopper-identity-stack';

// Its own database: other test files run beside this one and empty theirs.
process.env.MONGODB_DB_NAME = 'saha_textile_it_phone_as_read';

/**
 * A phone is the number read from what somebody typed (2 Jan 2027), on the replica set:
 *
 * - somebody who registers with their number as it is written at home signs in with the same typed number, by password
 *   and by code, whatever the country, and with the number itself too;
 * - the same number registered twice at the same moment in two spellings makes one account;
 * - tries, codes and reset links are counted by the number, so a second spelling gives no more of them;
 * - an account saved earlier as it was typed is found and left as it is, and where both spellings have an account the
 *   one saved as read is opened.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_phone_as_read_it -- pnpm --filter @saha-textile/api exec vitest run test/phone-as-read-replica-set.test.ts
 */
const PASSWORD = 'a-long-enough-passphrase';
const LIMITS = {
	tries: AUTH_RATE_LIMIT_POLICY.storefront_login.identifier?.max as number,
	codes: AUTH_RATE_LIMIT_POLICY.otp_request.identifier?.max as number,
	checks: AUTH_RATE_LIMIT_POLICY.otp_verify.identifier?.max as number,
	resets: AUTH_RATE_LIMIT_POLICY.password_reset.identifier?.max as number,
};

/** What a request for a code or a link is answered with, whoever asks. */
const ACCEPTED = { message: 'If the details are correct, we have sent you an email.' };

type Copy = ReturnType<typeof identityCopy>;

const sixDigits = () => String(Math.floor(Math.random() * 1e6)).padStart(6, '0');

/** An Indian mobile as the sign-in form may send it; the first is the one all of them are read as. */
const indian = () => {
	const number = `9831${sixDigits()}`;
	return [`+91${number}`, `0${number}`, number] as const;
};

/** A British mobile as it is read, and with the 0 that is only dialled at home. */
const british = () => {
	const number = `7701${sixDigits()}`;
	return [`+44${number}`, `+440${number}`] as const;
};

// A busy machine's replica set can take half a minute to drop a database or build its indexes.
describe.runIf(hasMongoEnv())('a phone is the number read from it (rs0)', { timeout: 240_000 }, () => {
	beforeAll(openDatabase, 180_000);
	beforeEach(clearLimits);
	afterAll(closeDatabase, 180_000);

	const login = (copy: Copy, identifier: string, password = PASSWORD) => {
		const at = browser();
		return copy.shop.login(PasswordLoginRequest.parse({ identifier, password }), at.request, at.reply);
	};

	/** An account with a password, saved with this phone whatever its spelling. */
	const holder = async (copy: Copy, phone: string) => {
		const account = await shopper({ phone });
		await copy.customerAuth.setPasswordHash(account.id, `plain:${PASSWORD}`);
		return account;
	};

	/** A sign-up with a number as it was typed, both codes entered: only Sign Up is left to press. */
	const ready = async (copy: Copy, phone: string) => {
		const at = browser();
		const { phone: read, email } = await copy.shop.startSignup(
			{ email: newEmail('registers'), phone, marketingOptIn: false },
			at.request,
			at.reply,
		);
		for (const [field, value] of Object.entries({ email: email.value, phone: read.value }) as [
			'email' | 'phone',
			string,
		][]) {
			await copy.shop.requestSignupOtp({ field }, at.request);
			const code = codeSentTo(copy.sent, value);
			await copy.shop.verifySignupOtp({ field, code }, at.request, at.reply);
		}
		return at;
	};
	const signUp = async (copy: Copy, at: ReturnType<typeof browser>) => {
		const form = { displayName: 'Ananya Das', password: PASSWORD, termsAccepted: true };
		return (await copy.shop.finaliseSignup(FinaliseSignupRequest.parse(form), at.request, at.reply)).user;
	};

	/** Signs in with a code sent to the number as it is typed; the account opened. */
	const signInByCode = async (copy: Copy, identifier: string, sentTo: string) => {
		const at = browser();
		copy.sent.length = 0;
		await copy.shop.requestOtp({ identifier, purpose: 'login' }, at.request);
		await vi.waitFor(() => expect(copy.sent).toHaveLength(1), { timeout: 20_000 });
		const { user } = await copy.shop.verifyOtp(
			{ identifier, code: codeSentTo(copy.sent, sentTo) },
			at.request,
			at.reply,
		);
		return user.id;
	};

	it.each([
		['the UK, with its 0', '+4407700900123', '+447700900123'],
		['Italy', '+393123456789', '+393123456789'],
		['Italy, a landline that keeps its 0', '+390669821234', '+390669821234'],
		['India', '9830012345', '+919830012345'],
		['Germany, with its 0', '+49015123456789', '+4915123456789'],
		['Côte d’Ivoire, whose 0 belongs to the number', '+2250712345678', '+2250712345678'],
	])('registers and signs in with the same typed number: %s', async (_country, typed, number) => {
		const copy = identityCopy();

		const customer = await signUp(copy, await ready(copy, typed));

		expect(customer).toMatchObject({ phone: number, phoneVerified: true });
		for (const spelling of new Set([typed, number])) {
			expect((await login(copy, spelling)).user.id, `password, ${spelling}`).toBe(customer.id);
			expect(await signInByCode(copy, spelling, number), `code, ${spelling}`).toBe(customer.id);
		}
	});

	it('makes one account of one number signed up twice at the same moment in two spellings', async () => {
		const copy = identityCopy();
		const [read, typed] = british();
		const both = [await ready(copy, read), await ready(copy, typed)] as const;

		const answers = await raceAtOnce(2, (index) => signUp(copy, both[index] as (typeof both)[number]));

		expect(answers.map((answer) => (answer.ok ? 'made' : refusalOf(answer.error))).toSorted()).toEqual([
			'made',
			'signup_identifier_taken',
		]);
		const made = await CustomerModel.find({ phone: { $in: [read, typed] } }).lean();
		expect(made.map((account) => account.phone)).toEqual([read]);
	});

	it('gives the three spellings of one number the sign-in tries of one, with an account and without', async () => {
		const copy = identityCopy();
		const spendOn = async (names: readonly string[]) => {
			await clearLimits();
			const answers = await raceAtOnce(LIMITS.tries * 3, (index) =>
				login(copy, names[index % 3] as string, 'a-wrong-passphrase'),
			);
			expect(answers.every((answer) => !answer.ok && refusalOf(answer.error) === '401')).toBe(true);
			const counted = await AuthRateLimitModel.find({ key: /^identifier:storefront_login:/ }).lean();
			expect(counted.map((row) => row.count)).toEqual([LIMITS.tries]);
		};
		await spendOn(indian());

		const held = indian();
		await holder(copy, held[0]);
		for (const spelling of held) await login(copy, spelling);
		await spendOn(held);
		// The budget is spent for every spelling: the right password is refused as a wrong one is.
		for (const spelling of held)
			expect(await login(copy, spelling).then(() => 'in', refusalOf), spelling).toBe('401');
	});

	it('sends the three spellings of one number the codes and the reset links of one', async () => {
		const copy = identityCopy();
		const spellings = indian();
		await shopper({ phone: spellings[0] });

		const codes = { identifier: '', purpose: 'login' } as const;
		for (let round = 0; round < LIMITS.codes; round += 1)
			for (const identifier of spellings)
				expect(await copy.shop.requestOtp({ ...codes, identifier }, browser().request)).toEqual(ACCEPTED);
		await vi.waitFor(() => expect(copy.sent).toHaveLength(LIMITS.codes), { timeout: 60_000 });

		copy.sent.length = 0;
		for (let round = 0; round < LIMITS.resets; round += 1)
			for (const identifier of spellings)
				expect(await copy.shop.forgotPassword({ identifier }, browser().request)).toEqual(ACCEPTED);
		await vi.waitFor(() => expect(copy.sent).toHaveLength(LIMITS.resets), { timeout: 60_000 });

		const counted = await AuthRateLimitModel.find({ key: /^identifier:(otp_request|password_reset):/ }).lean();
		expect(counted).toHaveLength(2);
	});

	it('gives the three spellings of one number the code tries of one', async () => {
		const copy = identityCopy();
		const spellings = indian();
		await shopper({ phone: spellings[0] });
		await raceAtOnce(LIMITS.checks * 3, (index) => {
			const at = browser();
			return copy.shop.verifyOtp({ identifier: spellings[index % 3], code: '000000' }, at.request, at.reply);
		});
		const counted = await AuthRateLimitModel.find({ key: /^identifier:otp_verify:/ }).lean();
		expect(counted.map((row) => row.count)).toEqual([LIMITS.checks]);
	});

	it('finds an account saved earlier as it was typed, and leaves it as it is', async () => {
		const copy = identityCopy();
		const [, typed] = british();
		const old = await holder(copy, typed);

		expect((await login(copy, typed)).user.id).toBe(old.id);
		expect(await signInByCode(copy, typed, typed)).toBe(old.id);

		expect((await CustomerModel.findById(old.id).lean())?.phone).toBe(typed);
	});

	it('opens the account saved as read when both spellings have one', async () => {
		const copy = identityCopy();
		const [read, typed] = british();
		// The unique index compares the texts, so it let both in.
		const old = await holder(copy, typed);
		const proper = await holder(copy, read);

		for (const spelling of [read, typed]) {
			expect((await login(copy, spelling)).user.id).toBe(proper.id);
			expect(await signInByCode(copy, spelling, read)).toBe(proper.id);
		}
		expect((await CustomerModel.findById(old.id).lean())?.phone).toBe(typed);
	});

	it('answers a number with no account as it answers one with, by every spelling', async () => {
		const copy = identityCopy();
		const held = british();
		await shopper({ phone: held[0] });
		// The last one can't be read as a number.
		for (const identifier of [...held, ...british(), `+999${sixDigits()}`]) {
			expect(await login(copy, identifier, 'a-wrong-passphrase').catch(refusalOf)).toBe('401');
			expect(await copy.shop.requestOtp({ identifier, purpose: 'login' }, browser().request)).toEqual(ACCEPTED);
			expect(await copy.shop.forgotPassword({ identifier }, browser().request)).toEqual(ACCEPTED);
		}
	});
});
