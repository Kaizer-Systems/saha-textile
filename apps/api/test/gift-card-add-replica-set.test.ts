import {
	GiftCardEntryModel,
	GiftCardLotModel,
	GiftCardModel,
	MongoGiftCardRepository,
	MongoTransactionManager,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import type { TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { giftCardHarness } from './gift-card-store';

/**
 * Adding a gift card on the real replica set (fix 580e589f3, 11 Dec 2026): inside the add transaction the account's
 * lots and its cards are read one after the other. MongoDB refuses a second operation on a session already running
 * one, so reading them at the same time made every add by code or link answer 500.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/gift-card-add-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_gift_card_add';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const NOW = new Date('2026-12-07T05:00:00.000Z');

describe.skipIf(!hasMongoEnv())('adding a gift card on the replica set', () => {
	// A busy Mac's replica set can take half a minute to drop a database or build its indexes.
	beforeAll(async () => {
		await connectMongo();
		const models = [GiftCardModel, GiftCardLotModel, GiftCardEntryModel];
		await Promise.all(models.map((model) => model.deleteMany({})));
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 180_000);

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it(
		'reads the account’s lots, then its cards, inside one transaction, and adds the card',
		{ timeout: 120_000 },
		async () => {
			const made = giftCardHarness();
			const cards = new MongoGiftCardRepository();
			Object.assign(made.service, { cards, tx: new MongoTransactionManager() });
			const [card] = await made.service.issueForOrder('ord_1', NOW);
			if (!card) throw new Error('no card issued');
			const code = made.codes.unseal((await cards.sealedCode(card.id)) as string) as string;

			// Record each read inside the transaction: when it starts, when it ends, and the session it runs on.
			const steps: string[] = [];
			const sessions: unknown[] = [];
			const watch =
				<A extends unknown[], R>(name: string, read: (...args: A) => Promise<R>) =>
				async (...args: A): Promise<R> => {
					const context = args.at(-1) as TransactionContext | undefined;
					if (context) sessions.push(context);
					steps.push(`${name} starts`);
					const out = await read(...args);
					steps.push(`${name} ends`);
					return out;
				};
			cards.lotsOfCustomer = watch('lots', cards.lotsOfCustomer.bind(cards));
			cards.cardsHeldBy = watch('cards', cards.cardsHeldBy.bind(cards));

			const added = await made.service.add('cus_1', { code }, NOW);
			expect(added).toMatchObject({ cardId: card.id, amountINR: 5_000, balanceINR: 5_000 });
			expect(steps.slice(0, 4)).toEqual(['lots starts', 'lots ends', 'cards starts', 'cards ends']);
			// Both reads ran on the add's own transaction session.
			expect(sessions.length).toBeGreaterThanOrEqual(2);
			expect(new Set(sessions.slice(0, 2)).size).toBe(1);
			const saved = await cards.getCard(card.id);
			expect(saved?.heldBy).toEqual({ customerId: 'cus_1', name: 'Priya Sharma' });
			expect(saved?.leftINR).toBe(5_000);
			// The same card again: already on this account.
			await expect(made.service.add('cus_1', { code }, NOW)).rejects.toMatchObject({
				response: { issues: [expect.objectContaining({ code: 'gift_card_already_added' })] },
			});
		},
	);
});
