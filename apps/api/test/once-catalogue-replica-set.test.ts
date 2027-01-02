import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	getMongoose,
	MongoMailboxAccessRepository,
	MongoMailboxRepository,
	MongoMediaAssetRepository,
} from '@saha-textile/adapters-db-mongo';
import { Mailbox, MediaAsset } from '@saha-textile/contracts';
import type { MailboxPort, MailboxTokenStore } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { MAILBOX_PORT, MAILBOX_TOKEN_STORE, MEDIA_JOB_QUEUE } from '../src/infra/tokens';
import { canRun, OWNER_ID, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { ask, copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { formKey, savesOnce } from './accuracy/saves-once';

/**
 * Products, the blog, photos, insights and saved replies: each save adds one record, however often its form is sent and
 * to whichever copy of the API (`savesOnce`).
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_once_catalogue_test -- pnpm --filter @saha-textile/api exec vitest run test/once-catalogue-replica-set.test.ts
 */
const DATABASE = 'saha_textile_once_catalogue_test';
const TODAY = '2026-11-20';
const { tant, kurta } = CATALOGUE;

describe.skipIf(!canRun())('saves of the catalogue, blog, media, insight and inbox pages', { timeout: 90_000 }, () => {
	let copies: [NestFastifyApplication, NestFastifyApplication];
	let person: SignedIn;
	let made = 0;
	const next = () => (made += 1);
	const jobs = vi.fn(async (_job: unknown) => undefined);
	/** The Gmail drafts there are, by id. */
	const drafts = new Set<string>();

	beforeAll(async () => {
		copies = (await copiesOn(DATABASE, 2)) as typeof copies;
		vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T06:00:00.000Z`) });
		// The picture worker is a program of its own.
		for (const copy of copies)
			vi.spyOn(copy.get(MEDIA_JOB_QUEUE, { strict: false }), 'enqueue').mockImplementation(jobs);
		// Gmail is asked by no test.
		for (const copy of copies) {
			const gmail = copy.get<MailboxPort>(MAILBOX_PORT, { strict: false });
			vi.spyOn(gmail, 'createDraft').mockImplementation(async () => {
				const draftId = `draft_${next()}`;
				drafts.add(draftId);
				return { draftId, version: '1', threadId: null };
			});
			vi.spyOn(gmail, 'deleteDraft').mockImplementation(async (_credentials, id) => void drafts.delete(id));
			vi.spyOn(copy.get<MailboxTokenStore>(MAILBOX_TOKEN_STORE, { strict: false }), 'get').mockResolvedValue(
				'r1',
			);
		}
		await addCatalogue();
		await new MongoMailboxRepository().save(
			Mailbox.parse({
				id: 'mbx_care',
				address: 'care@sahatextile.com',
				status: 'connected',
				sendAs: [{ address: 'care@sahatextile.com', displayName: 'Saha Textile' }],
			}),
		);
		await new MongoMailboxAccessRepository().replaceForMailbox(
			'mbx_care',
			[{ mailboxId: 'mbx_care', adminUserId: OWNER_ID, rights: ['read', 'send', 'settings'] }],
			0,
		);
		for (const id of ['med_loom', 'med_shop'])
			await new MongoMediaAssetRepository().create(
				MediaAsset.parse({
					id,
					kind: 'image',
					originalStorageKey: `media/${id}/original.jpg`,
					originalFormat: 'image/jpeg',
					originalByteSize: 2_000,
					slug: id.replace('_', '-'),
					displayName: `${id}.jpg`,
					processing: { state: 'ready' },
					status: 'live',
				}),
			);
		person = await signIn(copies[0], OWNER_ID);
	}, 300_000);
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await getMongoose().connection.dropDatabase();
		await copies[1].close();
		await shutDown(copies[0]);
	});

	const body = (save: { body?: unknown }) => save.body as Record<string, unknown>;
	const byMonth = {
		measure: 'sales',
		dim: 'month',
		split: null,
		type: 'bar',
		preset: 'this_fy',
		from: null,
		to: null,
		compare: 'none',
		filters: {},
		top: 10,
	};
	const card = (widget: string | null) => ({ id: 'card-1', widget, chartId: null, size: 'm' });

	savesOnce(
		() => ({ copies, person }),
		[
			{
				route: 'POST /admin/catalog/products',
				make: () => {
					const n = next();
					return {
						url: '/admin/catalog/products',
						body: {
							type: 'simple',
							sku: `ONCE-${n}`,
							title: { en: `Jamdani saree ${n}` },
							basePriceINR: 2_400,
						},
					};
				},
				changed: (save) => ({ ...save, body: { ...body(save), basePriceINR: 2_500 } }),
				// A name with nothing in it to make an address from.
				refused: (save) => ({ ...save, body: { ...body(save), title: { en: '!!!' } } }),
				numbered: true,
			},
			{
				route: 'POST /admin/catalog/products/bulk/duplicate',
				make: () => ({
					url: '/admin/catalog/products/bulk/duplicate',
					body: { ids: [tant.productId, kurta.productId], dryRun: false },
				}),
			},
			{
				route: 'POST /admin/catalog/product-drafts',
				make: () => ({
					url: '/admin/catalog/product-drafts',
					body: { kind: 'new', title: `Half a saree ${next()}`, form: { raw: { sku: '' } }, toFix: 3 },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), toFix: 2 } }),
			},
			{
				route: 'POST /admin/catalog/faq',
				make: () => ({
					url: '/admin/catalog/faq',
					body: { question: { en: `Do you ship abroad ${next()}?` }, answer: { en: 'Yes.' } },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), answer: { en: 'No.' } } }),
				// A live entry, as only that shows on its categories' pages: a draft may name any.
				refused: (save) => ({
					...save,
					body: {
						...{
							question: { en: 'Do you ship?', bn: 'আপনারা কি পাঠান?' },
							answer: { en: 'Yes.', bn: 'হ্যাঁ।' },
						},
						...{ status: 'live', scope: 'category', categoryIds: ['cat_unknown'] },
					},
				}),
			},
			{
				route: 'POST /admin/blog/posts',
				make: () => ({ url: '/admin/blog/posts', body: { title: { en: `How a jamdani is woven ${next()}` } } }),
				changed: (save) => ({ ...save, body: { ...body(save), featured: true } }),
				refused: (save) => ({ ...save, body: { ...body(save), categoryIds: ['cat_unknown'] } }),
			},
			{
				route: 'POST /admin/media/library/folders',
				// The same name each time: a second folder of it is "Looms (1)".
				make: () => ({ url: '/admin/media/library/folders', body: { name: 'Looms', parentId: null } }),
				changed: (save) => ({ ...save, body: { ...body(save), name: 'Weavers' } }),
				refused: (save) => ({ ...save, body: { ...body(save), name: 'a/b' } }),
			},
			{
				route: 'POST /admin/media/library/zips',
				make: () => ({
					url: '/admin/media/library/zips',
					body: { fileIds: ['med_loom'], folderIds: [], reservationId: `hold_${next()}` },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), fileIds: ['med_shop'] } }),
				refused: (save) => ({ ...save, body: { ...body(save), fileIds: ['med_unknown'] } }),
			},
			{
				route: 'POST /admin/media/profiles',
				make: () => ({
					url: '/admin/media/profiles',
					body: {
						name: 'Loom 2:3',
						shape: { width: 2, height: 3 },
						widths: { any: [400, 800] },
						quality: null,
						minSize: null,
						fills: ['crop'],
						maxBytes: 20_000_000,
						accepts: ['image/jpeg'],
						enabled: true,
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), quality: 80 } }),
			},
			{
				route: 'POST /admin/insights/notes',
				make: () => ({ url: '/admin/insights/notes', body: { day: '2026-11-19', text: `Rain ${next()}` } }),
				changed: (save) => ({ ...save, body: { ...body(save), text: 'Sun' } }),
				refused: (save) => ({ ...save, body: { ...body(save), day: '2027-11-19' } }),
			},
			{
				route: 'POST /admin/insights/charts',
				make: () => ({
					url: '/admin/insights/charts',
					body: { name: `By month ${next()}`, spec: byMonth },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), openTo: 'all' } }),
			},
			{
				route: 'POST /admin/insights/boards',
				make: () => ({
					url: '/admin/insights/boards',
					body: { name: `Monday ${next()}`, cards: [card('E2')] },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), cards: [card('E3')] } }),
				// A card that shows neither a ready-made chart nor a saved one.
				refused: (save) => ({ ...save, body: { ...body(save), cards: [card(null)] } }),
			},
			{
				route: 'POST /admin/inbox/:mailboxId/saved-replies',
				make: () => ({
					url: '/admin/inbox/mbx_care/saved-replies',
					body: { title: `Where is it ${next()}`, body: 'Your order ships in 3 days.', scope: 'shared' },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), body: 'Your order ships today.' } }),
			},
			{
				route: 'POST /admin/inbox/:mailboxId/send',
				make: () => ({
					url: '/admin/inbox/mbx_care/send',
					body: {
						from: 'care@sahatextile.com',
						to: ['priya@example.test'],
						subject: `Your order ${next()}`,
						body: 'It ships today.',
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), body: 'It ships tomorrow.' } }),
				refused: (save) => ({ ...save, body: { ...body(save), from: 'someone@example.test' } }),
			},
		],
	);

	it('writes a draft of changes over itself, however often it is sent and whatever was typed in between', async () => {
		const headers = formKey();
		const save = (title: string) =>
			ask(copies[0], person, {
				url: '/admin/catalog/product-drafts',
				body: { kind: 'edit', productId: tant.productId, title, form: { raw: { title } } },
				headers,
			});
		const [first, second] = [await save('Tant'), await save('Tant saree')];
		expect([first.refusal, second.refusal]).toEqual([null, null]);
		expect(second.body).toMatchObject({ id: (first.body as { id: string }).id, title: 'Tant saree' });
	});

	it('makes only the copy that failed when the same press is sent again', async () => {
		const headers = formKey();
		const copy = (ids: string[]) =>
			ask(copies[0], person, {
				url: '/admin/catalog/products/bulk/duplicate',
				body: { ids, dryRun: false },
				headers,
			});
		type Rows = { rows: { copyId: string | null; copySku: string | null }[] };
		// The first try got as far as the first product.
		const [one] = ((await copy([tant.productId])).body as Rows).rows;
		const [again, other] = ((await copy([tant.productId, kurta.productId])).body as Rows).rows;
		expect(again).toMatchObject({ copyId: one?.copyId, copySku: one?.copySku });
		expect(other?.copyId).toMatch(/^prd_/);
		expect(other?.copyId).not.toBe(one?.copyId);
	});

	it('leaves one draft in Gmail for a message sent twice at the same moment, however it was kept since', async () => {
		const headers = formKey();
		const mail = {
			from: 'care@sahatextile.com',
			to: ['priya@example.test'],
			subject: 'Your order',
			body: 'Today.',
		};
		const send = (copy: NestFastifyApplication, more: object = {}) =>
			ask(copy, person, { url: '/admin/inbox/mbx_care/send', body: { ...mail, ...more }, headers });
		drafts.clear();
		const [one, other] = await Promise.all(copies.map((copy) => send(copy)));
		expect([one?.refusal, other?.refusal]).toEqual([null, null]);
		expect(other?.body).toEqual(one?.body);
		expect([...drafts]).toEqual([(one?.body as { draftId: string }).draftId]);
		// The compose box saved itself to Gmail before Send was pressed again: it is the same message.
		expect((await send(copies[0], { draftId: 'draft_of_the_box' })).body).toEqual(one?.body);
	});

	it('hands a .zip to its worker once more when nobody knows whether the first call arrived', async () => {
		const headers = formKey();
		const zip = { url: '/admin/media/library/zips', body: { fileIds: ['med_loom'], folderIds: [] }, headers };
		const { id } = (await ask(copies[0], person, zip)).body as { id: string };
		jobs.mockClear();
		expect((await ask(copies[1], person, zip)).body).toMatchObject({ id, state: 'adding' });
		// The job is named after the .zip, so the queue takes the second call for the first.
		expect(jobs).toHaveBeenCalledExactlyOnceWith({ type: 'zip', zipId: id });
	});
});
