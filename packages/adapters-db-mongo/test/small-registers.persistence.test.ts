import type { Customer, FixedAsset, GiftCard, SearchTerm, TdsChallan } from '@saha-textile/contracts';
import {
	BillSeenBeforeError,
	DuplicateIdentifierError,
	type BillKeyHolder,
	type WaitingMessage,
} from '@saha-textile/core-domain';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { PendingAccountMessageModel } from '../src/models/pending-account-message.model';
import { FixedAssetModel, YearCloseModel } from '../src/models/bank.model';
import { TdsChallanModel, TdsDeductionModel } from '../src/models/cash.model';
import { GiftCardModel } from '../src/models/gift-card.model';
import { CustomerModel, SearchTermModel } from '../src/models/index';
import { SupplierBillKeyModel } from '../src/models/purchasing.model';
import { SearchOutboxModel } from '../src/models/search-outbox.model';
import { WaitingMessageModel } from '../src/models/waiting-message.model';
import { MongoCustomerRepository } from '../src/repositories/customer.repository';
import { MongoFixedAssetRepository } from '../src/repositories/fixed-asset.repository';
import { MongoGiftCardRepository } from '../src/repositories/gift-card.repository';
import { MongoPendingAccountMessageRepository } from '../src/repositories/pending-account-message.repository';
import { MongoSearchOutboxRepository } from '../src/repositories/search-outbox.repository';
import { MongoSearchTermRepository } from '../src/repositories/search-term.repository';
import { MongoSupplierBillRegister } from '../src/repositories/supplier-bill-register.repository';
import { MongoTdsRepository } from '../src/repositories/tds.repository';
import { MongoWaitingMessageRepository } from '../src/repositories/waiting-message.repository';
import { MongoYearCloseRepository } from '../src/repositories/year-close.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, ownDatabase, put, refuseNext, stored } from './own-database';
import { AT, NOW } from './row-fixtures';

