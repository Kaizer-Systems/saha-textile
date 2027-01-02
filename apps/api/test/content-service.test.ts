import { NotFoundException } from '@nestjs/common';
import { HttpException } from '@nestjs/common';
import type { FaqUpdate } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { CatalogRateLimit } from '../src/catalog/catalog-rate-limit';
import {
	AdminFaqController,
	AdminQuestionsController,
	FaqController,
	QuestionsController,
} from '../src/catalog/content.controller';
import { ContentService } from '../src/catalog/content.service';
import type { PickedCategories } from '../src/catalog/picked-categories';
import { waitingMessagesInMemory, wholeRound } from './waiting-messages-copy';

const product = { id: 'prd_1', slug: 'red-saree', title: { en: 'Red saree', bn: 'লাল শাড়ি' } };

const build = (
	overrides: { withAll?: boolean; found?: unknown; repeat?: unknown; saved?: unknown; before?: unknown } = {},
) => {
	const products = {
		findBySlug: vi.fn(async () => (overrides.found === undefined ? product : overrides.found)),
		findById: vi.fn(async (_id: string): Promise<unknown> =>
			overrides.found === undefined ? product : overrides.found,
		),
	};
	const faqs = {
		resolveForSurface: vi.fn(async () => [
			{ id: 'f1', question: { en: 'Q' }, answer: { en: 'A' }, status: 'live' },
		]),
		list: vi.fn(async () => ({ items: ['row'], total: 1, page: 1, pageSize: 200 })),
		findById: vi.fn(async () => null),
		save: vi.fn(async (entry: unknown) => entry),
		deleteById: vi.fn(async () => {}),
	};
	const saved =
		overrides.saved === undefined
			? {
					id: 'q1',
					productId: 'prd_1',
					question: 'Does it come with a blouse piece?',
					askerEmail: 'a@example.test',
					userId: 'u1',
					status: 'answered',
				}
			: overrides.saved;
	const questions = {
		listAnsweredForProduct: vi.fn(async () => ({
			items: [
				{
					id: 'q1',
					productId: 'prd_1',
					question: 'Q?',
					askerName: 'A',
					askerEmail: 'a@example.test',
					isAnonymous: false,
					answer: 'Yes',
					answeredAt: '2026-11-06T00:00:00.000Z',
					status: 'answered',
				},
			],
		})),
		findPendingDuplicate: vi.fn(async () => overrides.repeat ?? null),
		create: vi.fn(async (row: unknown) => row),
		list: vi.fn(async () => ({
			items: [
				{ id: 'q1', productId: 'prd_1' },
				{ id: 'q2', productId: 'prd_gone' },
			],
			total: 2,
			page: 1,
			pageSize: 30,
		})),
		answer: vi.fn(async () => saved),
		findById: vi.fn(async (id: string) =>
			id === 'missing' ? null : (overrides.before ?? { id, productId: 'prd_1', status: 'pending' }),
		),
		updateStatus: vi.fn(async () => {}),
		deleteById: vi.fn(async () => {}),
	};
	const notifications = { send: vi.fn(async () => ({ status: 'sent' })) };
	const audit = { append: vi.fn(async () => {}) };
	const waiting = waitingMessagesInMemory();
	const service =
		overrides.withAll === false
			? new ContentService(products as never)
			: new ContentService(
					products as never,
					faqs as never,
					questions as never,
					notifications as never,
					audit as never,
					{ media: { shopOrigin: 'https://shop.example/' } } as never,
					undefined,
					undefined,
					waiting.service,
				);
	return { service, products, faqs, questions, notifications, audit, waiting };
};

const entry = { id: 'f1', scope: 'global', categoryIds: [], status: 'live' } as never;
/** What the form of an entry sends. */
const faqWrite = (over: Partial<FaqUpdate> = {}): FaqUpdate => ({
	...{ question: { en: 'Q' }, answer: { en: 'A' }, scope: 'global', categoryIds: [], productIds: [] },
	...{ status: 'draft', expectedUpdatedAt: null, ...over },
});
const ask = {
	productSlug: 'red-saree',
	question: 'Q?',
	askerName: 'A',
	askerEmail: 'a@example.test',
	isAnonymous: false,
};

