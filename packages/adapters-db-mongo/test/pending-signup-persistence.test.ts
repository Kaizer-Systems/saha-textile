import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { COLLECTION_NAMES } from '../src/collection-names';
import { connectMongo, disconnectMongo, getMongoose } from '../src/connection';
import { MongoPendingSignupRepository } from '../src/repositories/pending-signup.repository';

const runDb = process.env.RUN_DB_IT === '1';

const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

const pending = (overrides: Record<string, unknown> = {}) => ({
	id: `psu_${Math.random().toString(36).slice(2)}`,
	sessionKey: `sess_${Math.random().toString(36).slice(2)}`,
	origin: 'password' as const,
	email: { value: null, verified: false, locked: false, sends: 0, lastSentAt: null },
	phone: { value: null, verified: false, locked: false, sends: 0, lastSentAt: null },
	displayName: null,
	marketingOptIn: false,
	guestCartId: null,
	provider: null,
	providerSubject: null,
	createdAt: new Date().toISOString(),
	expiresAt: minutes(15),
	absoluteExpiresAt: minutes(30),
	...overrides,
});

/** Both fields proved by their codes. */
const proven = {
	email: { value: 'a@example.test', verified: true, locked: false, sends: 1, lastSentAt: null },
	phone: { value: '+919900000001', verified: true, locked: false, sends: 1, lastSentAt: null },
};

