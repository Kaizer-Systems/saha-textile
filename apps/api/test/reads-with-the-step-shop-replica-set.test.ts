import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	MongoCashRepository,
	MongoInventoryCostLayerRepository,
	MongoNotificationTemplateRepository,
	MongoSeoRedirectRepository,
} from '@saha-textile/adapters-db-mongo';
import { AdminCategoryWrite } from '@saha-textile/contracts';
import { OLD_ADDRESSES_TURN } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { AdminNotificationsService } from '../src/admin/admin-notifications.service';
import { CatalogService } from '../src/catalog/catalog.service';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { bootOn, canRun, gstin, OWNER_ID, refusal, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { meanwhile } from './accuracy/meanwhile';
import { addPlace, sendStock } from './accuracy/moving';
import { oneStore, supplierOf } from './accuracy/one-store';
import { saveCategoryForm } from './category-form';

/**
 * What a step of the message texts, the shop's old addresses and a transfer judges by is read in the step's own
 * transaction, on the whole API and the replica set: another person's save at that moment is kept, or makes the step run
 * again, and a step finds what it wrote itself.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_reads_shop_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/reads-with-the-step-shop-replica-set.test.ts
 */
const DATABASE = 'saha_textile_reads_shop_test';
/** Longer than a save takes, shorter than a step waits for another. */
const A_MOMENT_MS = 1_500;

describe.skipIf(!canRun())('a step of the shop reads what it judges by with itself', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(() => shutDown(app));

	describe('a message’s texts, saved by two people at once', () => {
		const templates = new MongoNotificationTemplateRepository();
		const message = { key: 'order_packed', category: 'transactional', name: 'Order packed' } as const;
		/** A save of one row, made from the copy it names. */
		const upsert = (over: object, { updatedAt = null }: { updatedAt?: string | null } = {}) =>
			at(AdminNotificationsService).upsertTemplate(
				OWNER_ID,
				{ ...message, channel: 'sms', ...over, expectedUpdatedAt: updatedAt },
				null,
			);

		it('keeps the ID the other person typed on the same row', async () => {
			const read = await upsert({ dltHeaderId: 'SAHAT' });
			meanwhile(MongoNotificationTemplateRepository.prototype, 'findByKey', 'after', () =>
				upsert({ msg91SmsTemplateId: 'msg_1' }, read),
			);
			expect(await refusal(upsert({ dltTemplateId: 'dlt_1' }, read))).toBe('stale_revision');
			const theirs = await templates.findByKey(message.key, 'sms');
			expect(theirs).toMatchObject({ dltHeaderId: 'SAHAT', msg91SmsTemplateId: 'msg_1', dltTemplateId: null });
			const saved = await upsert({ dltTemplateId: 'dlt_1' }, theirs ?? {});
			expect(saved).toMatchObject({ dltHeaderId: 'SAHAT', msg91SmsTemplateId: 'msg_1', dltTemplateId: 'dlt_1' });
			expect(await templates.findByKey(message.key, 'sms')).toEqual(saved);
		});

		it('keeps the texts of a message whose name is changed in the form of all its boxes', async () => {
			const read = await upsert({ channel: 'email', emailTemplateId: 'mail_1' });
			const rename = ({ updatedAt = null }: { updatedAt?: string | null }) =>
				at(AdminNotificationsService).upsertMessage(
					OWNER_ID,
					{
						...{ ...message, name: 'Packed', sms: null, email: null, whatsappTemplateId: null },
						expectedUpdatedAt: updatedAt,
					},
					null,
				);
			let theirs = read;
			meanwhile(MongoNotificationTemplateRepository.prototype, 'findByKey', 'after', async () => {
				theirs = await upsert({ channel: 'email', emailSubject: { en: 'Your order is packed' } }, read);
			});
			expect(await refusal(rename(read))).toBe('stale_revision');
			expect(await templates.findByKey(message.key, 'email')).toEqual(theirs);
			await rename(theirs);
			expect(await templates.findByKey(message.key, 'email')).toMatchObject({
				name: 'Packed',
				emailTemplateId: 'mail_1',
				emailSubject: { en: 'Your order is packed' },
			});
		});
	});

	describe('old addresses, saved by two people at once', () => {
		const addresses = new MongoSeoRedirectRepository();
		const turns = () => new MongoCashRepository().turnsTaken(OLD_ADDRESSES_TURN);
		const lead = (sourcePath: string, targetPath: string) =>
			at(CatalogService).saveRedirect(
				{ sourcePath, targetPath, statusCode: 301, reason: 'manual', expectedUpdatedAt: null },
				OWNER_ID,
			);
		const target = async (path: string) => (await addresses.findBySource(path))?.targetPath;
		/** The other save, begun once mine has read the list: it is through at once, or waits until mine is saved. */
		const begunMeanwhile = (save: () => Promise<unknown>) => {
			let theirs: Promise<unknown> = Promise.resolve();
			meanwhile(MongoSeoRedirectRepository.prototype, 'list', 'after', () => {
				theirs = save();
				return Promise.race([theirs, new Promise((done) => setTimeout(done, A_MOMENT_MS))]);
			});
			return () => theirs;
		};

		it('never lead to each other', async () => {
			const theirs = begunMeanwhile(() => refusal(lead('/b', '/a')));
			await lead('/a', '/b');
			expect(await theirs()).toBe('redirect_would_loop');
			expect([await target('/a'), await target('/b')]).toEqual(['/b', undefined]);
		});

		it('lead straight to the last address, never over one between', async () => {
			const theirs = begunMeanwhile(() => lead('/second', '/third'));
			await lead('/first', '/second');
			await theirs();
			expect([await target('/first'), await target('/second')]).toEqual(['/third', '/third']);
		});

		it('of a moved category take their turn, and a save that changes no address takes none', async () => {
			const form = (name: string, slug: string) =>
				AdminCategoryWrite.parse({
					name: { en: name },
					description: {},
					seoTitle: {},
					seoDescription: {},
					slug,
					imageId: null,
					iconId: null,
					parentId: null,
					alsoUnder: [],
				});
			const save = (id: string | null, body: AdminCategoryWrite) =>
				saveCategoryForm(at(TaxonomyService), id, body);
			const { id } = await save(null, form('Silk', 'silk'));
			const before = await turns();
			await save(id, form('Silk sarees', 'silk'));
			expect(await turns()).toBe(before);

			const theirs = begunMeanwhile(() => lead('/collections/tussar', '/collections/silk'));
			await save(id, form('Silk sarees', 'pure-silk'));
			await theirs();
			expect([await target('/collections/tussar'), await target('/collections/silk')]).toEqual([
				'/collections/pure-silk',
				'/collections/pure-silk',
			]);
			expect(await turns()).toBeGreaterThan(before);
		});
	});

	it('sends one item on two lines, the second out of what the first one left', async () => {
		const { storeId } = await oneStore(app, '2026-04-01');
		const shop = await addPlace(app, 'Gariahat shop', 'GRH');
		await addCatalogue();
		const { id: supplierId } = await supplierOf(app, 'Phulia Weavers', {
			kind: 'regular',
			gstin: gstin('19', 'AAACP1234A'),
			pan: 'AAACP1234A',
		});
		const { variantId } = CATALOGUE.kurta;
		for (const [number, date, unitPriceINR] of [
			['PW-1', '2026-08-10', 1_000],
			['PW-2', '2026-08-11', 1_200],
		] as const)
			await buy(app, {
				supplierId,
				locationId: storeId,
				number,
				date,
				lines: [{ variantId, quantity: 3, unitPriceINR }],
			});
		const gone = await sendStock(app, {
			from: storeId,
			to: shop,
			lines: [
				{ variantId, quantity: 2 },
				{ variantId, quantity: 3 },
			],
		});
		expect(gone.lines.map((line) => line.valueINR)).toEqual([2_000, 3_400]);
		const left = await new MongoInventoryCostLayerRepository().listOpenLayers(variantId);
		expect(left.map((layer) => [layer.unitCostINR, layer.quantityRemaining])).toEqual([[1_200, 1]]);
	});
});
