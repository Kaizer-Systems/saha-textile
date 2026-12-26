import {
	GiftCardEntryModel,
	GiftCardLotModel,
	GiftCardModel,
	GiftCardWrongCodeModel,
	MongoAdminOrderRepository,
	MongoGiftCardRepository,
	MongoTransactionManager,
	OrderModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import type { TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { giftCardHarness, giftOrder, orderCard } from './gift-card-store';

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

	it(
		'gives a card to one of two accounts that add it at the same moment, and tells the other its code does not work',
		{ timeout: 240_000 },
		async () => {
			const made = giftCardHarness();
			const cards = new MongoGiftCardRepository();
			Object.assign(made.service, { cards, tx: new MongoTransactionManager() });
			for (let round = 0; round < 30; round += 1) {
				await GiftCardWrongCodeModel.deleteMany({});
				const issued = await made.service.issuePromotional(
					{ amountINR: 500, reason: 'A race', expiresOn: '2027-03-31', customerId: null, recipientName: '' },
					{ id: 'adm_1', name: 'Owner Name' },
					NOW,
				);
				const accounts = ['cus_1', 'cus_2'];
				const results = await raceAtOnce(2, (index) =>
					made.service.add(accounts[index] as string, { code: issued.code }, NOW),
				);
				const added = results.filter((result) => result.ok);
				expect(added).toHaveLength(1);
				expect(results.find((result) => !result.ok)).toMatchObject({
					error: { response: { issues: [expect.objectContaining({ code: 'gift_card_code_wrong' })] } },
				});
				// The account that was told so holds the card and its money.
				const winner = accounts[added[0]?.index as number];
				const { id } = issued.card;
				expect((await cards.getCard(id))?.heldBy?.customerId).toBe(winner);
				expect((await cards.lotsOfCard(id)).map((lot) => lot.customerId)).toEqual([winner]);
			}
		},
	);

	it(
		'keeps a stop, a claim, a spend and the sent day when they come at the same moment, and stops a card once',
		{ timeout: 240_000 },
		async () => {
			const made = giftCardHarness();
			const cards = new MongoGiftCardRepository();
			Object.assign(made.service, { cards, tx: new MongoTransactionManager() });
			const owner = { id: 'adm_1', name: 'Owner Name' };
			for (let round = 0; round < 30; round += 1) {
				const orderId = `ord_race_${round}`;
				made.orders.set(
					orderId,
					giftOrder({ id: orderId, giftCards: [orderCard({ lineId: `line_${round}` })] }),
				);
				// The first email fails, so the card still waits to be sent.
				made.notices.sendCard.mockResolvedValueOnce(false);
				const [card] = await made.service.issueForOrder(orderId, NOW);
				if (!card) throw new Error('no card issued');
				const code = made.codes.unseal((await cards.sealedCode(card.id)) as string) as string;
				const [lot] = await cards.lotsOfCard(card.id);
				const steps = [
					() => made.service.block(card.id, 'lost', owner, NOW),
					() => made.service.block(card.id, 'lost again', owner, NOW),
					() => made.service.add('cus_1', { code }, NOW),
					() => made.service.sendScheduled(card.id, NOW),
					() => cards.takeFromLot(lot?.id as string, 10_000),
				];
				const results = await raceAtOnce(steps.length, (index) => (steps[index] as () => Promise<unknown>)());
				const [first, second, added, sent, spent] = results;
				// One of the two stops is answered, the other is told the card is stopped already.
				expect([first?.ok, second?.ok].filter(Boolean)).toHaveLength(1);
				const saved = await cards.getCard(card.id);
				expect(saved?.status).toBe('blocked');
				expect(saved?.blocked).toMatchObject({ by: 'adm_1' });
				expect(saved?.heldBy?.customerId ?? null).toBe(added?.ok ? 'cus_1' : null);
				expect(saved?.sentAt).toBe(sent?.ok && sent.value ? NOW.toISOString() : null);
				expect(spent).toMatchObject({ ok: true, value: true });
				expect(saved?.leftINR).toBe(4_900);
				expect((await cards.entriesOfCard(card.id)).filter((entry) => entry.kind === 'blocked')).toHaveLength(
					1,
				);
			}
		},
	);

	it('delivers an order once when its last two cards go at the same moment', { timeout: 240_000 }, async () => {
		const made = giftCardHarness();
		const cards = new MongoGiftCardRepository();
		const orders = new MongoAdminOrderRepository();
		Object.assign(made.service, { cards, orders, tx: new MongoTransactionManager() });
		await OrderModel.deleteMany({ _id: /^ord_last_/ });
		for (let round = 0; round < 30; round += 1) {
			const id = `ord_last_${round}`;
			const giftCards = ['a', 'b'].map((line) => orderCard({ lineId: `${line}_${round}` }));
			await orders.create(giftOrder({ id, orderNumber: `ST-LAST-${round}`, giftCards }), null);
			// Neither email goes at first, so both cards still have to.
			made.notices.sendCard.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
			const issued = await made.service.issueForOrder(id, NOW);
			expect((await orders.findById(id))?.status).toBe('placed');
			const sent = await raceAtOnce(2, (index) => made.service.sendScheduled(issued[index]?.id as string, NOW));
			expect(sent.map((result) => result.ok && result.value)).toEqual([true, true]);
			const order = await orders.findById(id);
			expect(order?.status).toBe('delivered');
			expect(order?.history.filter((entry) => entry.to === 'delivered')).toHaveLength(1);
		}
	});

	it('gives a buyer’s money back or gives the card to an account, never both', { timeout: 240_000 }, async () => {
		const made = giftCardHarness();
		const cards = new MongoGiftCardRepository();
		const tx = new MongoTransactionManager();
		Object.assign(made.service, { cards, tx });
		const owner = { id: 'adm_1', name: 'Owner Name' };
		for (let round = 0; round < 30; round += 1) {
			const orderId = `ord_back_${round}`;
			made.orders.set(orderId, giftOrder({ id: orderId, giftCards: [orderCard({ lineId: `back_${round}` })] }));
			const [card] = await made.service.issueForOrder(orderId, NOW);
			if (!card) throw new Error('no card issued');
			const code = made.codes.unseal((await cards.sealedCode(card.id)) as string) as string;
			const [back, added] = await raceAtOnce<unknown>(2, (index) =>
				index === 0
					? tx.withTransaction((context) => made.service.undoSale(card.id, owner, context, NOW))
					: made.service.add('cus_1', { code }, NOW),
			);
			expect([back?.ok, added?.ok].filter(Boolean)).toHaveLength(1);
			const saved = await cards.getCard(card.id);
			expect(!!saved?.refundedAt).toBe(!!back?.ok);
			expect(!!saved?.heldBy).toBe(!!added?.ok);
			expect(saved?.leftINR).toBe(back?.ok ? 0 : 5_000);
		}
	});
});