describe('FAQ', () => {
	it('answers nothing without a store, and refuses a write', async () => {
		const { service } = build({ withAll: false });
		expect(await service.publicFaq({})).toEqual([]);
		expect(await service.adminFaq()).toMatchObject({ items: [], total: 0 });
		await expect(service.addFaq(entry, 'a')).rejects.toBeInstanceOf(NotFoundException);
		await expect(service.saveFaq('f1', faqWrite(), 'a')).rejects.toThrow('FAQ is unavailable');
		await expect(service.removeFaq('f1', 'a')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('passes the page context and shows only the words', async () => {
		const { service, faqs } = build();
		expect(await service.publicFaq({ productId: 'p', categoryId: 'c' })).toEqual([
			{ id: 'f1', question: { en: 'Q' }, answer: { en: 'A' } },
		]);
		expect(faqs.resolveForSurface).toHaveBeenCalledWith({ productId: 'p', categoryIds: ['c'] });
		await service.publicFaq({});
		expect(faqs.resolveForSurface).toHaveBeenLastCalledWith({ productId: undefined, categoryIds: [] });
	});

	it('audits saves and removals', async () => {
		const { service, audit } = build();
		await service.addFaq(entry, 'a1');
		await service.removeFaq('f1', null);
		expect(audit.append.mock.calls.map((call: unknown[]) => (call[0] as { action: string }).action)).toEqual([
			'catalog.faq.save',
			'catalog.faq.remove',
		]);
		expect((await service.adminFaq()).items).toEqual(['row']);
	});

	it('works without an audit log', async () => {
		const faqs = { findById: async () => null, save: vi.fn(async (row: unknown) => row) };
		const service = new ContentService({} as never, faqs as never);
		await expect(service.addFaq(entry, 'a')).resolves.toBe(entry);
	});

	it('saves an entry over the copy the form was filled from, and refuses an older one or one deleted since', async () => {
		const updatedAt = '2027-01-01T04:30:00.000Z';
		const stored = { ...faqWrite(), id: 'f1', displayOrder: 4, updatedAt };
		const faqs = {
			findById: vi.fn(async (): Promise<unknown> => stored),
			save: vi.fn(async (row: unknown) => row),
		};
		const service = new ContentService({} as never, faqs as never);
		const words = { question: { en: 'Do you ship?' } };
		const older = { response: { issues: [{ code: 'stale_revision', path: 'expectedUpdatedAt' }] } };
		await expect(service.saveFaq('f1', faqWrite(words), 'a')).rejects.toMatchObject(older);
		const saved = await service.saveFaq('f1', faqWrite({ ...words, expectedUpdatedAt: updatedAt }), 'a');
		expect(saved).toMatchObject({ ...words, id: 'f1', displayOrder: 4 });
		expect(saved).not.toHaveProperty('expectedUpdatedAt');
		const first = faqWrite({ displayOrder: 1, expectedUpdatedAt: updatedAt });
		expect(await service.saveFaq('f1', first, 'a')).toMatchObject({ displayOrder: 1 });
		faqs.findById.mockResolvedValue(null);
		await expect(service.saveFaq('f1', first, 'a')).rejects.toMatchObject({
			response: { issues: [{ code: 'question_not_found' }] },
		});
		expect(faqs.save).toHaveBeenCalledTimes(2);
	});

	it('loses a category that was deleted before the save, unless it is newly picked or the only one', async () => {
		const named = (...categoryIds: string[]) => faqWrite({ scope: 'category', categoryIds, status: 'live' });
		const stored = { ...named('silk', 'gone'), id: 'f1', displayOrder: 0 };
		const faqs = {
			findById: vi.fn(async (): Promise<unknown> => stored),
			save: vi.fn(async (row: unknown) => row),
		};
		const picked = {
			holding: async (
				ids: readonly string[],
				whenGone: (gone: string[]) => Error | null,
				save: (gone: readonly string[]) => Promise<unknown>,
			) => {
				const gone = ids.filter((id) => id !== 'silk');
				const refusal = gone.length ? whenGone(gone) : null;
				if (refusal) throw refusal;
				return save(gone);
			},
		};
		const service = new ContentService(
			{} as never,
			faqs as never,
			null,
			null,
			null,
			null,
			picked as unknown as PickedCategories,
		);
		expect(await service.saveFaq('f1', named('silk', 'gone'), 'a')).toMatchObject({ categoryIds: ['silk'] });
		const refused = { response: { issues: [{ code: 'picked_category_not_found', path: 'categoryIds' }] } };
		for (const write of [named('silk', 'linen'), named('gone')])
			await expect(service.saveFaq('f1', write, 'a')).rejects.toMatchObject(refused);
		// A new entry has picked every category it names.
		await expect(service.addFaq(stored, 'a')).rejects.toMatchObject(refused);
		expect(faqs.save).toHaveBeenCalledOnce();
	});
});

describe('product questions', () => {
	it('answers nothing without a store, a slug or a product', async () => {
		expect(await build({ withAll: false }).service.publicQuestions('red-saree')).toEqual([]);
		expect(await build().service.publicQuestions('')).toEqual([]);
		expect(await build({ found: null }).service.publicQuestions('red-saree')).toEqual([]);
	});

	it('hides the asker email', async () => {
		const rows = await build().service.publicQuestions('red-saree');
		expect(JSON.stringify(rows)).not.toContain('a@example.test');
	});

	it('refuses to take a question it cannot store', async () => {
		await expect(build({ withAll: false }).service.ask(ask, null)).rejects.toThrow('Questions are unavailable');
		await expect(build({ found: null }).service.ask(ask, null)).rejects.toMatchObject({
			response: { issues: [{ code: 'product_not_found' }] },
		});
	});

	it('stores a new question, and answers a repeat with the first row', async () => {
		const { service, questions } = build();
		const created = await service.ask(ask, 'u1');
		expect(created.status).toBe('pending');
		expect(questions.create).toHaveBeenCalledTimes(1);
		const repeat = build({ repeat: { id: 'first' } });
		expect(await repeat.service.ask(ask, null)).toEqual({ id: 'first', status: 'pending' });
		expect(repeat.questions.create).not.toHaveBeenCalled();
	});

	it('lists for the admin with each product name, or nothing without a store', async () => {
		const { service, products, questions } = build();
		products.findById.mockImplementation(async (id: string) => (id === 'prd_1' ? product : null));
		const page = await service.adminQuestions({ status: 'pending', search: ' saree ', page: 1, pageSize: 30 });
		expect(questions.list).toHaveBeenCalledWith({ status: 'pending', search: ' saree ', page: 1, pageSize: 30 });
		expect(page.items).toEqual([
			{ question: { id: 'q1', productId: 'prd_1' }, productName: 'Red saree', productSlug: 'red-saree' },
			{ question: { id: 'q2', productId: 'prd_gone' }, productName: null, productSlug: null },
		]);
		await service.adminQuestions({ search: '', page: 2, pageSize: 10 });
		expect(questions.list).toHaveBeenLastCalledWith({
			status: undefined,
			search: undefined,
			page: 2,
			pageSize: 10,
		});
		expect(await build({ withAll: false }).service.adminQuestions({ page: 3, pageSize: 5 })).toEqual({
			items: [],
			total: 0,
			page: 3,
			pageSize: 5,
		});
	});

	it('rejects and deletes a question, recording who did it', async () => {
		const { service, questions, audit } = build();
		expect(await service.reject('q1', 'a')).toEqual({ id: 'q1', status: 'rejected' });
		expect(questions.updateStatus).toHaveBeenCalledWith('q1', 'rejected');
		await service.removeQuestion('q1', null);
		expect(questions.deleteById).toHaveBeenCalledWith('q1');
		expect(audit.append).toHaveBeenCalledTimes(2);
		await expect(service.reject('missing', 'a')).rejects.toMatchObject({
			response: { issues: [{ code: 'question_not_found' }] },
		});
		await expect(build({ withAll: false }).service.removeQuestion('q1', 'a')).rejects.toMatchObject({
			response: { issues: [{ code: 'question_not_found' }] },
		});
	});

	it('does not email again when an answer is corrected', async () => {
		const { service, notifications, waiting } = build({ before: { id: 'q1', status: 'answered' } });
		expect((await service.answer('q1', 'Better answer', 'a')).emailStatus).toBe('not_sent');
		expect(notifications.send).not.toHaveBeenCalled();
		expect(waiting.rows.size).toBe(0);
	});

	it('refuses an answer it cannot record', async () => {
		await expect(build({ withAll: false }).service.answer('q1', 'Yes', 'a')).rejects.toThrow(
			'Questions are unavailable',
		);
		await expect(build().service.answer('q1', 'Yes', null)).rejects.toThrow('Sign in to answer');
		await expect(build({ saved: null }).service.answer('q1', 'Yes', 'a')).rejects.toMatchObject({
			response: { issues: [{ code: 'question_not_found' }] },
		});
	});

	it('emails the asker once', async () => {
		const { service, notifications, audit, waiting } = build();
		expect(await service.answer('q1', 'Yes', 'a')).toEqual({ id: 'q1', status: 'answered', emailStatus: 'sent' });
		expect(waiting.rows.size).toBe(0);
		expect(notifications.send).toHaveBeenCalledWith(
			expect.objectContaining({
				templateKey: 'product_question_answered',
				userId: 'u1',
				idempotencyKey: 'question-answer:q1',
				// What the registered template reads: the product's name, the question, and the whole page address.
				variables: {
					product_name: 'Red saree',
					question: 'Does it come with a blouse piece?',
					product_url: 'https://shop.example/en/product/red-saree',
				},
			}),
		);
		expect(audit.append).toHaveBeenCalledTimes(1);
	});

	it('says "sent" only when the email went', async () => {
		const went = async (status: string) => {
			const { service, notifications, waiting } = build();
			notifications.send.mockResolvedValue({ status });
			return [(await service.answer('q1', 'Yes', 'a')).emailStatus, waiting.rows.size];
		};
		expect(await went('failed')).toEqual(['failed', 0]);
		expect(await went('suppressed_use_disabled')).toEqual(['not_sent', 0]);
		// Another copy is sending it: nobody knows yet.
		expect(await went('queued')).toEqual(['waiting', 1]);
	});

	it('still answers when the email fails, the asker is a guest, or the product is gone', async () => {
		const failing = build();
		failing.notifications.send.mockRejectedValue(new Error('no template'));
		expect((await failing.service.answer('q1', 'Yes', 'a')).emailStatus).toBe('waiting');
		// Ours could not: the next round tries it again.
		expect([...failing.waiting.rows.keys()]).toEqual(['question_answer:q1']);
		const guest = build({
			saved: { id: 'q1', productId: 'prd_1', question: 'Q?', askerEmail: 'a@example.test', userId: null },
		});
		await guest.service.answer('q1', 'Yes', 'a');
		expect(guest.notifications.send).toHaveBeenCalledWith(expect.objectContaining({ userId: undefined }));
		// A product deleted since: no page to read the answer on, so no email.
		const gone = build({ found: null });
		expect((await gone.service.answer('q1', 'Yes', 'a')).emailStatus).toBe('not_sent');
		expect(gone.notifications.send).not.toHaveBeenCalled();
		expect(gone.waiting.rows.size).toBe(0);
	});

	describe('whose email a stopped server left behind', () => {
		const answered = {
			id: 'q1',
			productId: 'prd_1',
			question: 'Q?',
			askerEmail: 'a@example.test',
			status: 'answered',
		};
		/** The answer is saved and its email written down; what the question reads then is `now`. */
		const left = async (now: unknown) => {
			const made = build();
			made.notifications.send.mockRejectedValueOnce(new Error('the server stopped'));
			await made.service.answer('q1', 'Yes', 'a');
			made.questions.findById.mockResolvedValue(now as never);
			made.notifications.send.mockClear();
			const round = async () => {
				for (const row of made.waiting.rows.values()) row.heldUntil = 0;
				await made.waiting.service.round(wholeRound);
				return [made.notifications.send.mock.calls.length, made.waiting.rows.size];
			};
			return { ...made, round };
		};

		it('sends it in the next round, once', async () => {
			const { round } = await left(answered);
			expect(await round()).toEqual([1, 0]);
			expect(await round()).toEqual([1, 0]);
		});

		it('sends nothing for a question hidden or deleted meanwhile', async () => {
			expect(await (await left({ ...answered, status: 'rejected' })).round()).toEqual([0, 0]);
			expect(await (await left(null)).round()).toEqual([0, 0]);
		});

		it('leaves it to the copy that is sending it', async () => {
			const { round, service, notifications } = await left(answered);
			notifications.send.mockResolvedValue({ status: 'queued' });
			expect(await round()).toEqual([1, 1]);
			expect((await service.answer('q1', 'Yes', 'a')).emailStatus).toBe('not_sent');
		});

		it('has nothing to send where no questions are kept', async () => {
			const waiting = waitingMessagesInMemory();
			const wired = [undefined, undefined, undefined, undefined, undefined, undefined, undefined] as const;
			expect(new ContentService({} as never, ...wired, waiting.service)).toBeDefined();
			await waiting.service.keep(
				{ id: 'question_answer:q1', kind: 'question_answer', recordId: 'q1', about: {} },
				{},
			);
			await waiting.service.send({
				id: 'question_answer:q1',
				kind: 'question_answer',
				recordId: 'q1',
				about: {},
			});
			expect(waiting.rows.size).toBe(0);
		});
	});

	it('links to the page alone on a computer with no shop address', async () => {
		const questions = {
			answer: vi.fn(async () => ({ id: 'q1', productId: 'prd_1', question: 'Q?', askerEmail: 'a@example.test' })),
			findById: vi.fn(async () => null),
		};
		const notifications = { send: vi.fn(async () => ({ status: 'sent' })) };
		const products = { findById: vi.fn(async () => product) };
		const service = new ContentService(products as never, null, questions as never, notifications as never);
		expect((await service.answer('q1', 'Yes', 'a')).emailStatus).toBe('sent');
		expect(notifications.send).toHaveBeenCalledWith(
			expect.objectContaining({ variables: expect.objectContaining({ product_url: '/en/product/red-saree' }) }),
		);
	});

	it('still answers when no notifier is wired in', async () => {
		const questions = {
			answer: vi.fn(async () => ({ id: 'q1', productId: 'p', status: 'answered' })),
			findById: vi.fn(async () => null),
		};
		const service = new ContentService({} as never, null, questions as never);
		expect((await service.answer('q1', 'Yes', 'a')).emailStatus).toBe('not_sent');
	});
});

describe('content controllers', () => {
	const service = () => ({
		publicFaq: vi.fn(async () => 'faq'),
		adminFaq: vi.fn(async () => 'admin-faq'),
		removeFaq: vi.fn(async () => undefined),
		addFaq: vi.fn(async (row: unknown) => row),
		saveFaq: vi.fn(async () => 'saved'),
		publicQuestions: vi.fn(async () => 'questions'),
		ask: vi.fn(async () => 'asked'),
		adminQuestions: vi.fn(async () => 'admin-questions'),
		answer: vi.fn(async () => 'answered'),
		reject: vi.fn(async () => 'rejected'),
		removeQuestion: vi.fn(async () => undefined),
	});
	const signedIn = { userId: 'u1' } as never;
	const limits = () => ({ enforce: vi.fn(async () => {}) });

	it('reads FAQ for a page', async () => {
		const content = service();
		expect(await new FaqController(content as never).list('p', 'c')).toBe('faq');
		expect(content.publicFaq).toHaveBeenCalledWith({ productId: 'p', categoryId: 'c' });
	});

	it('passes the actor on admin FAQ work, and mints an id', async () => {
		const content = service();
		const controller = new AdminFaqController(content as never);
		expect(await controller.list()).toBe('admin-faq');
		await controller.remove('f1', signedIn);
		await controller.remove('f1', undefined);
		expect(content.removeFaq).toHaveBeenNthCalledWith(1, 'f1', 'u1');
		expect(content.removeFaq).toHaveBeenNthCalledWith(2, 'f1', null);
		const body = {
			question: { en: 'Q' },
			answer: { en: 'A' },
			scope: 'global',
			categoryIds: [],
			productIds: [],
			status: 'draft',
			displayOrder: 0,
		};
		expect(await controller.add(body as never, undefined)).toEqual({ id: expect.stringMatching(/^faq_/) });
		expect(content.addFaq).toHaveBeenLastCalledWith(expect.objectContaining(body), null);
		await controller.add(body as never, signedIn);
		expect(content.addFaq).toHaveBeenLastCalledWith(expect.objectContaining(body), 'u1');
		for (const [who, actor] of [
			[signedIn, 'u1'],
			[undefined, null],
		] as const) {
			expect(await controller.save('faq_1', faqWrite(), who)).toBe('saved');
			expect(content.saveFaq).toHaveBeenLastCalledWith('faq_1', faqWrite(), actor);
		}
	});

	it('rate limits a question by person, or by email for a guest', async () => {
		const content = service();
		const limit = limits();
		const controller = new QuestionsController(content as never, limit as never);
		expect(await controller.list('red-saree')).toBe('questions');
		await controller.list();
		expect(content.publicQuestions).toHaveBeenLastCalledWith('');
		const request = { ip: '1.2.3.4' } as never;
		await controller.ask({ ...ask, askerEmail: 'A@Example.test' } as never, undefined, request);
		expect(limit.enforce).toHaveBeenLastCalledWith('product_question', {
			identifier: 'a@example.test',
			ip: '1.2.3.4',
		});
		expect(content.ask).toHaveBeenLastCalledWith(expect.anything(), null);
		await controller.ask(ask as never, signedIn, request);
		expect(limit.enforce).toHaveBeenLastCalledWith('product_question', { identifier: 'u1', ip: '1.2.3.4' });
		expect(content.ask).toHaveBeenLastCalledWith(expect.anything(), 'u1');
	});

	it('answers as the signed-in admin', async () => {
		const content = service();
		const controller = new AdminQuestionsController(content as never);
		const query = { page: 1, pageSize: 30 };
		expect(await controller.list(query)).toBe('admin-questions');
		expect(content.adminQuestions).toHaveBeenCalledWith(query);
		expect(await controller.reject('q1', signedIn)).toBe('rejected');
		expect(content.reject).toHaveBeenCalledWith('q1', 'u1');
		await controller.remove('q1', undefined);
		expect(content.removeQuestion).toHaveBeenCalledWith('q1', null);
		await controller.answer('q1', { answer: 'Yes' } as never, signedIn);
		await controller.answer('q1', { answer: 'Yes' } as never, undefined);
		expect(content.answer).toHaveBeenNthCalledWith(1, 'q1', 'Yes', 'u1');
		expect(content.answer).toHaveBeenNthCalledWith(2, 'q1', 'Yes', null);
	});
});

describe('CatalogRateLimit', () => {
	it('lets a request through, and answers 429 when the limit is reached', async () => {
		const auth = { consumeRateLimit: vi.fn(async () => ({ allowed: true })) };
		const limit = new CatalogRateLimit(auth as never);
		await expect(limit.enforce('catalog_search', { ip: '1.2.3.4' })).resolves.toBeUndefined();
		auth.consumeRateLimit.mockResolvedValue({ allowed: false });
		const error = await limit.enforce('catalog_search', { ip: '1.2.3.4' }).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(HttpException);
		expect((error as HttpException).getStatus()).toBe(429);
	});
});
