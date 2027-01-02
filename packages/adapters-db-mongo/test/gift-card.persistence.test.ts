import type { GiftCard, GiftCardDesign, GiftCardEntry, GiftCardLot, GiftCardOccasion } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { CustomerModel } from '../src/models/customer.model';
import {
	GiftCardDesignModel,
	GiftCardEntryModel,
	GiftCardLotModel,
	GiftCardModel,
	GiftCardOccasionModel,
	GiftCardSettingModel,
	GiftCardWrongCodeModel,
} from '../src/models/gift-card.model';
import { MongoGiftCardDesignRepository, MongoGiftCardRepository } from '../src/repositories/gift-card.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';

/**
 * Gift cards (brief "Gift cards", 7 Dec 2026) against a real replica set:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/gift-card.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('gift card persistence (integration, rs0)', () => {
	const repo = new MongoGiftCardRepository();
	const designs = new MongoGiftCardDesignRepository();
	const tx = new MongoTransactionManager();
	const models = [
		CustomerModel,
		GiftCardModel,
		GiftCardLotModel,
		GiftCardEntryModel,
		GiftCardDesignModel,
		GiftCardOccasionModel,
		GiftCardSettingModel,
		GiftCardWrongCodeModel,
	];
	const wipe = () => Promise.all(models.map((model) => model.collection.deleteMany({})));

	const card = (over: Partial<GiftCard> = {}): GiftCard => ({
		id: 'gc_1',
		last4: '7Q4R',
		kind: 'sold',
		status: 'not_added',
		amountINR: 5_000,
		currency: 'INR',
		amount: 5_000,
		designId: 'gd_puja',
		occasionId: 'go_puja',
		designVersion: 1,
		designName: { en: 'Durga Puja', bn: 'দুর্গাপূজা' },
		textTone: 'light',
		wordsSide: 'left',
		orderId: 'ord_1',
		orderNumber: 'SO/25-26/000077',
		lineId: 'line_1',
		boughtBy: { customerId: 'cus_buyer', name: 'Ananya Das' },
		promo: null,
		delivery: 'send',
		recipientName: 'Riya',
		recipientEmail: 'riya@example.com',
		recipientMobile: null,
		message: 'Shubho Bijoya!',
		fromName: 'Ananya',
		sendAt: null,
		sentAt: null,
		heldBy: null,
		addedAt: null,
		soldOn: '2026-01-10',
		expiresOn: '2027-01-10',
		nextExpiresOn: '2027-01-10',
		leftINR: 0,
		blocked: null,
		refundedAt: null,
		createdAt: '2026-01-10T05:00:00.000Z',
		updatedAt: '2026-01-10T05:00:00.000Z',
		...over,
	});
	const lot = (over: Partial<GiftCardLot> = {}): GiftCardLot => ({
		id: 'lot_1',
		cardId: 'gc_1',
		customerId: null,
		kind: 'loaded',
		amountINR: 5_000,
		leftINR: 5_000,
		expiresOn: '2027-01-10',
		addedOn: '2026-01-10',
		why: { rule: 'validity', months: 12 },
		source: { orderId: null, orderNumber: null, document: null },
		lapsedOn: null,
		reminded: [],
		createdAt: '2026-01-10T05:00:00.000Z',
		...over,
	});
	const entry = (over: Partial<GiftCardEntry> = {}): GiftCardEntry => ({
		id: `gce_${Math.random().toString(36).slice(2)}`,
		cardId: 'gc_1',
		last4: '7Q4R',
		lotId: 'lot_1',
		customerId: null,
		kind: 'sold',
		promotional: false,
		amountINR: 5_000,
		cardBalanceINR: 5_000,
		balanceINR: 0,
		orderId: 'ord_1',
		orderNumber: 'SO/25-26/000077',
		document: { type: 'orderPayment', id: 'pay_1', number: 'RC/25-26/000530' },
		voucherNumber: null,
		until: null,
		party: 'Ananya Das',
		note: '',
		key: 'card:gc_1:sold',
		at: '2026-01-10T05:00:00.000Z',
		by: null,
		...over,
	});

	beforeAll(async () => {
		await connectMongo();
		await Promise.all(models.map((model) => model.syncIndexes()));
		await wipe();
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it('keeps a card with its code hashed and sealed, never handing either back', async () => {
		await tx.withTransaction(async (context) => {
			await repo.insertCard(card(), { codeHash: 'hash_1', codeSealed: 'sealed_1' }, context);
			await repo.insertLot(lot(), context);
		});
		const found = await repo.findByCodeHash('hash_1');
		expect(found).toMatchObject({ id: 'gc_1', leftINR: 5_000, last4: '7Q4R' });
		expect(found).not.toHaveProperty('codeHash');
		expect(await repo.findByCodeHash('nope')).toBeNull();
		expect(await repo.getCard('missing')).toBeNull();
		expect(await repo.sealedCode('gc_1')).toBe('sealed_1');
		expect(await repo.sealedCode('missing')).toBeNull();
		await expect(
			repo.insertCard(card({ id: 'gc_dup' }), { codeHash: 'hash_1', codeSealed: 's' }),
		).rejects.toThrow();
		const saved = await repo.saveCard({ ...card(), status: 'active', leftINR: 99 });
		expect(saved).toMatchObject({ status: 'active', leftINR: 5_000 });
		await expect(repo.saveCard(card({ id: 'missing' }))).rejects.toThrow('gift_card_not_found');
	});

	it('moves a lot’s money only when it holds it, and the card with it', async () => {
		expect(await repo.takeFromLot('lot_1', 300_000)).toBe(true);
		expect(await repo.takeFromLot('lot_1', 300_000)).toBe(false);
		expect((await repo.getCard('gc_1'))?.leftINR).toBe(2_000);
		await repo.giveToLot('lot_1', 50_000);
		expect((await repo.getLot('lot_1'))?.leftINR).toBe(2_500);
		expect((await repo.getCard('gc_1'))?.leftINR).toBe(2_500);
		await expect(repo.giveToLot('missing', 1)).rejects.toThrow('gift_card_lot_not_found');
		expect(await repo.getLot('missing')).toBeNull();
		await repo.assignLots('gc_1', 'cus_1');
		expect((await repo.lotsOfCustomer('cus_1')).map((l) => l.id)).toEqual(['lot_1']);
		expect((await repo.lotsOfCard('gc_1')).map((l) => l.customerId)).toEqual(['cus_1']);
	});

	it('finds lots to lapse and to remind, and empties a lot into income once', async () => {
		await repo.insertCard(card({ id: 'gc_2', last4: '2KX9' }), { codeHash: 'hash_2', codeSealed: 's2' });
		await repo.insertLot(
			lot({ id: 'lot_2', cardId: 'gc_2', customerId: 'cus_1', expiresOn: '2026-12-01', leftINR: 300 }),
		);
		expect((await repo.lapseDue('2026-12-07', 10)).map((l) => l.id)).toEqual(['lot_2']);
		const round = { days: 30, from: '2026-11-30', to: '2026-12-02' };
		const due = async (today: string, after: { id: string; expiresOn: string } | null = null) =>
			(await repo.remindable(round, today, 10, after)).map((l) => l.id);
		expect(await due('2026-11-02')).toEqual(['lot_2']);
		expect(await due('2026-11-02', { id: 'lot_1', expiresOn: '2026-12-01' })).toEqual(['lot_2']);
		expect(await due('2026-11-02', { id: 'lot_2', expiresOn: '2026-12-01' })).toEqual([]);
		// Tried and not sent today: tomorrow again. Sent: never again.
		await repo.holdReminder('lot_2', { days: 30, on: '2026-11-02', reason: 'no_address' });
		expect(await due('2026-11-02')).toEqual([]);
		expect(await due('2026-11-03')).toEqual(['lot_2']);
		await repo.markReminded('lot_2', 30);
		expect(await due('2026-11-03')).toEqual([]);
		expect(await repo.getLot('lot_2')).toMatchObject({ reminded: [30], reminderHeld: null });
		expect(await repo.lapseLot('lot_2', '2026-12-01')).toBe(30_000);
		expect(await repo.lapseLot('lot_2', '2026-12-01')).toBe(0);
		expect((await repo.getLot('lot_2'))?.lapsedOn).toBe('2026-12-01');
		expect((await repo.getCard('gc_2'))?.leftINR).toBe(0);
		await repo.markReminded('lot_1', 30);
		await repo.markReminded('lot_1', 30);
		expect((await repo.getLot('lot_1'))?.reminded).toEqual([30]);
	});

	it('lists, filters, searches and counts cards for the admin', async () => {
		await repo.saveCard({
			...card(),
			status: 'active',
			nextExpiresOn: '2027-01-02',
			heldBy: { customerId: 'cus_1', name: 'Priya Sharma' },
		});
		await repo.saveCard({ ...card({ id: 'gc_2', last4: '2KX9' }), status: 'expired', nextExpiresOn: null });
		const all = await repo.listCards({
			filter: 'all',
			search: '',
			today: '2026-12-07',
			soonUntil: '2027-01-06',
			page: 1,
			pageSize: 10,
		});
		expect(all.total).toBe(2);
		const soon = await repo.listCards({
			filter: 'expiring_soon',
			search: '',
			today: '2026-12-07',
			soonUntil: '2027-01-06',
			page: 1,
			pageSize: 10,
		});
		expect(soon.items.map((c) => c.id)).toEqual(['gc_1']);
		const found = await repo.listCards({
			filter: 'all',
			search: 'priya',
			today: '2026-12-07',
			soonUntil: '2027-01-06',
			page: 1,
			pageSize: 10,
		});
		expect(found.items.map((c) => c.id)).toEqual(['gc_1']);
		// Renamed since: found by the name of now, and still by the one the card was added under.
		const holder = { email: 'priya@saha-textile.test', status: 'active', tokenVersion: 0 };
		await CustomerModel.collection.insertMany([
			{ _id: 'cus_1', displayName: 'Rhea Sen', ...holder },
			{ _id: 'cus_gone', displayName: 'Rhea Roy', ...holder, email: 'roy@saha-textile.test', status: 'deleted' },
		] as never);
		await repo.saveCard({
			...card({ id: 'gc_2', last4: '2KX9' }),
			heldBy: { customerId: 'cus_gone', name: 'Roy' },
		});
		for (const search of ['rhea', 'priya'])
			expect(
				(
					await repo.listCards({ filter: 'all', search, today: '', soonUntil: '', page: 1, pageSize: 10 })
				).items.map((c) => c.id),
			).toEqual(['gc_1']);
		await repo.saveCard({ ...card({ id: 'gc_2', last4: '2KX9' }), status: 'expired', nextExpiresOn: null });
		expect(
			(await repo.listCards({ filter: 'not_added', search: '', today: '', soonUntil: '', page: 1, pageSize: 10 }))
				.total,
		).toBe(0);
		expect(
			(
				await repo.listCards({
					filter: 'expired',
					search: '2kx9',
					today: '',
					soonUntil: '',
					page: 1,
					pageSize: 10,
				})
			).total,
		).toBe(1);
		const counts = await repo.countCards({ today: '2026-12-07', soonUntil: '2027-01-06' });
		expect(counts).toMatchObject({
			all: 2,
			active: 1,
			expiring_soon: 1,
			expired: 1,
			not_added: 0,
			used_up: 0,
			blocked: 0,
		});
		expect((await repo.cardsForOrder('ord_1')).length).toBe(2);
		expect(await repo.soldByOccasion()).toEqual({ go_puja: 2 });
		expect((await repo.cardsHeldBy('cus_1')).map((c) => c.id)).toEqual(['gc_1']);
		expect((await repo.staleStatuses('2027-01-03', 10)).map((c) => c.id)).toEqual(['gc_1']);
	});

	it('finds sold cards to send now or on their day', async () => {
		await repo.insertCard(
			card({ id: 'gc_3', last4: 'PJ7D', status: 'scheduled', sendAt: '2026-12-20T02:30:00.000Z' }),
			{
				codeHash: 'hash_3',
				codeSealed: 's3',
			},
		);
		await repo.insertCard(card({ id: 'gc_4', last4: '8HNC', sendAt: null }), {
			codeHash: 'hash_4',
			codeSealed: 's4',
		});
		// Bought with a mobile number before gift cards went by email only (22 Dec 2026): never due, so it can't hold a
		// place in the round. An empty address counts as none.
		await repo.insertCard(
			card({ id: 'gc_5', last4: 'M0B1', recipientEmail: null, recipientMobile: '+919000000001' }),
			{ codeHash: 'hash_5', codeSealed: 's5' },
		);
		await repo.insertCard(card({ id: 'gc_6', last4: 'BLNK', recipientEmail: '' }), {
			codeHash: 'hash_6',
			codeSealed: 's6',
		});
		expect((await repo.dueToSend('2026-12-07T05:00:00.000Z', 10)).map((c) => c.id)).toEqual([
			'gc_1',
			'gc_2',
			'gc_4',
		]);
		expect((await repo.dueToSend('2026-12-20T02:30:00.000Z', 10)).map((c) => c.id)).toContain('gc_3');
	});

	it('keeps one entry per key, lists an account’s statement and sums the money owed', async () => {
		await repo.insertEntry(entry());
		await expect(repo.insertEntry(entry({ id: 'other' }))).rejects.toThrow('duplicate_gift_card_entry');
		await expect(
			repo.insertEntry({ ...entry({ key: 'bad' }), id: undefined as unknown as string }),
		).rejects.toThrow();
		await repo.insertEntry(
			entry({
				kind: 'added',
				amountINR: 0,
				customerId: 'cus_1',
				balanceINR: 5_000,
				key: 'card:gc_1:added',
				at: '2026-01-12T05:00:00.000Z',
			}),
		);
		await repo.insertEntry(
			entry({
				kind: 'spent',
				amountINR: -3_000,
				customerId: 'cus_1',
				balanceINR: 2_000,
				cardBalanceINR: 2_000,
				key: 'pay:spent',
				at: '2027-01-02T05:00:00.000Z',
			}),
		);
		await repo.insertEntry(
			entry({
				kind: 'expired',
				amountINR: -300,
				cardId: 'gc_2',
				key: 'lapse:lot_2',
				at: '2026-12-01T18:29:59.999Z',
			}),
		);
		await repo.insertEntry(
			entry({
				kind: 'promo_issued',
				promotional: true,
				amountINR: 500,
				cardId: 'gc_5',
				key: 'promo:gc_5',
				at: '2026-12-05T05:00:00.000Z',
			}),
		);
		expect((await repo.findEntryByKey('card:gc_1:sold'))?.kind).toBe('sold');
		expect(await repo.findEntryByKey('nope')).toBeNull();
		expect((await repo.entriesOfCard('gc_1')).map((e) => e.kind)).toEqual(['sold', 'added', 'spent']);
		expect((await repo.entriesOfOrder('ord_1')).map((e) => e.kind)).toEqual([
			'sold',
			'added',
			'expired',
			'promo_issued',
			'spent',
		]);
		const statement = await repo.entriesOfCustomer('cus_1', { page: 1, pageSize: 10 });
		expect(statement.items.map((e) => e.kind)).toEqual(['spent', 'added']);
		expect((await repo.entriesOfCustomer('cus_1', { cardId: 'gc_9', page: 1, pageSize: 10 })).total).toBe(0);
		expect(await repo.outstandingPaiseBefore('2027-12-31T00:00:00.000Z')).toBe(500_000 - 300_000 - 30_000);
		expect(await repo.outstandingPaiseBefore('2025-01-01T00:00:00.000Z')).toBe(0);
		expect(await repo.tileSums({ lapsed: '2026-04-01T00:00:00.000Z', sold: '2026-01-01T00:00:00.000Z' })).toEqual({
			lapsedPaise: 30_000,
			soldPaise: 500_000,
			soldCards: 1,
			promotionalCards: 1,
		});
		expect(await repo.tileSums({ lapsed: '2030-01-01', sold: '2030-01-01' })).toEqual({
			lapsedPaise: 0,
			soldPaise: 0,
			soldCards: 0,
			promotionalCards: 0,
		});
	});

	it('sums the money owed on lots that end soon, promotional ones left out', async () => {
		await repo.insertLot(lot({ id: 'lot_soon', cardId: 'gc_3', expiresOn: '2026-12-20', leftINR: 700 }));
		await repo.insertLot(
			lot({ id: 'lot_promo', cardId: 'gc_4', kind: 'promotional', expiresOn: '2026-12-20', leftINR: 100 }),
		);
		expect(await repo.expiringBetween('2026-12-07', '2027-01-06')).toEqual({ paise: 70_000, cards: 1 });
		expect(await repo.expiringBetween('2030-01-01', '2030-01-02')).toEqual({ paise: 0, cards: 0 });
	});

	it('counts wrong codes tried in the last hour', async () => {
		await repo.addWrongCode('cus_1', '2026-12-07T09:00:00.000Z');
		await repo.addWrongCode('cus_1', '2026-12-07T09:30:00.000Z');
		expect(await repo.wrongCodesSince('cus_1', '2026-12-07T09:10:00.000Z')).toEqual(['2026-12-07T09:30:00.000Z']);
		expect(await repo.wrongCodesSince('cus_2', '2026-12-07T00:00:00.000Z')).toEqual([]);
	});

	it('keeps occasions and their designs in order, and the settings in one document', async () => {
		const at = '2026-12-07T05:00:00.000Z';
		const occasion = (id: string, position: number): GiftCardOccasion => ({
			id,
			name: { en: id, bn: id },
			kind: 'festival',
			season: { from: '2026-09-15', to: '2026-10-25', everyYear: true },
			live: true,
			position,
			createdAt: at,
			updatedAt: at,
		});
		await designs.insertOccasion(occasion('go_puja', 0));
		await designs.insertOccasion(occasion('go_wedding', 1));
		await designs.reorderOccasions(['go_wedding', 'go_puja']);
		expect((await designs.listOccasions()).map((o) => o.id)).toEqual(['go_wedding', 'go_puja']);
		await designs.saveOccasion({ ...occasion('go_puja', 1), live: false });
		expect((await designs.getOccasion('go_puja'))?.live).toBe(false);
		expect(await designs.getOccasion('missing')).toBeNull();
		const design = (id: string, position: number, occasionId = 'go_puja'): GiftCardDesign => ({
			id,
			occasionId,
			name: {},
			textTone: 'light',
			wordsSide: 'left',
			live: true,
			position,
			art: null,
			history: [],
			createdAt: at,
			updatedAt: at,
		});
		await designs.insert(design('gd_b', 0));
		await designs.insert(design('gd_a', 1));
		await designs.insert(design('gd_w', 0, 'go_wedding'));
		expect((await designs.list('go_puja')).map((d) => d.id)).toEqual(['gd_b', 'gd_a']);
		expect((await designs.list()).length).toBe(3);
		await designs.reorder(['gd_a', 'gd_b']);
		expect((await designs.list('go_puja')).map((d) => d.id)).toEqual(['gd_a', 'gd_b']);
		await designs.save({ ...design('gd_a', 0), live: false });
		expect((await designs.get('gd_a'))?.live).toBe(false);
		expect(await designs.get('missing')).toBeNull();
		// The files a design names: its picture's original, master and sizes, and those of the pictures before it.
		const picture = (version: number) => ({
			...{ version, assetId: `original${version}`, masterKey: `master${version}`, width: 2048, height: 1292 },
			...{ sizes: [{ width: 1024, format: 'avif' as const, key: `size${version}`, url: 'u' }], at, by: null },
		});
		await designs.save({ ...design('gd_a', 0), art: picture(2), history: [picture(1)] });
		const named = ['original2', 'master2', 'size2', 'original1', 'master1', 'size1'];
		for (const key of named) expect(await designs.namesFile(key), key).toBe(true);
		expect(await designs.namesFile('gift-cards/uploads/left')).toBe(false);
		expect(await designs.settings()).toBeNull();
		const settings = {
			sellOnWebsite: true,
			validityMonths: 12 as const,
			amountsINR: [1_000, 2_500],
			minINR: 500,
			maxINR: 50_000,
			updatedAt: null,
			updatedBy: null,
		};
		await designs.saveSettings(settings);
		await designs.saveSettings({ ...settings, sellOnWebsite: false });
		expect(await designs.settings()).toEqual({ ...settings, sellOnWebsite: false });
	});
});
