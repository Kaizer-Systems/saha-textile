import { PaperBook, type PaperLeaf } from '@saha-textile/contracts';
import {
	leafNumber,
	PaperLeafOutsideError,
	PaperLeafTakenError,
	PaperPrefixTakenError,
	StaleRevisionError,
} from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { PaperBookModel, PaperLeafModel } from '../src/models/index';
import { MongoPaperBookRepository } from '../src/repositories/paper-book.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

const P = runPrefix('paper-book');
const AT = '2026-12-14T06:00:00.000Z';

const book = (prefix: string, over: Partial<PaperBook> = {}): PaperBook =>
	PaperBook.parse({
		id: `${P}${prefix}`,
		locationId: 'loc_hat',
		gstRegistrationId: 'gst_wb',
		prefix,
		firstLeaf: 1,
		lastLeaf: 100,
		digits: 4,
		started: false,
		revision: 0,
		createdAt: AT,
		createdBy: 'adm_1',
		updatedAt: AT,
		updatedBy: 'adm_1',
		...over,
	});
const used = (of: PaperBook, leaf: number): PaperLeaf => ({
	state: 'used',
	bookId: of.id,
	leaf,
	number: leafNumber(of, leaf),
	orderId: `ord_${leaf}`,
	invoiceId: `inv_${leaf}`,
	reportedLater: false,
	at: AT,
	by: 'adm_1',
});
const cancelled = (of: PaperBook, leaf: number): PaperLeaf => ({
	state: 'cancelled',
	bookId: of.id,
	leaf,
	number: leafNumber(of, leaf),
	reason: 'Wrong amount written',
	at: AT,
	by: 'adm_2',
});

/**
 * Paper invoice books on the replica set: one book per prefix, a leaf entered or cancelled once whoever asks at the
 * same moment, and numbers that can't change under a leaf. The suite has the two collections to itself.
 */