describe.runIf(runDb)('MongoPendingSignupRepository (rs0)', () => {
	const repository = new MongoPendingSignupRepository();

	beforeAll(async () => {
		await connectMongo();
	});

	afterAll(async () => {
		await getMongoose().connection.collection(COLLECTION_NAMES.PendingSignup).deleteMany({});
		await disconnectMongo();
	});

	beforeEach(async () => {
		await getMongoose().connection.collection(COLLECTION_NAMES.PendingSignup).deleteMany({});
	});

	it('round-trips a pending signup through the port shape', async () => {
		const created = await repository.start(pending({ displayName: 'Rina', marketingOptIn: true }));

		const found = await repository.findBySessionKey(created.sessionKey);
		expect(found?.displayName).toBe('Rina');
		expect(found?.marketingOptIn).toBe(true);
		expect(found?.email.verified).toBe(false);
	});

	/** What a second tab begins with: what the first has proved, and what was sent for it, stay as they are. */
	it('opens the sign-up the browser has, taking only the name and the bag from the new one', async () => {
		const sentAt = new Date().toISOString();
		const email = { value: 'a@example.test', verified: true, locked: false, sends: 2, lastSentAt: sentAt };
		const first = await repository.open(pending({ sessionKey: 'sess_open', email }));
		expect(first).toMatchObject({ email, displayName: null, guestCartId: null });

		const again = await repository.open(
			pending({ sessionKey: 'sess_open', displayName: 'Rina', guestCartId: 'cart_1', expiresAt: minutes(16) }),
		);
		expect(again).toEqual({ ...first, displayName: 'Rina', guestCartId: 'cart_1' });
		// Given nothing, both keep what they hold.
		expect(await repository.open(pending({ sessionKey: 'sess_open' }))).toEqual(again);
	});

	it('begins a new sign-up when the one the browser has is past its time', async () => {
		const old = await repository.start(pending({ ...proven, sessionKey: 'sess_late', expiresAt: minutes(-1) }));
		const next = await repository.open(pending({ sessionKey: 'sess_late' }));
		expect(next.id).not.toBe(old.id);
		expect(next).toMatchObject({ email: { value: null, verified: false }, phone: { verified: false } });
	});

	/**
	 * Another sign-up replaces the open one rather than colliding with it. Someone who
	 * walked away from a form should not be refused by their own ghost.
	 */
	it('replaces an abandoned attempt for the same session', async () => {
		const first = await repository.start(pending({ sessionKey: 'sess_same', displayName: 'First' }));
		const second = await repository.start(pending({ sessionKey: 'sess_same', displayName: 'Second' }));

		expect(second.displayName).toBe('Second');
		const rows = await getMongoose().connection.collection(COLLECTION_NAMES.PendingSignup).countDocuments();
		expect(rows).toBe(1);
		expect(first.sessionKey).toBe(second.sessionKey);
	});

	/**
	 * The property that makes editing a verified field safe: the value and the cleared flag move
	 * in ONE update, so there is no window in which a new address wears the old one's proof.
	 */
	it('clears the verified flag in the same write that changes the value', async () => {
		const created = await repository.start(pending());
		await repository.setFieldValue(created.id, 'email', 'a@example.test');
		const verified = await repository.markVerified(created.id, 'email', 'a@example.test', minutes(15));
		expect(verified?.email.verified).toBe(true);

		const edited = await repository.setFieldValue(created.id, 'email', 'b@example.test');
		expect(edited?.email.value).toBe('b@example.test');
		expect(edited?.email.verified).toBe(false);
	});

	it('keeps the proof when the value is set to what it already is', async () => {
		const created = await repository.start(pending(proven));
		expect(await repository.setFieldValue(created.id, 'email', 'a@example.test')).toBeNull();
		expect((await repository.findBySessionKey(created.sessionKey))?.email).toMatchObject(proven.email);
	});

	/** The proof belongs to the value: a code for the first address says nothing about the second. */
	it('marks nothing when the field holds another value than the one that was proved', async () => {
		const created = await repository.start(pending());
		await repository.setFieldValue(created.id, 'email', 'b@example.test');

		expect(await repository.markVerified(created.id, 'email', 'a@example.test', minutes(15))).toBeNull();
		expect((await repository.findBySessionKey(created.sessionKey))?.email.verified).toBe(false);
	});

	it('never overwrites an address a provider locked', async () => {
		const created = await repository.start(
			pending({ email: { value: 'g@example.test', verified: true, locked: true, sends: 0, lastSentAt: null } }),
		);

		expect(await repository.setFieldValue(created.id, 'email', 'b@example.test')).toBeNull();
		expect((await repository.findBySessionKey(created.sessionKey))?.email).toMatchObject({
			value: 'g@example.test',
			verified: true,
		});
	});

	it('counts sends per field and slides the expiry', async () => {
		const created = await repository.start(pending());

		const value = created.email.value!;
		const claim = (sendsBefore: number, expiresAt: string) =>
			repository.claimSend(created.id, 'email', {
				value,
				sendsBefore,
				sentAt: new Date().toISOString(),
				expiresAt,
			});

		await claim(0, minutes(20));
		// The same press again finds the send already counted.
		expect(await claim(0, minutes(20))).toBeNull();
		const after = await claim(1, minutes(25));

		expect(after?.email.sends).toBe(2);
		expect(after?.phone.sends).toBe(0);
		expect(new Date(after!.expiresAt).getTime()).toBeGreaterThan(new Date(created.expiresAt).getTime());
	});

	it('gives a send back when nothing was sent, and only that one', async () => {
		const created = await repository.start(pending());
		const value = created.email.value!;
		const sentAt = new Date().toISOString();
		await repository.claimSend(created.id, 'email', { value, sendsBefore: 0, sentAt, expiresAt: minutes(20) });

		// A later send of the same sign-up is not the one being given back.
		await repository.returnSend(created.id, 'email', { value, sendsBefore: 1, lastSentBefore: sentAt });
		expect((await repository.findBySessionKey(created.sessionKey))?.email.sends).toBe(1);

		await repository.returnSend(created.id, 'email', { value, sendsBefore: 0, lastSentBefore: null });
		expect((await repository.findBySessionKey(created.sessionKey))?.email).toMatchObject({
			sends: 0,
			lastSentAt: null,
		});
	});

	it('keeps a provider identity server-side, and drops it when the browser starts over', async () => {
		const social = await repository.start(
			pending({ sessionKey: 'sess_social', origin: 'google', provider: 'google', providerSubject: 'g_sub_1' }),
		);
		expect(social).toMatchObject({ provider: 'google', providerSubject: 'g_sub_1' });

		const again = await repository.start(pending({ sessionKey: 'sess_social' }));
		expect(again).toMatchObject({ origin: 'password', provider: null, providerSubject: null });
	});

	/**
	 * Single use, proven by racing it. Two finalise requests on one proof must not both mint an
	 * account — exactly one caller may win, and the loser is told the signup expired.
	 */
	it('lets exactly one of two concurrent consumers win', async () => {
		const created = await repository.start(pending(proven));

		const [a, b] = await Promise.all([
			repository.consume(created.id, { email: 'a@example.test', phone: '+919900000001' }),
			repository.consume(created.id, { email: 'a@example.test', phone: '+919900000001' }),
		]);

		expect([a, b].filter(Boolean)).toHaveLength(1);
		expect(await repository.findBySessionKey(created.sessionKey)).toBeNull();
	});

	it('spends nothing while a named field is not proved, or holds another value', async () => {
		const created = await repository.start(pending(proven));

		expect(await repository.consume(created.id, { email: 'b@example.test' })).toBeNull();
		await repository.setFieldValue(created.id, 'phone', '+919900000002');
		expect(await repository.consume(created.id, { email: 'a@example.test', phone: '+919900000002' })).toBeNull();
		expect(await repository.consume(created.id, { phone: '+919900000002' })).toBeNull();

		expect((await repository.consume(created.id, { email: 'a@example.test' }))?.id).toBe(created.id);
	});

	/**
	 * A pending row must NOT reserve its email or phone. Reserving would let one caller park
	 * thousands of addresses in fifteen-minute blocks and stall real signups — a denial of
	 * service dressed as a safety feature. Uniqueness belongs to `customers` alone.
	 */
	it('permits two sessions to hold the same address at once', async () => {
		await repository.start(
			pending({
				sessionKey: 'sess_a',
				email: { value: 'shared@example.test', verified: true, locked: false, sends: 1, lastSentAt: null },
			}),
		);

		const second = repository.start(
			pending({
				sessionKey: 'sess_b',
				email: { value: 'shared@example.test', verified: true, locked: false, sends: 1, lastSentAt: null },
			}),
		);

		await expect(second).resolves.toBeDefined();
	});

	it('reports nothing for an unknown session rather than throwing', async () => {
		expect(await repository.findBySessionKey('sess_never_existed')).toBeNull();
		expect(await repository.consume('psu_never_existed', { email: 'a@example.test' })).toBeNull();
	});
});
