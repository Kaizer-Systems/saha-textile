import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CategoryPlacementModel,
	MongoCategoryPlacementRepository,
	MongoCategoryRepository,
	MongoSeoRedirectRepository,
} from '@saha-textile/adapters-db-mongo';
import { AdminCategoryWrite } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { bootOn, canRun, service, shutDown } from './accuracy/boot';
import { saveCategoryForm } from './category-form';

/**
 * A category given a new parent and a new address in one save, with a category under it: every place in the menu follows
 * both, on the whole API and the replica set.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_category_move_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/category-move-replica-set.test.ts
 */
const DATABASE = process.env.MONGODB_DB_NAME ?? 'saha_textile_category_move_test';

describe.skipIf(!canRun())('a category moved and given a new address in one save', () => {
	let app: NestFastifyApplication;
	const placements = new MongoCategoryPlacementRepository();
	const form = (name: string, slug: string, parentId: string | null) =>
		AdminCategoryWrite.parse({
			name: { en: name },
			description: {},
			seoTitle: {},
			seoDescription: {},
			slug,
			imageId: null,
			iconId: null,
			parentId,
			alsoUnder: [],
		});
	const save = (id: string | null, body: AdminCategoryWrite) =>
		saveCategoryForm(service(app, TaxonomyService), id, body);
	const added = async (...given: Parameters<typeof form>) => (await save(null, form(...given))).id;
	/** The main place of a category, with the path key the shop finds it by. */
	const place = async (categoryId: string) => {
		const { pathCategoryIds, pathSlugs, parentCategoryId, depth, id } =
			(await placements.findCanonical(categoryId))!;
		const { pathKey } = (await CategoryPlacementModel.findById(id).lean<{ pathKey: string }>().exec())!;
		return { parentCategoryId, pathCategoryIds, pathSlugs, pathKey, depth };
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
	}, 240_000);
	afterAll(() => shutDown(app));

	it('takes its new place with the category under it, and the old addresses lead to the new ones', async () => {
		const from = await added('Festive', 'festive', null);
		const under = await added('Weaves', 'weaves', null);
		const to = await added('Handloom', 'handloom', under);
		const moved = await added('Silk', 'silk', from);
		const child = await added('Tussar', 'tussar', moved);

		await save(moved, form('Silk', 'pure-silk', to));

		expect(await new MongoCategoryRepository().findById(moved)).toMatchObject({ parentId: to, slug: 'pure-silk' });
		expect(await place(moved)).toEqual({
			parentCategoryId: to,
			pathCategoryIds: [under, to, moved],
			pathSlugs: ['weaves', 'handloom', 'pure-silk'],
			pathKey: 'weaves/handloom/pure-silk',
			depth: 2,
		});
		expect(await place(child)).toEqual({
			parentCategoryId: moved,
			pathCategoryIds: [under, to, moved, child],
			pathSlugs: ['weaves', 'handloom', 'pure-silk', 'tussar'],
			pathKey: 'weaves/handloom/pure-silk/tussar',
			depth: 3,
		});
		const redirects = new MongoSeoRedirectRepository();
		expect(await redirects.findBySource('/collections/festive/silk')).toMatchObject({
			statusCode: 301,
			targetPath: '/collections/weaves/handloom/pure-silk',
		});
		expect(await redirects.findBySource('/collections/festive/silk/tussar')).toMatchObject({
			statusCode: 301,
			targetPath: '/collections/weaves/handloom/pure-silk/tussar',
		});
	});
});
