import { CustomerModel, PendingSignupModel } from '@saha-textile/adapters-db-mongo';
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
process.env.MONGODB_DB_NAME = 'saha_textile_it_signup_two_tabs';

/**
 * One browser, two tabs, one sign-up, on the replica set.
 *
 * Both tabs hold the same cookie, and a tab opened before the other one began knows nothing of its sign-up: its first
 * Verify is `signup/start` again. It goes on with the open one, so an address proved in one tab stays proved and the wait
 * for the next code goes on, while another address is always a new proof. The tabs press at the same moment for 30
 * rounds on real timing.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_two_tabs_it -- pnpm --filter @saha-textile/api exec vitest run test/signup-two-tabs-replica-set.test.ts
 */
const ROUNDS = 30;

// A busy machine's replica set can take half a minute to drop a database or build its indexes.
describe.runIf(hasMongoEnv())('a second tab goes on with the open sign-up (rs0)', { timeout: 240_000 }, () => {
	beforeAll(openDatabase, 180_000);
	beforeEach(clearLimits);
	afterAll(closeDatabase, 180_000);

	const start = { marketingOptIn: false } as const;
	const accept = { termsAccepted: true, offers: false, password: 'a long enough passphrase 47' } as const;
	const recordOf = (key: string | null) => PendingSignupModel.findOne({ sessionKey: key }).lean();

	/** The first tab, its email and phone typed and the code of the email asked for. */
	async function firstTab() {
		const copy = identityCopy();
		const at = browser();
		const email = newEmail('shopper');
		const phone = newPhone();
		await copy.shop.startSignup({ ...start, email, phone }, at.request, at.reply);
		const sent = await copy.shop.requestSignupOtp({ field: 'email' }, at.request);
		const prove = (field: 'email' | 'phone') =>
			copy.shop.verifySignupOtp(
				{ field, code: codeSentTo(copy.sent, field === 'email' ? email : phone) },
				at.request,
				at.reply,
			);
		return { ...copy, at, email, phone, wait: sent.email.resendAvailableAt, prove };
	}

	it('keeps the wait for the next code, and then the proof, and sends no second code', async () => {
		const tab = await firstTab();
		const same = { ...start, email: tab.email.toUpperCase(), phone: tab.phone };

		const waiting = await tab.shop.startSignup(same, tab.at.request, tab.at.reply);
		expect(tab.wait).toEqual(expect.any(String));
		expect(waiting.email).toMatchObject({ codeSent: true, resendAvailableAt: tab.wait, sendsRemaining: 4 });
		expect(await tab.shop.requestSignupOtp({ field: 'email' }, tab.at.request).catch(refusalOf)).toBe(
			'otp_just_sent',
		);

		await tab.prove('email');
		const proved = await tab.shop.startSignup(same, tab.at.request, tab.at.reply);
		expect(proved.email).toMatchObject({ value: tab.email, verified: true });
		expect((await tab.shop.requestSignupOtp({ field: 'email' }, tab.at.request)).email.verified).toBe(true);
		// Verify pressed again on the same address, in a tab that had not heard of the proof.
		const again = await tab.shop.updateSignupField({ field: 'email', value: tab.email }, tab.at.request);
		expect(again.email.verified).toBe(true);
		expect(tab.sent).toHaveLength(1);
	});

	it('asks for the proof of a changed address alone', async () => {
		const tab = await firstTab();
		await tab.prove('email');
		await tab.shop.requestSignupOtp({ field: 'phone' }, tab.at.request);
		await tab.prove('phone');
		const other = newEmail('other');

		const state = await tab.shop.startSignup({ ...start, email: other }, tab.at.request, tab.at.reply);

		expect(state).toMatchObject({
			email: { value: other, verified: false },
			phone: { value: tab.phone, verified: true },
			complete: false,
		});
	});

	it('needs a name to finish, and takes the one typed after both were verified', async () => {
		const tab = await firstTab();
		await tab.prove('email');
		await tab.shop.requestSignupOtp({ field: 'phone' }, tab.at.request);
		await tab.prove('phone');

		expect(await tab.shop.finaliseSignup(accept, tab.at.request, tab.at.reply).catch(refusalOf)).toBe(
			'signup_name_needed',
		);
		expect(await CustomerModel.countDocuments({ email: tab.email })).toBe(0);

		await tab.shop.finaliseSignup({ ...accept, displayName: 'Asha Sen' }, tab.at.request, tab.at.reply);
		expect(await CustomerModel.findOne({ email: tab.email }).lean()).toMatchObject({ displayName: 'Asha Sen' });
	});

	it('gives two tabs that begin at the same moment one record, and sends its code once', async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			const copy = identityCopy();
			const at = browser();
			// The cookie of a sign-up that ended: both tabs still hold it.
			at.holds(copy.signup.newSessionKey());
			const email = newEmail('shopper');

			const tabs = await raceAtOnce(2, async () => {
				await copy.shop.startSignup({ ...start, email }, at.request, at.reply);
				return copy.shop.requestSignupOtp({ field: 'email' }, at.request);
			});

			expect(await PendingSignupModel.countDocuments({ sessionKey: at.signupKey() }), `round ${round}`).toBe(1);
			expect(copy.sent, `round ${round}`).toHaveLength(1);
			for (const tab of tabs) if (!tab.ok) expect(refusalOf(tab.error)).toBe('otp_just_sent');
			expect((await recordOf(at.signupKey()))?.email).toMatchObject({ value: email, sends: 1 });
		}
	});

	it('never loses a proof to a tab that names the same address while the code is checked', async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			const tab = await firstTab();

			const presses = await raceAtOnce(3, async (index) => {
				if (index === 0) return tab.prove('email');
				if (index === 1)
					return tab.shop.startSignup({ ...start, email: tab.email }, tab.at.request, tab.at.reply);
				return tab.shop.updateSignupField({ field: 'email', value: tab.email }, tab.at.request);
			});

			expect(
				presses.map((press) => press.ok),
				`round ${round}`,
			).toEqual([true, true, true]);
			expect((await recordOf(tab.at.signupKey()))?.email, `round ${round}`).toMatchObject({
				value: tab.email,
				verified: true,
				sends: 1,
			});
		}
	});

	it('never carries a proof to the address another tab names while the code is checked', async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			const victim = await shopper();
			const tab = await firstTab();
			await tab.shop.requestSignupOtp({ field: 'phone' }, tab.at.request);
			await tab.prove('phone');

			await raceAtOnce(2, async (index) =>
				index === 0
					? tab.prove('email')
					: tab.shop.startSignup({ ...start, email: victim.email }, tab.at.request, tab.at.reply),
			);

			expect(await recordOf(tab.at.signupKey()), `round ${round}`).toMatchObject({
				email: { value: victim.email, verified: false },
				phone: { value: tab.phone, verified: true },
			});
			expect(
				await tab.shop.signInFromSignup({ field: 'email' }, tab.at.request, tab.at.reply).catch(refusalOf),
			).toBe('signup_incomplete');
			expect(tab.opened).toEqual([]);
		}
	});

	it('leaves nothing proved behind when a tab begins while Sign Up is pressed in the other', async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			const tab = await firstTab();
			await tab.prove('email');
			await tab.shop.requestSignupOtp({ field: 'phone' }, tab.at.request);
			await tab.prove('phone');
			const key = tab.at.signupKey();

			const [signUp] = await raceAtOnce(2, async (index) =>
				index === 0
					? tab.shop.finaliseSignup({ ...accept, displayName: 'Asha Sen' }, tab.at.request, tab.at.reply)
					: tab.shop.startSignup({ ...start, email: tab.email }, tab.at.request, tab.at.reply),
			);

			expect(signUp?.ok, `round ${round}`).toBe(true);
			expect(await CustomerModel.countDocuments({ email: tab.email }), `round ${round}`).toBe(1);
			const left = await recordOf(key);
			if (left)
				expect(left, `round ${round}`).toMatchObject({ email: { verified: false }, phone: { value: null } });
		}
	});
});
