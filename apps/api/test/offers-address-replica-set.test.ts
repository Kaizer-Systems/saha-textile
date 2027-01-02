import {
	CustomerModel,
	type MarketingConsentDoc,
	type MarketingConsentEventDoc,
	MarketingConsentEventModel,
	MarketingConsentModel,
} from '@saha-textile/adapters-db-mongo';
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
	shopper,
} from './shopper-identity-stack';

// Its own database: other test files run beside this one and empty theirs.
process.env.MONGODB_DB_NAME = 'saha_textile_it_offers_address';

/**
 * A yes to offers and a change of the address it is for, saved at the same moment on the replica set. The yes is for the
 * address the customer saw: whichever is saved first, no switch stands on for an address the account no longer has.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_offers_address_it -- pnpm --filter @saha-textile/api exec vitest run test/offers-address-replica-set.test.ts
 */
const ROUNDS = 20;
const PASSWORD = 'the-shopper’s-own-passphrase';
const CASES = [
	{ field: 'email', channel: 'email', move: 'moveToProvenEmail' },
	{ field: 'phone', channel: 'sms', move: 'moveToProvenPhone' },
] as const;
const noOtherDevices = async () => 0;

/** A moment one of the two saves waits for. */
function moment() {
	let come = () => {};
	const reached = new Promise<void>((resolve) => {
		come = resolve;
	});
	return { come, reached };
}

describe.runIf(hasMongoEnv())('a yes to offers as the address changes (rs0)', { timeout: 240_000 }, () => {
	beforeAll(async () => {
		await openDatabase();
		await Promise.all([MarketingConsentModel.syncIndexes(), MarketingConsentEventModel.syncIndexes()]);
	}, 180_000);
	beforeEach(clearLimits);
	afterAll(closeDatabase, 180_000);

	/** A shopper with a change in flight: their yes for the address they see, and the code that moves it. */
	async function changing({ field, channel, move }: (typeof CASES)[number]) {
		const copy = identityCopy();
		const me = await shopper();
		await copy.customerAuth.setPasswordHash(me.id, `plain:${PASSWORD}`);
		const ip = newNetwork();
		const to = field === 'email' ? newEmail('new') : newPhone();
		await copy.contact.start({ customerId: me.id, field, rawValue: to, proof: { password: PASSWORD }, ip });
		const code = codeSentTo(copy.sent, to);
		const body = { channel, on: true, address: me[field] };
		// The real calls first: a stand-in put in their place runs them at the moment the test picks.
		const holdNow = copy.customers.hold.bind(copy.customers);
		const moveNow = copy.customerAuth[move].bind(copy.customerAuth);
		return {
			to,
			hold: { spy: vi.spyOn(copy.customers, 'hold'), call: holdNow },
			move: { spy: vi.spyOn(copy.customerAuth, move), call: moveNow },
			sayYes: () => copy.offers.setFromAccount(me.id, body, { locale: 'en', requestKey: 'one-press' }),
			change: () => copy.contact.confirm(me.id, code, ip, noOtherDevices),
			stored: async () => {
				const account = await CustomerModel.findById(me.id).lean<Record<string, unknown>>();
				const record = await MarketingConsentModel.findOne({ customerId: me.id }).lean<MarketingConsentDoc>();
				const rows = record
					? await MarketingConsentEventModel.find({ consentId: record._id }).lean<
							MarketingConsentEventDoc[]
						>()
					: [];
				return {
					address: account?.[field],
					on: record?.[channel]?.state === 'on',
					for: record?.[channel]?.address ?? null,
					sources: rows.map((row) => row.source).sort(),
				};
			},
		};
	}

	it.each(CASES)('the yes first: the change of $field turns it off', async (one) => {
		const both = await changing(one);
		const held = moment();
		const moving = moment();
		both.hold.spy.mockImplementationOnce(async (...args) => {
			const customer = await both.hold.call(...args);
			held.come();
			await moving.reached;
			return customer;
		});
		both.move.spy.mockImplementation((...args) => {
			moving.come();
			return both.move.call(...args);
		});
		const yes = both.sayYes();
		await held.reached;
		await Promise.all([yes, both.change()]);
		expect(await both.stored()).toEqual({
			address: both.to,
			on: false,
			for: both.to,
			sources: ['account', 'contact_change'],
		});
	});

	it.each(CASES)('the change of $field first: the yes saves nothing, and shows the new one off', async (one) => {
		const both = await changing(one);
		const moved = moment();
		const asked = moment();
		both.move.spy.mockImplementationOnce(async (...args) => {
			const done = await both.move.call(...args);
			moved.come();
			await asked.reached;
			return done;
		});
		both.hold.spy.mockImplementation((...args) => {
			asked.come();
			return both.hold.call(...args);
		});
		const change = both.change();
		await moved.reached;
		const [answer] = await Promise.all([both.sayYes(), change]);
		expect(answer[one.channel]).toEqual({ on: false, address: both.to, since: null, source: null });
		expect(await both.stored()).toEqual({ address: both.to, on: false, for: null, sources: [] });
	});

	it('pressed twice beside the change, in any order: saved once at most, and never on for the old address', async () => {
		for (let round = 0; round < ROUNDS; round += 1) {
			await clearLimits();
			const both = await changing(CASES[round % 2] as (typeof CASES)[number]);
			const results = await raceAtOnce(3, (index): Promise<unknown> =>
				index === 1 ? both.change() : both.sayYes(),
			);
			expect(
				results.filter((result) => !result.ok),
				`round ${round}`,
			).toEqual([]);
			const stored = await both.stored();
			expect(stored).toMatchObject({ address: both.to, on: false });
			expect([[], ['account', 'contact_change']]).toContainEqual(stored.sources);
		}
	});
});