/** Queues and registers with one owner at a time: who holds a row, who may take it next, and what is refused. */
describe.skipIf(!hasMongoEnv())('queues and registers (integration, rs0)', () => {
	ownDatabase('registers');
	beforeAll(async () => {
		for (const model of [CustomerModel, SearchTermModel, SupplierBillKeyModel]) await model.createIndexes();
	}, 120_000);
	afterEach(() => vi.restoreAllMocks());
	const transactions = new MongoTransactionManager();

	describe('account messages waiting to be sent', () => {
		const messages = new MongoPendingAccountMessageRepository();
		const MINUTE = 60_000;
		const message = (id: string) => ({ id, kind: 'sign_up' as never, sealedIdentifier: `sealed-${id}` });
		const fromNow = (ms: number) => new Date(Date.now() + ms);
		const row = (id: string, heldUntil: Date, sendBy: Date, over: Doc = {}): Doc => ({
			_id: id,
			kind: 'sign_up',
			sealedIdentifier: `sealed-${id}`,
			askedAt: new Date(AT),
			sendBy,
			heldUntil,
			...over,
		});

		it('keeps a request with the server’s own times, held for whoever asked', async () => {
			const before = Date.now();
			const kept = await messages.add(message('m1'), { sendWithinMs: 10 * MINUTE, holdMs: 2 * MINUTE });
			expect(kept).toMatchObject({ id: 'm1', kind: 'sign_up', sealedIdentifier: 'sealed-m1', preparedAt: null });
			expect(Math.abs(Date.parse(kept.askedAt) - before)).toBeLessThan(MINUTE);
			expect(Date.parse(kept.sendBy) - Date.parse(kept.askedAt)).toBe(10 * MINUTE);
			const stands = await stored(PendingAccountMessageModel, 'm1');
			expect((stands?.['heldUntil'] as Date).getTime() - Date.parse(kept.askedAt)).toBe(2 * MINUTE);
			// Held: nobody else takes it.
			expect(await messages.claimNext(MINUTE)).toBeNull();
		});

		it('gives the one that waited longest to one asker, and none that is too late to send', async () => {
			await put(
				PendingAccountMessageModel,
				row('late', fromNow(-9 * MINUTE), fromNow(-MINUTE)),
				row('second', fromNow(-MINUTE), fromNow(5 * MINUTE)),
				row('first', fromNow(-3 * MINUTE), fromNow(5 * MINUTE), { preparedAt: new Date(NOW) }),
				row('held', fromNow(4 * MINUTE), fromNow(5 * MINUTE)),
			);
			expect(await messages.claimNext(MINUTE)).toMatchObject({ id: 'first', preparedAt: NOW });
			await messages.markPrepared('held');
			const prepared = (await stored(PendingAccountMessageModel, 'held'))?.['preparedAt'] as Date;
			expect(Math.abs(prepared.getTime() - Date.now())).toBeLessThan(MINUTE);
			expect(await messages.claimNext(MINUTE)).toMatchObject({ id: 'second', preparedAt: null });
			expect(await messages.claimNext(MINUTE)).toBeNull();
			await messages.remove('first');
			expect((await allStored(PendingAccountMessageModel)).map((one) => one['_id'])).toEqual([
				'held',
				'late',
				'second',
			]);
		});
	});

	describe('messages that follow a change', () => {
		const messages = new MongoWaitingMessageRepository();
		const MINUTE = 60_000;
		const message = (id: string, over: Partial<WaitingMessage> = {}): WaitingMessage => ({
			id,
			kind: 'order',
			recordId: `ord_${id}`,
			about: { template: 'order_confirmed', place: '2' },
			...over,
		});
		const times = { sendWithinMs: 10 * MINUTE, holdMs: MINUTE };
		const keep = (one: WaitingMessage, held = times) =>
			transactions.withTransaction((context) => messages.add(one, held, context));

		it('keeps one with its change, held for the copy that made it, and none when the change is undone', async () => {
			const stopped = transactions.withTransaction(async (context) => {
				await messages.add(message('m1'), times, context);
				throw new Error('stopped');
			});
			await expect(stopped).rejects.toThrow('stopped');
			expect(await stored(WaitingMessageModel, 'm1')).toBeNull();
			await keep(message('m1'));
			const stands = (await stored(WaitingMessageModel, 'm1')) as Doc;
			expect(stands).toMatchObject({ kind: 'order', recordId: 'ord_m1', stops: 0 });
			expect(stands['about']).toEqual({ template: 'order_confirmed', place: '2' });
			const [held, by] = [stands['heldUntil'] as Date, stands['sendBy'] as Date];
			expect(by.getTime() - held.getTime()).toBe(9 * MINUTE);
			expect(Math.abs(held.getTime() - Date.now() - MINUTE)).toBeLessThan(MINUTE / 2);
			expect(await messages.claimNext(['order'], MINUTE)).toBeNull();
		});

		it('takes a name with a dollar sign as it is written', async () => {
			await keep(message('m1', { recordId: '$heldUntil', about: { template: '$stops' } }));
			expect(await stored(WaitingMessageModel, 'm1')).toMatchObject({
				recordId: '$heldUntil',
				about: { template: '$stops' },
			});
		});

		it('gives the names of the files that go as they were written down', async () => {
			const files = { keys: ['media/med_1/$a.webp'], urls: ['https://cdn.example.test/media/med_1/a.webp'] };
			await keep(message('m1', { kind: 'media_job', files }), { ...times, holdMs: 0 });
			expect(await messages.claimNext(['media_job'], MINUTE)).toMatchObject({ id: 'm1', files });
		});

		it('gives the one that waited longest to one asker, of the kinds asked for and still in time', async () => {
			const row = (id: string, held: number, by: number, kind = 'order'): Doc => ({
				_id: id,
				kind,
				recordId: `ord_${id}`,
				about: {},
				sendBy: new Date(Date.now() + by * MINUTE),
				heldUntil: new Date(Date.now() + held * MINUTE),
				stops: 0,
			});
			await put(
				WaitingMessageModel,
				row('late', -9, -1),
				row('second', -1, 5),
				row('first', -3, 5),
				row('held', 4, 5),
				row('invited', -5, 5, 'admin_invite'),
			);
			expect(await messages.claimNext(['order'], MINUTE)).toEqual({
				id: 'first',
				kind: 'order',
				recordId: 'ord_first',
				about: {},
			});
			expect(await messages.claimNext(['order'], MINUTE)).toMatchObject({ id: 'second' });
			expect(await messages.claimNext(['order'], MINUTE)).toBeNull();
			expect(await messages.claimNext(['order', 'admin_invite'], MINUTE)).toMatchObject({ id: 'invited' });
		});

		describe('work that stays until it is done', () => {
			const ONE = { id: 'm1', request: 'one' };
			const work = (request: string) => message('m1', { kind: 'media_job', request });
			const row = async () => (await stored(WaitingMessageModel, 'm1')) as Doc;
			/** What one minute of waiting does. */
			const due = (id = 'm1') =>
				WaitingMessageModel.collection.updateOne({ _id: id as never }, { $set: { heldUntil: new Date(0) } });
			const claim = (seen = false) => messages.claimNext(['media_job'], MINUTE, { seen });
			const forGood = { sendWithinMs: null, holdMs: 0 };

			it('has no end, and is looked at again behind what nobody has handed over', async () => {
				await keep(work('one'), forGood);
				expect(await row()).not.toHaveProperty('sendBy');
				expect(await messages.stillWaiting(['m1'])).toEqual(['m1']);
				expect(await claim()).toMatchObject({ id: 'm1', request: 'one' });
				await messages.lookAgain(ONE, 60 * MINUTE);
				const { seen, heldUntil } = await row();
				expect(seen).toBe(true);
				expect(Math.abs((heldUntil as Date).getTime() - Date.now() - 60 * MINUTE)).toBeLessThan(MINUTE / 2);
				expect([await claim(), await claim(true)]).toEqual([null, null]);
				await due();
				expect([await claim(), (await claim(true))?.id]).toEqual([null, 'm1']);
			});

			it('says since when it is stuck and why, until it is asked for anew', async () => {
				await keep(work('one'), forGood);
				await messages.stuck(ONE, '$stops: the CDN is away', 24 * 60 * MINUTE);
				const first = (await row())['stuck'] as { at: Date; reason: string };
				expect(first.reason).toBe('$stops: the CDN is away');
				await messages.stuck(ONE, 'still away', 24 * 60 * MINUTE);
				expect((await row())['stuck']).toEqual({ at: first.at, reason: 'still away' });
				await keep(work('two'), forGood);
				const anew = await row();
				expect(anew).toMatchObject({ request: 'two', stops: 0 });
				expect([anew['stuck'], anew['seen']]).toEqual([undefined, undefined]);
			});

			it('tells what is stuck: each sort once, each record once, the one stuck longest first', async () => {
				const stuck = (id: string, recordId: string, day: number, about: Record<string, string>): Doc => ({
					_id: id,
					kind: 'media_job',
					recordId,
					about,
					heldUntil: new Date(),
					stops: 0,
					seen: true,
					stuck: { at: new Date(Date.UTC(2027, 0, day)), reason: 'away' },
				});
				const primary = { type: 'reprocess', reason: 'primary' };
				await keep(work('waits'), forGood);
				await put(
					WaitingMessageModel,
					stuck('p3', 'med_3', 5, primary),
					stuck('p1', 'med_1', 3, primary),
					stuck('p2', 'med_2', 4, primary),
					stuck('g2', 'med_9', 6, { type: 'purge' }),
					stuck('g1', 'med_9', 2, { type: 'purge' }),
					{ ...stuck('o1', 'ord_1', 1, { template: 'x' }), kind: 'order' },
				);
				const day = (number: number) => new Date(Date.UTC(2027, 0, number)).toISOString();
				expect(await messages.stuckWork('media_job', 2)).toEqual([
					{
						type: 'purge',
						reason: null,
						records: 1,
						since: day(2),
						first: [{ recordId: 'med_9', since: day(2) }],
					},
					{
						type: 'reprocess',
						reason: 'primary',
						records: 3,
						since: day(3),
						first: [
							{ recordId: 'med_1', since: day(3) },
							{ recordId: 'med_2', since: day(4) },
						],
					},
				]);
			});

			it('reads what is stuck by its index, however many rows wait', async () => {
				await WaitingMessageModel.syncIndexes();
				await put(
					WaitingMessageModel,
					...Array.from({ length: 300 }, (_, n) => ({
						_id: `import_${n}`,
						kind: 'media_job',
						recordId: `med_${n}`,
						about: { type: 'reprocess', reason: 'primary' },
						heldUntil: new Date(),
						stops: 0,
						...(n < 2 ? { stuck: { at: new Date(), reason: 'away' } } : {}),
					})),
				);
				const { executionStats } = (await WaitingMessageModel.find({ 'stuck.at': { $exists: true } }).explain(
					'executionStats',
				)) as unknown as { executionStats: { totalDocsExamined: number } };
				expect(executionStats.totalDocsExamined).toBe(2);
				expect((await messages.stuckWork('media_job', 5)).map(({ records }) => records)).toEqual([2]);
			});

			it('leaves the row of a later request as it is', async () => {
				await keep(work('two'), forGood);
				const was = await row();
				await messages.lookAgain(ONE, MINUTE);
				await messages.stuck(ONE, 'failed', MINUTE);
				await messages.putOff('m1', MINUTE, { request: 'one' });
				expect(await messages.couldNot('m1', 'one')).toBe(0);
				await messages.remove('m1', 'one');
				expect(await row()).toEqual(was);
				await messages.remove('m1', 'two');
				expect(await row()).toBeNull();
			});

			it('finds the next of many thousands by the index, without reading the others', async () => {
				const many = Array.from({ length: 3_000 }, (_one, i) => ({
					_id: `import_${i}`,
					kind: 'media_job',
					recordId: 'med',
					about: {},
					request: `r${i}`,
					seen: true,
					heldUntil: new Date(Date.now() - 3_000_000 + i),
					stops: 0,
				}));
				await WaitingMessageModel.collection.insertMany(many as never);
				await keep(work('one'), forGood);
				await WaitingMessageModel.createIndexes();
				const explain = async (seen: true | null) => {
					const found = await WaitingMessageModel.collection
						.find({
							seen,
							kind: { $in: ['media_job'] },
							$expr: { $lte: ['$heldUntil', '$$NOW'] },
						} as never)
						.sort({ heldUntil: 1 })
						.limit(1)
						.explain('executionStats');
					return (found as { executionStats: { totalDocsExamined: number } }).executionStats
						.totalDocsExamined;
				};
				expect([await explain(null), await explain(true)]).toEqual([1, 1]);
				expect((await claim())?.id).toBe('m1');
				expect((await claim(true))?.id).toBe('import_0');
			});
		});

		it('gives one that waits for an answer its time to be sent anew, and never less than it had', async () => {
			const endOf = async () => ((await stored(WaitingMessageModel, 'm1')) as { sendBy: Date }).sendBy.getTime();
			await keep(message('m1'), { sendWithinMs: MINUTE, holdMs: 0 });
			const first = await endOf();
			await messages.putOff('m1', 5 * MINUTE);
			expect(await endOf()).toBe(first);
			await messages.putOff('m1', 5 * MINUTE, { sendWithinMs: 60 * MINUTE });
			const moved = await endOf();
			expect(Math.abs(moved - Date.now() - 60 * MINUTE)).toBeLessThan(MINUTE / 2);
			await messages.putOff('m1', 5 * MINUTE, { sendWithinMs: MINUTE });
			expect([await endOf(), await messages.stillWaiting(['m1'])]).toEqual([moved, ['m1']]);
		});

		it('marks a message that has to arrive as stuck, and gives it again with what else is looked at later', async () => {
			await keep(message('m1'), { ...times, holdMs: 0 });
			await messages.stuck({ id: 'm1' }, 'refused', 0);
			expect(await messages.claimNext(['order'], MINUTE)).toBeNull();
			expect(await messages.claimNext(['order'], MINUTE, { seen: true })).toMatchObject({ id: 'm1' });
			await keep(message('m2'), times);
			await keep(message('m3'), times);
			await messages.stuck({ id: 'm3' }, 'refused', 0);
			expect((await messages.stuckMessages('order', 5)).map((one) => one.message)).toEqual([
				message('m1'),
				message('m3'),
			]);
			const [first] = await messages.stuckMessages('order', 1);
			expect(Date.now() - Date.parse(first?.since ?? '')).toBeLessThan(MINUTE / 2);
			expect(await messages.stuckMessages('contact_change', 5)).toEqual([]);
		});

		it('puts one off, counts how often it could not be finished, and takes it off', async () => {
			await keep(message('m1'), { ...times, holdMs: 0 });
			await messages.putOff('m1', 5 * MINUTE);
			expect(await messages.claimNext(['order'], MINUTE)).toBeNull();
			expect([await messages.couldNot('m1'), await messages.couldNot('m1')]).toEqual([1, 2]);
			await messages.remove('m1');
			expect(await allStored(WaitingMessageModel)).toEqual([]);
			expect(await messages.couldNot('m1')).toBe(0);
		});

		it('names the ones asked for that still wait, held or not, and none that is off the list or too late', async () => {
			await keep(message('held'));
			await keep(message('due'), { ...times, holdMs: 0 });
			await keep(message('late'), { ...times, sendWithinMs: 0 });
			await keep(message('other'));
			expect((await messages.stillWaiting(['held', 'due', 'late', 'sent'])).sort()).toEqual(['due', 'held']);
		});
	});

	describe('products whose stock moved', () => {
		const queue = new MongoSearchOutboxRepository();
		const at = new Date(NOW);

		it('hands each one out until it is ended with the mark that was read', async () => {
			await transactions.withTransaction((context) => queue.requestStockMoved(['p2', 'p1', 'p3'], at, context));
			await queue.request(['p4'], at);
			await queue.request([], at);
			const read = await queue.stockMoved(2);
			expect(read.map((one) => one.productId)).toEqual(['p1', 'p2']);
			expect((await queue.stockMoved(9, 'p2')).map((one) => one.productId)).toEqual(['p3']);

			// It moved again after it was read: ending the first move leaves the second to do.
			await queue.requestStockMoved(['p1'], at);
			for (const one of read) await queue.endStockMoved(one);
			expect((await queue.stockMoved(9)).map((one) => one.productId)).toEqual(['p1', 'p3']);
			// Ending a move leaves the search copies' own work as it was.
			expect(await stored(SearchOutboxModel, 'p2')).toMatchObject({ stockMovedMark: null, doneAt: null });
			expect((await queue.due(at, 9)).map((one) => one.productId).sort()).toEqual(['p1', 'p2', 'p3', 'p4']);
		});

		it('keeps the categories a product left until the move that names them all is ended', async () => {
			const waiting = async () => (await queue.stockMoved(9)).find((one) => one.productId === 'p5');
			await queue.requestStockMoved(['p5'], at);
			expect(await waiting()).toMatchObject({ leftCategoryIds: [] });
			await queue.requestStockMoved(['p5'], at, undefined, ['c1']);
			const first = await waiting();
			expect(first).toMatchObject({ leftCategoryIds: ['c1'] });
			// It left another before the first was worked: the later move names both.
			await queue.requestStockMoved(['p5'], at, undefined, ['c2', 'c1']);
			await queue.endStockMoved(first as NonNullable<typeof first>);
			const both = await waiting();
			expect(both).toMatchObject({ leftCategoryIds: ['c1', 'c2'] });
			await queue.endStockMoved(both as NonNullable<typeof both>);
			expect(await stored(SearchOutboxModel, 'p5')).not.toHaveProperty('leftCategoryIds');
		});
	});

	it('refuses a search word whose name another holds, added or renamed', async () => {
		const words = new MongoSearchTermRepository();
		const term = (id: string, en: string): SearchTerm => ({
			id,
			name: { en },
			spellings: {},
			categoryIds: [],
			productIds: [],
			status: 'draft',
			revision: 0,
		});
		expect(await words.save(term('w1', 'Kantha'), null)).toMatchObject({ saved: true });
		expect(await words.save(term('w2', ' kantha '), null)).toEqual({ saved: false, reason: 'name_taken' });
		await words.save(term('w2', 'Batik'), null);
		expect(await words.save(term('w2', 'KANTHA'), 1)).toEqual({ saved: false, reason: 'name_taken' });
		expect(await words.save(term('w2', 'Batik work'), 7)).toEqual({ saved: false, reason: 'stale' });
		await expect(words.save(term('w1', 'Ikat'), null)).rejects.toMatchObject({ code: 11000 });
		vi.spyOn(SearchTermModel, 'create').mockRejectedValueOnce({ code: 11000 });
		await expect(words.save(term('w3', 'Ikat'), null)).rejects.toEqual({ code: 11000 });
		expect((await words.findManyByIds(['w1', 'w2'])).map((one) => one.name['en']).sort()).toEqual([
			'Batik',
			'Kantha',
		]);
	});

	it('holds a supplier’s paper for one document, outside a transaction too', async () => {
		const register = new MongoSupplierBillRegister();
		const holder = (id: string, over: Partial<BillKeyHolder> = {}): BillKeyHolder => ({
			kind: 'purchaseEntry',
			id,
			parentId: null,
			number: null,
			paperNumber: 'INV-7',
			...over,
		});
		await register.hold(holder('pe1'), ['k1', 'k2', 'k1'], AT);
		await expect(register.hold(holder('pe2'), ['k2'], NOW)).rejects.toThrow(BillSeenBeforeError);
		// Saved again with its number and one key less: the paper's row follows, claimed when it first was.
		await register.hold(holder('pe1', { number: 'PE/1' }), ['k2'], NOW);
		expect(await register.heldByAnother(['k1', 'k2'], null)).toEqual({
			key: 'k2',
			holder: holder('pe1', { number: 'PE/1' }),
			claimedAt: AT,
		});
		expect(await register.heldByAnother(['k2'], { kind: 'purchaseEntry', id: 'pe1' })).toBeNull();
		expect(await register.heldByAnother(['k2'], { kind: 'expenseBill', id: 'pe1' })).toMatchObject({ key: 'k2' });
		expect(await register.heldByAnother([], null)).toBeNull();
		vi.spyOn(SupplierBillKeyModel, 'insertMany').mockRejectedValueOnce(new Error('not authorized'));
		await expect(register.hold(holder('pe3'), ['k9'], NOW)).rejects.toThrow('not authorized');
		await register.release({ kind: 'purchaseEntry', id: 'pe1' });
		expect(await allStored(SupplierBillKeyModel)).toEqual([]);
	});

	describe('a customer’s sign-in address changed for them', () => {
		const customers = new MongoCustomerRepository();
		const row = (id: string, over: Doc = {}): Doc => ({ _id: id, status: 'active', tokenVersion: 2, ...over });
		const said = (customer: Customer | null) =>
			customer && [customer.email, customer.emailVerified, customer.phone, customer.phoneVerified];

		it('writes over what was read, unproven, and ends the sessions; never over a newer address', async () => {
			await put(
				CustomerModel,
				row('c1', {
					email: 'a@example.test',
					emailVerified: true,
					phone: '+919800000001',
					phoneVerified: true,
				}),
				row('c2', { email: 'b@example.test' }),
				row('c3', { email: 'c@example.test', status: 'deleted' }),
			);
			const email = { from: 'a@example.test', to: 'new@example.test' };
			expect(said(await customers.changeSignInAddress('c1', { email }))).toEqual([
				'new@example.test',
				false,
				'+919800000001',
				true,
			]);
			expect(await stored(CustomerModel, 'c1')).toMatchObject({ tokenVersion: 3 });
			expect(await customers.changeSignInAddress('c1', { email })).toBeNull();
			expect(
				said(
					await transactions.withTransaction(() =>
						customers.changeSignInAddress('c2', {
							email: { from: 'b@example.test', to: 'b2@example.test' },
							phone: { from: null, to: '+919800000002' },
						}),
					),
				),
			).toEqual(['b2@example.test', false, '+919800000002', false]);
			expect(await customers.changeSignInAddress('c2', {})).toBeNull();
			const ofDeleted = { from: 'c@example.test', to: 'c2@example.test' };
			expect(await customers.changeSignInAddress('c3', { email: ofDeleted })).toBeNull();
		});

		it('is held by a step: the row is written, the day it was changed stays, and nobody deleted is held', async () => {
			await put(
				CustomerModel,
				row('h1', { email: 'h1@example.test', updatedAt: new Date('2026-12-01T00:00:00.000Z') }),
				row('h2', { email: 'h2@example.test', status: 'deleted' }),
			);
			const before = (await stored(CustomerModel, 'h1')) as Doc;
			const held = await transactions.withTransaction((context) => customers.hold('h1', context));
			expect(held).toMatchObject({ id: 'h1', email: 'h1@example.test' });
			const after = (await stored(CustomerModel, 'h1')) as Doc;
			expect(after).toEqual({ ...before, __v: Number(before['__v'] ?? 0) + 1 });
			expect(await transactions.withTransaction((context) => customers.hold('h2', context))).toBeNull();
			expect(await transactions.withTransaction((context) => customers.hold('nobody', context))).toBeNull();
		});

		it('names the address another customer signs in with, and passes on any other refusal', async () => {
			await put(CustomerModel, row('c1', { phone: '+919800000001' }), row('c2', { email: 'b@example.test' }));
			const phone = { from: null, to: '+919800000001' };
			await expect(customers.changeSignInAddress('c2', { phone })).rejects.toThrow(DuplicateIdentifierError);
			refuseNext(CustomerModel, 'findOneAndUpdate', 13, 'not authorized');
			await expect(customers.changeSignInAddress('c2', { phone })).rejects.toThrow('not authorized');
			expect(await stored(CustomerModel, 'c2')).toMatchObject({ email: 'b@example.test', tokenVersion: 2 });
		});
	});

	it('stops, sends and refunds a gift card once each', async () => {
		const cards = new MongoGiftCardRepository();
		const card = (id: string, over: Doc = {}): Doc => ({
			_id: id,
			last4: '7Q4R',
			kind: 'sold',
			status: 'not_added',
			amountINR: 5_000,
			amount: 5_000,
			leftPaise: 500_000,
			designId: 'gd',
			orderId: 'o1',
			orderNumber: 'ST-o1',
			boughtBy: null,
			delivery: 'send',
			heldBy: null,
			sentAt: null,
			blocked: null,
			refundedAt: null,
			soldOn: '2026-12-01',
			expiresOn: '2027-12-01',
			nextExpiresOn: '2027-12-01',
			createdAt: AT,
			updatedAt: AT,
			...over,
		});
		await put(
			GiftCardModel,
			card('g1', { codeSealed: 'sealed-code' }),
			card('g2', { heldBy: { customerId: 'c1', name: 'Asha' } }),
			card('g3'),
		);
		const blocked: NonNullable<GiftCard['blocked']> = { at: NOW, by: 'owner', reason: 'Sent to a wrong address' };
		const change = async <T>(work: (context: never) => Promise<T>) =>
			transactions.withTransaction((context) => work(context as never));
		expect(await change((context) => cards.stopCard('g1', blocked, context))).toMatchObject({
			id: 'g1',
			blocked,
			updatedAt: NOW,
		});
		expect(await change((context) => cards.stopCard('g1', blocked, context))).toBeNull();

		await cards.markCardSent('g3', NOW);
		await cards.markCardSent('g3', '2026-12-25T06:00:00.000Z');
		expect(await stored(GiftCardModel, 'g3')).toMatchObject({ sentAt: NOW, updatedAt: NOW });

		// A card someone added to their account is not refunded.
		expect(await cards.markCardRefunded('g2', NOW)).toBe(false);
		expect(await cards.markCardRefunded('g3', NOW)).toBe(true);
		expect(await cards.markCardRefunded('g3', NOW)).toBe(false);
		expect(await change((context) => cards.stopCard('g3', blocked, context))).toBeNull();

		const state = { status: 'expired', nextExpiresOn: null, updatedAt: NOW } as const;
		expect(await change((context) => cards.saveCardState('g2', state, context))).toMatchObject({
			status: 'expired',
			nextExpiresOn: null,
			heldBy: { customerId: 'c1', name: 'Asha' },
		});
		await expect(change((context) => cards.saveCardState('gone', state, context))).rejects.toThrow(
			'gift_card_not_found',
		);
		expect(await cards.sealedCode('g1')).toBe('sealed-code');
		expect(await cards.sealedCode('g2')).toBeNull();
		expect(await cards.sealedCode('gone')).toBeNull();
	});

	it('finds the assets sold under a GST registration, a sale taken back since included', async () => {
		const asset = (id: string, over: Doc = {}): Doc => ({
			_id: id,
			tag: `FA-${id}`,
			name: `Asset ${id}`,
			categoryKey: 'furniture',
			locationId: 'loc',
			costINR: 60_000,
			putToUseOn: '2026-04-10',
			lifeMonths: 120,
			residualINR: 0,
			taxRatePct: 10,
			status: 'active',
			assetLedgerId: 'led',
			createdBy: null,
			createdAt: AT,
			updatedAt: AT,
			version: 0,
			...over,
		});
		const sold = (gstRegistrationId: string): Doc => ({
			voucherId: 'jv',
			bookedOn: '2026-12-10',
			gstRegistrationId,
			before: { accumulatedPaise: 0, depreciatedThrough: null, charges: [] },
			by: null,
			at: NOW,
		});
		const figures = {
			depreciationPaise: 0,
			accumulatedPaise: 0,
			bookValuePaise: 6_000_000,
			pricePaise: 6_000_000,
			cgstPaise: 0,
			sgstPaise: 0,
			igstPaise: 0,
			roundOffPaise: 0,
			receivedPaise: 6_000_000,
			extraGstPaise: 0,
			resultPaise: 0,
		};
		const takenBack = {
			run: 1,
			soldOn: '2026-12-10',
			bookedOn: '2026-12-10',
			figures,
			sale: null,
			extraGst: null,
			gstRegistrationId: 'reg_wb',
			soldAt: NOW,
			note: null,
			takenBackOn: '2026-12-12',
			voucherId: 'jv2',
			reason: 'The buyer returned it',
			by: null,
			at: NOW,
		};
		await put(
			FixedAssetModel,
			asset('3', { status: 'disposed', disposal: sold('reg_wb') }),
			asset('1', { salesTakenBack: [takenBack] }),
			asset('2', { status: 'disposed', disposal: sold('reg_mh') }),
			asset('4', { status: 'cancelled' }),
		);
		const assets = new MongoFixedAssetRepository();
		const tags = (rows: FixedAsset[]) => rows.map((one) => one.tag);
		expect(tags(await assets.soldUnder('reg_wb'))).toEqual(['FA-1', 'FA-3']);
		expect(tags(await assets.soldUnder('reg_none'))).toEqual([]);
		// A cancelled one keeps its tag in the count, and is listed only when asked for.
		expect(tags(await assets.list())).toEqual(['FA-1', 'FA-2', 'FA-3']);
		expect(tags(await assets.list({ cancelled: true }))).toEqual(['FA-1', 'FA-2', 'FA-3', 'FA-4']);
	});

	it('lists the closed years by year, and refuses a close saved over a newer one', async () => {
		const years = new MongoYearCloseRepository();
		const record = (year: string, revision?: number) => ({
			year,
			accrualsConfirmedBy: null,
			accrualsConfirmedAt: null,
			suspenseNote: null,
			closingVoucherId: null,
			profitPaise: null,
			closedBy: null,
			closedAt: null,
			updatedAt: AT,
			...(revision === undefined ? {} : { revision }),
		});
		await years.save(record('2025-26'));
		await years.save(record('2024-25'));
		expect((await years.list()).map((one) => [one.year, one.revision])).toEqual([
			['2024-25', 1],
			['2025-26', 1],
		]);
		await transactions.withTransaction((context) => years.save(record('2025-26', 1), context));
		await expect(years.save(record('2025-26', 1))).rejects.toThrow();
		await expect(years.save(record('2025-26'))).rejects.toThrow();
		refuseNext(YearCloseModel, 'updateOne', 13, 'not authorized');
		await expect(years.save(record('2025-26', 2))).rejects.toThrow('not authorized');
		expect((await years.get('2025-26'))?.revision).toBe(2);
	});

	it('reads one month of one TDS section, with a mark on it for whoever else matches it', async () => {
		const store = new MongoTdsRepository();
		const deduction = (id: string, date: string, code: string): Doc => ({
			_id: id,
			date,
			supplierId: 'sup',
			partyName: 'Rang Textiles',
			partyPan: 'AAKFR1234M',
			key: 'contract',
			code,
			name: 'Contract work',
			baseINR: 5_000,
			ratePercent: 2,
			amountINR: 100,
			noPan: false,
			source: { type: 'expenseBillPayment', id: `pay_${id}`, number: `PV/${id}` },
			challanId: null,
			reversed: false,
			createdAt: AT,
			createdBy: null,
		});
		await put(
			TdsDeductionModel,
			deduction('d2', '2026-12-31', '194C'),
			deduction('d1', '2026-12-01', '194C'),
			deduction('d3', '2026-12-05', '194J'),
			deduction('d4', '2026-11-30', '194C'),
		);
		const challan = (id: string, month: string): TdsChallan => ({
			id,
			month,
			code: '194C',
			amountINR: 100,
			paidOn: '2027-01-07',
			cin: `CIN-${id}`,
			cinKey: `CIN${id}`.toUpperCase(),
			paidFromLedgerId: 'bank',
			voucherId: 'jv',
			createdAt: AT,
			createdBy: null,
			undone: null,
		});
		await store.insertChallan(challan('ch1', '2026-12'));
		await store.insertChallan(challan('ch2', '2026-11'));
		// Read outside a transaction as well as in one.
		for (const read of [
			await store.claimMonth('2026-12', '194C', {}),
			await transactions.withTransaction((context) => store.claimMonth('2026-12', '194C', context)),
		]) {
			expect(read.deductions.map((one) => one.id)).toEqual(['d1', 'd2']);
			expect(read.challans.map((one) => one.id)).toEqual(['ch1']);
		}
		const marks = (await allStored(TdsDeductionModel)).map((one) => typeof one['tieRun']);
		expect(marks).toEqual(['string', 'string', 'undefined', 'undefined']);
		expect(await allStored(TdsChallanModel)).toHaveLength(2);
	});
});
