import { AuditLogModel, CustomerModel, PendingContactChangeModel } from '@saha-textile/adapters-db-mongo';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import {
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
process.env.MONGODB_DB_NAME = 'saha_textile_it_contact_change';

/**
 * A shopper's own change of email or mobile, on the replica set. Whoever holds the address on an account can open the
 * account, so:
 *
 * - the account only ever takes the address whose code was typed, however many changes are started at that moment;
 * - of several confirmations one is saved, with one audit row;
 * - links already sent, or being sent at that moment, to the address it had before open and change nothing afterwards;
 * - presses for another code sent together send one.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_contact_change_it -- pnpm --filter @saha-textile/api exec vitest run test/contact-change-replica-set.test.ts
 */
const ROUNDS = 30;
const PASSWORD = 'the-shopper’s-own-passphrase';
const NEW_PASSWORD = 'a-passphrase-from-the-old-mailbox';
/** These shoppers are signed in nowhere else (`whole-sign-in-replica-set` signs other devices out). */
const noOtherDevices = async () => 0;

describe.runIf(hasMongoEnv())('a shopper’s change of email or mobile (rs0)', { timeout: 240_000 }, () => {
	beforeAll(openDatabase, 180_000);
	beforeEach(clearLimits);
	afterAll(closeDatabase, 180_000);

	async function signedInShopper(copy: ReturnType<typeof identityCopy>, over: Record<string, unknown> = {}) {
		const person = await shopper(over);
		await copy.customerAuth.setPasswordHash(person.id, `plain:${PASSWORD}`);
		const ip = newNetwork();
		return {
			...person,
			ip,
			start: (field: 'email' | 'phone', rawValue: string) =>
				copy.contact.start({ customerId: person.id, field, rawValue, proof: { password: PASSWORD }, ip }),
			account: () =>
				CustomerModel.findById(person.id).lean<{
					email: string;
					phone: string;
					emailVerified: boolean;
					phoneVerified: boolean;
				}>(),
		};
	}

	const linkTokens = (copy: ReturnType<typeof identityCopy>, templateKey: string): string[] =>
		copy.sent.filter((one) => one.templateKey === templateKey).map((one) => String(one.variables?.token));

	it('never saves an address nobody proved: confirming one while starting another', async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			await clearLimits();
			const copy = identityCopy();
			const me = await signedInShopper(copy);
			const field = round % 2 === 0 ? 'email' : 'phone';
			const make = () => (field === 'email' ? newEmail('mine') : newPhone());
			const [mine, somebodyElses] = [make(), make()];
			await me.start(field, mine);
			const code = codeSentTo(copy.sent, mine);

			const [confirmed] = await raceAtOnce(2, (index): Promise<unknown> =>
				index === 0 ? copy.contact.confirm(me.id, code, me.ip, noOtherDevices) : me.start(field, somebodyElses),
			);

			const account = await me.account();
			expect(account?.[field], `round ${round}`).toBe(confirmed?.ok ? mine : me[field]);
			if (confirmed && !confirmed.ok) expect(refusalOf(confirmed.error)).toBe('contact_change_expired');
			// Whichever came first, the other address waits for a code of its own.
			expect(await PendingContactChangeModel.countDocuments({ newValue: mine })).toBe(0);
			expect(await CustomerModel.countDocuments({ [field]: somebodyElses })).toBe(0);
		}
	});

	it('saves a change once, however many times it is confirmed at that moment', async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			await clearLimits();
			const copy = identityCopy();
			const me = await signedInShopper(copy);
			const mine = newEmail('mine');
			await me.start('email', mine);
			const code = codeSentTo(copy.sent, mine);

			const results = await raceAtOnce(4, () => copy.contact.confirm(me.id, code, me.ip, noOtherDevices));

			expect(
				results.filter((one) => one.ok),
				`round ${round}`,
			).toHaveLength(1);
			for (const one of results)
				if (!one.ok) expect(['otp_invalid', 'contact_change_expired']).toContain(refusalOf(one.error));
			expect((await me.account())?.email).toBe(mine);
			expect(await AuditLogModel.countDocuments({ entityId: me.id })).toBe(1);
		}
	});

	it('leaves the old mailbox nothing: neither an older link, nor one opened or asked for at that moment', async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			await clearLimits();
			const copy = identityCopy();
			const mistyped = newEmail('mistyped');
			const me = await signedInShopper(copy, { email: mistyped, emailVerified: false });
			await copy.auth.issueEmailVerification(me.id, mistyped);
			await copy.auth.issueEmailVerification(me.id, mistyped);
			await copy.auth.queuePasswordReset(mistyped);
			await vi.waitFor(() => expect(linkTokens(copy, 'password_reset')).toHaveLength(1), 30_000);
			const [opened, kept] = linkTokens(copy, 'verify_email') as [string, string];
			const right = newEmail('right');
			await me.start('email', right);

			const [confirmed] = await raceAtOnce(3, async (index): Promise<unknown> => {
				if (index === 0)
					return copy.contact.confirm(me.id, codeSentTo(copy.sent, right), me.ip, noOtherDevices);
				if (index === 1) return copy.auth.completeEmailVerification(opened);
				return copy.auth.queuePasswordReset(mistyped);
			});
			expect(confirmed?.ok, `round ${round}`).toBe(true);

			expect(await copy.auth.completeEmailVerification(kept)).not.toBe('verified');
			for (const token of linkTokens(copy, 'password_reset')) {
				expect(await copy.auth.completePasswordReset(token, NEW_PASSWORD, 'storefront')).toBeNull();
			}
			expect(await me.account()).toMatchObject({ email: right, emailVerified: true });
			const state = await copy.customerAuth.findAuthStateById(me.id);
			expect(state?.passwordHash).toBe(`plain:${PASSWORD}`);
		}
	});

	it('refuses a reset link that was made for the old address after the change was saved', async () => {
		const copy = identityCopy();
		const me = await signedInShopper(copy);
		const right = newEmail('right');
		await me.start('email', right);
		await copy.contact.confirm(me.id, codeSentTo(copy.sent, right), me.ip, noOtherDevices);

		// The request read the account before the change, and wrote its link after it.
		const late = copy.auth as unknown as {
			issueResetToken(
				userId: string,
				destination: string,
				audience: 'storefront',
				link: { token: string; sendKey: string },
			): Promise<unknown>;
		};
		await late.issueResetToken(me.id, me.email, 'storefront', { token: 'late-old', sendKey: 'late-old' });
		await late.issueResetToken(me.id, right, 'storefront', { token: 'late-new', sendKey: 'late-new' });
		const [toOld, toRight] = linkTokens(copy, 'password_reset') as [string, string];
		expect(await copy.auth.completePasswordReset(toOld, NEW_PASSWORD, 'storefront')).toBeNull();
		expect(await copy.auth.completePasswordReset(toRight, NEW_PASSWORD, 'storefront')).toEqual({ userId: me.id });
	});

	it('sends one code for several presses at the same moment', async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			await clearLimits();
			const copy = identityCopy();
			const me = await signedInShopper(copy);
			const right = newEmail('right');
			await me.start('email', right);
			await PendingContactChangeModel.updateOne({ customerId: me.id }, { $set: { lastSentAt: new Date(0) } });
			const before = copy.sent.length;

			// With the first code these are the address's whole budget, so none is refused for that instead.
			const presses = await raceAtOnce(4, () => copy.contact.resend(me.id, me.ip));

			expect(copy.sent.length - before, `round ${round}`).toBe(1);
			expect(presses.filter((one) => one.ok)).toHaveLength(1);
			for (const one of presses) if (!one.ok) expect(refusalOf(one.error)).toBe('otp_just_sent');
			expect((await copy.contact.confirm(me.id, codeSentTo(copy.sent, right), me.ip, noOtherDevices)).email).toBe(
				right,
			);
		}
	});
});
