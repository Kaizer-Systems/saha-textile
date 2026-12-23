import type { GiftCard } from '@saha-textile/contracts';
import { GiftCardLineIssuedError, runReleaseSteps, type ReleaseStepEvent } from '@saha-textile/core-domain';
import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { AuditLogModel, GiftCardModel, OrderModel, SOLD_CARD_LINE_KEY } from '../src/models/index';
import { databaseIndexesStep } from '../src/release/database-steps';
import { giftCardLineKeyStep, linesIssuedTwice } from '../src/release/gift-card-line-key';
import { MongoGiftCardRepository } from '../src/repositories/gift-card.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv } from './mongo-test-env';

/**
 * MC-11 (owner, 12 Dec 2026) on the real replica set: one live sold gift card per order line, held by a unique key that
 * its release step builds only once no line holds two. A database of its own, dropped at the end, so the key and the
 * cards issued twice never reach another suite.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/gift-card-line-key.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_line_key`;

const AT = '2026-12-12T05:00:00.000Z';

const card = (id: string, over: Partial<GiftCard> = {}): GiftCard => ({
	id,
	last4: id.slice(-4).toUpperCase(),
	kind: 'sold',
	status: 'not_added',
	amountINR: 5_000,
	currency: 'INR',
	amount: 5_000,
	designId: 'gd_puja',
	occasionId: 'go_puja',
	designVersion: 1,
	designName: { en: 'Durga Puja' },
	textTone: 'light',
	wordsSide: 'left',
	orderId: 'ord_1',
	orderNumber: 'ST-2612-000001',
	lineId: 'line_1',
	boughtBy: { customerId: 'cus_buyer', name: 'Ananya Das' },
	promo: null,
	delivery: 'send',
	recipientName: 'Riya',
	recipientEmail: 'riya@example.com',
	recipientMobile: null,
	message: '',
	fromName: 'Ananya',
	sendAt: null,
	sentAt: null,
	heldBy: null,
	addedAt: null,
	soldOn: '2026-12-12',
	expiresOn: '2027-12-12',
	nextExpiresOn: '2027-12-12',
	leftINR: 0,
	blocked: null,
	refundedAt: null,
	createdAt: AT,
	updatedAt: AT,
	...over,
});

describe.skipIf(!hasMongoEnv() || !ownDatabase)('one gift card per order line (integration, rs0)', () => {
	const repo = new MongoGiftCardRepository();
	const tx = new MongoTransactionManager();
	const secret = (id: string) => ({ codeHash: `hash_${id}`, codeSealed: `sealed_${id}` });
	const insert = (id: string, over: Partial<GiftCard> = {}) => repo.insertCard(card(id, over), secret(id));
	const raw = (id: string, over: Partial<GiftCard> = {}) =>
		GiftCardModel.collection.insertOne({ ...card(id, over), _id: id, leftPaise: 0, ...secret(id) } as never);
	const keyNames = async () => (await GiftCardModel.collection.indexes()).map((index) => index.name);
	const events: ReleaseStepEvent[] = [];

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		// Each model makes its collection once on connect; wait for that before starting from nothing.
		await Promise.all([GiftCardModel.init(), OrderModel.init(), AuditLogModel.init()]);
		await mongoose.connection.db?.dropDatabase();
	}, 120_000);

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('builds the key on a database with no gift card yet', async () => {
		const step = giftCardLineKeyStep(() => new Date(AT));
		await expect(step.needed()).resolves.toEqual({ needed: true, reason: 'the key is not built yet' });
		await expect(step.run()).resolves.toBe('built: no order line has more than one live gift card');
		await expect(step.needed()).resolves.toEqual({ needed: false, reason: 'the key is in place' });
		await expect(step.check()).resolves.toEqual({
			ok: true,
			detail: 'every order line has at most one live gift card (key in place)',
		});
		await GiftCardModel.collection.dropIndex(SOLD_CARD_LINE_KEY.name);
		// The schema's own indexes (the code hash is unique), as every database has them.
		await GiftCardModel.createIndexes();
	});

	it('lists lines issued twice for a person, keeps going without the key, and builds it once they are blocked', async () => {
		await OrderModel.collection.insertMany([
			{ _id: 'ord_1', giftCards: [{ lineId: 'line_1', cardId: 'gc_keep' }] },
			{ _id: 'ord_2', giftCards: [{ lineId: 'line_9', cardId: null }] },
		] as never);
		// Issued twice before the fix: ord_1 names the card it keeps; ord_2 was never marked; ord_3 is gone.
		await raw('gc_keep', { createdAt: '2026-12-01T00:00:00.000Z' });
		await raw('gc_xtra', { createdAt: '2026-12-01T00:00:01.000Z' });
		await raw('gc_two1', { orderId: 'ord_2', orderNumber: 'ST-2612-000002', lineId: 'line_9' });
		await raw('gc_two2', { orderId: 'ord_2', orderNumber: 'ST-2612-000002', lineId: 'line_9' });
		await raw('gc_gon1', { orderId: 'ord_3', orderNumber: 'ST-2612-000003', lineId: 'line_3' });
		await raw('gc_gon2', { orderId: 'ord_3', orderNumber: 'ST-2612-000003', lineId: 'line_3' });
		// One per line, a blocked extra, a refunded extra and promotional cards never count.
		await raw('gc_solo', { orderId: 'ord_4', lineId: 'line_4' });
		await raw('gc_blok', { orderId: 'ord_4', lineId: 'line_4', blocked: { at: AT, by: 'adm_1', reason: 'x' } });
		await raw('gc_rfnd', { orderId: 'ord_4', lineId: 'line_4', refundedAt: AT });
		await raw('gc_pro1', { kind: 'promotional', orderId: null, orderNumber: null, lineId: null });
		await raw('gc_pro2', { kind: 'promotional', orderId: null, orderNumber: null, lineId: null });

		const twice = await linesIssuedTwice();
		expect(twice.map((line) => [line.orderId, line.keptCardId, line.cards.map((c) => c.id)])).toEqual([
			['ord_1', 'gc_keep', ['gc_keep', 'gc_xtra']],
			['ord_2', null, ['gc_two1', 'gc_two2']],
			['ord_3', null, ['gc_gon1', 'gc_gon2']],
		]);
		expect(twice[0]?.cards[0]).toEqual({
			id: 'gc_keep',
			last4: 'KEEP',
			status: 'not_added',
			createdAt: '2026-12-01T00:00:00.000Z',
			heldBy: null,
		});

		const step = giftCardLineKeyStep(() => new Date(AT));
		const before = await GiftCardModel.find({}).sort({ _id: 1 }).lean().exec();
		await runReleaseSteps([step], (event) => events.push(event));
		const words =
			'3 order lines have more than one live gift card, so the one-card-per-line key waits until a person blocks ' +
			'the extra cards in Customers › Gift cards and reverses their sale journal: ' +
			'ST-2612-000001 line line_1: keep ••••KEEP, block ••••XTRA; ' +
			'ST-2612-000002 line line_9: the order names none of ••••TWO1, ••••TWO2; ' +
			'ST-2612-000003 line line_3: the order names none of ••••GON1, ••••GON2';
		expect(events.map((event) => [event.phase, event.detail])).toEqual([
			['start', 'One gift card per order line'],
			['run', 'the key is not built yet'],
			['check', words],
			['done', words],
		]);
		expect(await keyNames()).not.toContain(SOLD_CARD_LINE_KEY.name);
		// Never a card changed or removed.
		expect(await GiftCardModel.find({}).sort({ _id: 1 }).lean().exec()).toEqual(before);
		const rows = await AuditLogModel.find({ action: 'giftCard.issued_twice' }).sort({ entityId: 1 }).lean().exec();
		expect(rows.map((row) => [row.entityType, row.entityId, row.severity, row.actorUserId])).toEqual([
			['order', 'ord_1', 'warn', null],
			['order', 'ord_2', 'warn', null],
			['order', 'ord_3', 'warn', null],
		]);
		expect(rows[0]?.metadata).toMatchObject({
			lineId: 'line_1',
			keptCardId: 'gc_keep',
			orderNumber: 'ST-2612-000001',
		});

		// A person blocks the extra cards of two lines: one line is left, named in the singular.
		await GiftCardModel.updateMany(
			{ _id: { $in: ['gc_xtra', 'gc_two2'] } },
			{ $set: { blocked: { at: AT, by: 'adm_1', reason: 'issued twice' } } },
		);
		await expect(step.run()).resolves.toBe(
			'1 order line has more than one live gift card, so the one-card-per-line key waits until a person blocks the ' +
				'extra card in Customers › Gift cards and reverses its sale journal: ' +
				'ST-2612-000003 line line_3: the order names none of ••••GON1, ••••GON2',
		);
		await GiftCardModel.updateOne({ _id: 'gc_gon2' }, { $set: { refundedAt: AT } });
		await expect(step.run()).resolves.toBe('built: no order line has more than one live gift card');
		await expect(step.check()).resolves.toMatchObject({
			ok: true,
			detail: expect.stringContaining('key in place'),
		});
	});

	it('refuses a second live sold card for a line by name, and lets a blocked one be followed', async () => {
		await insert('gc_new1', { orderId: 'ord_5', lineId: 'line_5' });
		await expect(insert('gc_new2', { orderId: 'ord_5', lineId: 'line_5' })).rejects.toEqual(
			new GiftCardLineIssuedError('ord_5', 'line_5'),
		);
		// Another line of the same order, and a second code that clashes, are not the line's key.
		await insert('gc_new3', { orderId: 'ord_5', lineId: 'line_6' });
		await expect(
			repo.insertCard(card('gc_new4', { orderId: 'ord_5', lineId: 'line_7' }), secret('gc_new1')),
		).rejects.not.toBeInstanceOf(GiftCardLineIssuedError);
		await GiftCardModel.updateOne(
			{ _id: 'gc_new1' },
			{ $set: { blocked: { at: AT, by: 'adm_1', reason: 'lost' } } },
		);
		await expect(insert('gc_new5', { orderId: 'ord_5', lineId: 'line_5' })).resolves.toMatchObject({
			id: 'gc_new5',
		});
	});

	it('passes on any other refusal unchanged', async () => {
		vi.spyOn(GiftCardModel, 'create').mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 }));
		await expect(insert('gc_odd1', { orderId: 'ord_6' })).rejects.toThrow('dup');
		vi.spyOn(GiftCardModel, 'create').mockRejectedValueOnce(new Error('down'));
		await expect(insert('gc_odd2', { orderId: 'ord_6' })).rejects.toThrow('down');
	});

	it('makes one card when two issues insert the same line at the same moment', async () => {
		const issue = (id: string) =>
			tx.withTransaction(async (context) => {
				await repo.insertCard(card(id, { orderId: 'ord_race', lineId: 'line_race' }), secret(id), context);
				return id;
			});
		const outcomes = await Promise.allSettled([issue('gc_raceA'), issue('gc_raceB')]);
		expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
		const refused = outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult;
		expect(refused.reason).toBeInstanceOf(GiftCardLineIssuedError);
		expect(await GiftCardModel.countDocuments({ orderId: 'ord_race', lineId: 'line_race' })).toBe(1);
	});

	it('keeps the key when the index step rebuilds the collection', async () => {
		await GiftCardModel.collection.createIndex({ status: 1, last4: 1 }, { name: 'left_by_hand' });
		const indexes = databaseIndexesStep(() => [GiftCardModel as never]);
		await expect(indexes.needed()).resolves.toMatchObject({
			needed: true,
			reason: expect.stringContaining('left_by_hand'),
		});
		await indexes.run();
		expect(await keyNames()).toEqual(expect.arrayContaining([SOLD_CARD_LINE_KEY.name]));
		expect(await keyNames()).not.toContain('left_by_hand');
		await expect(indexes.check()).resolves.toMatchObject({ ok: true });
	});

	it('rebuilds a key that differs from its definition', async () => {
		await GiftCardModel.collection.dropIndex(SOLD_CARD_LINE_KEY.name);
		await GiftCardModel.collection.createIndex(SOLD_CARD_LINE_KEY.key, {
			name: SOLD_CARD_LINE_KEY.name,
			unique: true,
			partialFilterExpression: { ...SOLD_CARD_LINE_KEY.partialFilterExpression, status: 'not_added' },
		});
		const step = giftCardLineKeyStep(() => new Date(AT));
		await expect(step.needed()).resolves.toEqual({ needed: true, reason: 'the key differs from its definition' });
		await expect(step.run()).resolves.toBe('built: no order line has more than one live gift card');
		await expect(step.needed()).resolves.toMatchObject({ needed: false });
	});

	it('reports a second card the serving release made meanwhile, and fails on anything else', async () => {
		await GiftCardModel.collection.dropIndex(SOLD_CARD_LINE_KEY.name);
		const step = giftCardLineKeyStep();
		vi.spyOn(GiftCardModel.collection, 'createIndex').mockRejectedValueOnce(
			Object.assign(new Error('E11000'), { code: 11000 }),
		);
		await expect(step.run()).resolves.toMatch(/^0 order lines have more than one live gift card/);
		await expect(step.check()).resolves.toMatchObject({
			ok: true,
			detail: expect.stringMatching(/^0 order lines/),
		});
		vi.spyOn(GiftCardModel.collection, 'createIndex').mockRejectedValueOnce(new Error('disk full'));
		await expect(step.run()).rejects.toThrow('disk full');
		vi.spyOn(GiftCardModel.collection, 'indexes').mockRejectedValueOnce(new Error('denied'));
		await expect(step.needed()).rejects.toThrow('denied');
	});
});