describe.runIf(hasMongoEnv())('paper invoice books (rs0)', () => {
	const books = new MongoPaperBookRepository();
	const HB = book('HB/');

	beforeAll(async () => {
		await connectMongo();
		await Promise.all([PaperBookModel.syncIndexes(), PaperLeafModel.syncIndexes()]);
	});
	beforeEach(async () => {
		await Promise.all([PaperBookModel.deleteMany({}).exec(), PaperLeafModel.deleteMany({}).exec()]);
		await books.insert(HB);
	});
	afterAll(async () => {
		await Promise.all([PaperBookModel.deleteMany({}).exec(), PaperLeafModel.deleteMany({}).exec()]);
		await disconnectMongo();
	});

	it('keeps a book as it was set up, listed by prefix', async () => {
		await books.insert(book('HA/'));
		expect(await books.get(HB.id)).toEqual(HB);
		expect(await books.get(`${P}none`)).toBeNull();
		expect((await books.list()).map((row) => row.prefix)).toEqual(['HA/', 'HB/']);
	});

	it('has one book per prefix, its slash or dash left out, also when two people add it at once', async () => {
		await expect(books.insert(book('HB-'))).rejects.toThrow(PaperPrefixTakenError);
		const both = await Promise.allSettled([
			books.insert(book('HC/', { id: `${P}one` })),
			books.insert(book('HC/', { id: `${P}two` })),
		]);
		expect(both.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
		await books.insert(book('HD/'));
		await expect(books.update(book('HD/', { prefix: 'HB/' }), 0)).rejects.toThrow(PaperPrefixTakenError);
	});

	it('lets any other failure of a save through as it is', async () => {
		await expect(books.insert({ ...book('HE/'), locationId: undefined as unknown as string })).rejects.toThrow(
			/locationId/,
		);
	});

	it('saves over the revision that was read, and refuses a second save over the same one', async () => {
		const saved = await books.update({ ...HB, lastLeaf: 50, updatedBy: 'adm_2' }, 0);
		expect(saved).toMatchObject({ lastLeaf: 50, revision: 1 });
		expect(await books.get(HB.id)).toEqual(saved);
		const stale = await books.update({ ...HB, lastLeaf: 60 }, 0).catch((error: unknown) => error);
		expect(stale).toBeInstanceOf(StaleRevisionError);
		expect(stale).toMatchObject({ changedBy: 'adm_2', changedAt: AT });
		const gone = await books.update(book('HZ/'), 0).catch((error: unknown) => error);
		expect(gone).toMatchObject({ name: 'StaleRevisionError', changedBy: null });
	});

	it('writes a leaf once, and its first leaf fixes the numbers of the book', async () => {
		await books.write(used(HB, 1));
		expect(await books.get(HB.id)).toMatchObject({ started: true, revision: 1 });
		await books.write(cancelled(HB, 3));
		expect(await books.get(HB.id)).toMatchObject({ started: true, revision: 1 });
		expect(await books.leaves(HB.id)).toEqual([used(HB, 1), cancelled(HB, 3)]);
		expect(await books.leaf(HB.id, 3)).toEqual(cancelled(HB, 3));
		expect(await books.leaf(HB.id, 2)).toBeNull();
		// Whoever read the book before its first leaf can no longer save over it.
		await expect(books.update({ ...HB, lastLeaf: 50 }, 0)).rejects.toThrow(StaleRevisionError);
	});

	it('refuses a leaf that already has its line, with that line', async () => {
		await books.write(used(HB, 41));
		const error = await books.write(cancelled(HB, 41)).catch((reason: unknown) => reason);
		expect(error).toBeInstanceOf(PaperLeafTakenError);
		expect((error as PaperLeafTakenError).line).toEqual(used(HB, 41));
		expect(await books.leaves(HB.id)).toHaveLength(1);
	});

	it('refuses a leaf outside the book, of a number the book does not print, or of no book', async () => {
		for (const line of [used(HB, 101), { ...used(HB, 5), number: 'HC/0005' }, used(book('HX/'), 5)])
			await expect(books.write(line)).rejects.toThrow(PaperLeafOutsideError);
		expect(await PaperLeafModel.countDocuments({})).toBe(0);
		expect(await books.get(HB.id)).toEqual(HB);
	});

	it('two counters that write the same leaf at once: one line is kept, the other is told', async () => {
		for (const leaf of [1, 2, 3]) {
			const both = await Promise.allSettled([books.write(used(HB, leaf)), books.write(cancelled(HB, leaf))]);
			const refused = both.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
			expect(refused).toHaveLength(1);
			expect(refused[0]?.reason).toBeInstanceOf(PaperLeafTakenError);
		}
		expect(await PaperLeafModel.countDocuments({})).toBe(3);
	});

	it('a leaf and a change of the book’s numbers at once can’t both be saved', async () => {
		const [leaf, change] = await Promise.allSettled([
			books.write(used(HB, 80)),
			books.update({ ...HB, lastLeaf: 50 }, 0),
		]);
		expect([leaf.status, change.status].sort()).toEqual(['fulfilled', 'rejected']);
		const saved = await books.get(HB.id);
		expect(saved?.lastLeaf).toBe(leaf.status === 'fulfilled' ? 100 : 50);
	});

	it('a leaf written in a sale that is undone is undone with it', async () => {
		const sale = new MongoTransactionManager().withTransaction(async (context) => {
			await books.write(used(HB, 7), context);
			throw new Error('the sale failed');
		});
		await expect(sale).rejects.toThrow('the sale failed');
		expect(await books.leaves(HB.id)).toEqual([]);
		expect(await books.get(HB.id)).toEqual(HB);
	});

	it('counts each book’s leaves', async () => {
		const HC = book('HC/');
		await books.insert(HC);
		await books.insert(book('HD/'));
		for (const line of [used(HB, 1), used(HB, 4), cancelled(HB, 2), cancelled(HC, 9)]) await books.write(line);
		expect(await books.tallies()).toEqual(
			new Map([
				[HB.id, { used: 2, cancelled: 1, highest: 4 }],
				[HC.id, { used: 0, cancelled: 1, highest: 9 }],
			]),
		);
	});
});
