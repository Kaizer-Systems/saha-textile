import type { FaqEntry, ProductBundle, ProductQuestion, Review } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	MongoFaqRepository,
	MongoProductQuestionRepository,
	MongoReviewRepository,
} from '../src/repositories/content.repository';
import { MongoProductBundleRepository } from '../src/repositories/merchandising.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { ownDatabase } from './own-database';

/**
 * What a form adds is written in the step that keeps its once-only key, and what that step decides on is read in it: a
 * question asked in the same words, a review written before, what a copied product takes along. Nothing of it is there
 * when the step stops.
 */
describe.skipIf(!hasMongoEnv())('what a form adds, in its step (integration, rs0)', () => {
	ownDatabase('forms');
	const at = '2026-12-31T06:30:00.000Z';
	const question: ProductQuestion = {
		id: 'q_1',
		productId: 'prd_1',
		question: 'Is the blouse included?',
		userId: null,
		askerName: 'Riya',
		askerEmail: 'riya@example.com',
		isAnonymous: false,
		answer: null,
		answeredByUserId: null,
		answeredAt: null,
		status: 'pending',
		createdAt: at,
	};
	const review: Review = {
		id: 'rev_1',
		productId: 'prd_1',
		userId: 'cus_1',
		orderId: 'ord_1',
		rating: 5,
		title: null,
		body: 'Lovely weave.',
		imageAssetIds: [],
		status: 'pending',
		moderatedByUserId: null,
		moderatedAt: null,
		moderationNote: null,
		createdAt: at,
	};
	const faq: FaqEntry = {
		id: 'faq_1',
		question: { en: 'How long is it?' },
		answer: { en: 'Six yards.' },
		scope: 'product',
		categoryIds: [],
		productIds: ['prd_1'],
		displayOrder: 0,
		status: 'live',
	};
	const set = {
		id: 'bnd_1',
		productId: 'prd_1',
		levels: [],
		extras: [],
		pricing: { methodId: 'bpm_1' },
		status: 'live',
	} as unknown as ProductBundle;

	const [questions, reviews, faqs, sets] = [
		new MongoProductQuestionRepository(),
		new MongoReviewRepository(),
		new MongoFaqRepository(),
		new MongoProductBundleRepository(),
	];
	const { productId, askerEmail, question: words } = question;

	/** Each thing a form adds: how it is saved, and how it is found again. */
	const added = [
		[
			'a question',
			() => questions.create(question),
			() => questions.findPendingDuplicate({ productId, askerEmail, question: words }),
		],
		['a review', () => reviews.create(review), () => reviews.findByUserAndProduct({ userId: 'cus_1', productId })],
		[
			'a product’s own question and answer',
			() => faqs.save(faq),
			async () => (await faqs.listForProduct(productId))[0],
		],
		['a set', () => sets.save(set), () => sets.findByProductId(productId)],
	] as [string, () => Promise<unknown>, () => Promise<{ id: string } | null | undefined>][];

	it.each(added)('%s is found inside the step, and is gone when the step stops', async (_what, save, find) => {
		const step = new MongoTransactionManager().withTransaction(async () => {
			await save();
			expect((await find())?.id).toBeDefined();
			throw new Error('the line was not written');
		});
		await expect(step).rejects.toThrow('the line was not written');
		expect(await find()).toBeFalsy();
	});

	it.each(added)('%s saved by itself is found by itself', async (_what, save, find) => {
		expect(await find()).toBeFalsy();
		await save();
		expect((await find())?.id).toBeDefined();
	});
});
