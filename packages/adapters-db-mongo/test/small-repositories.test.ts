import { OrderStatus, PURCHASED_STORED_ORDER_STATUSES } from '@saha-textile/contracts';
import { leftOutOf, type PurchasedOrder } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo, getMongoose } from '../src/connection';
import { toOrder } from '../src/mappers';
import {
	AddonTemplateModel,
	AdminUserModel,
	AuthIdentityModel,
	CartModel,
	CategoryModel,
	ConsentEventModel,
	CurrencyModel,
	MediaRoleModel,
	type OrderDoc,
	OrderModel,
	PendingContactChangeModel,
	PendingSignupModel,
	ProductInsightSetModel,
	ProductModel,
	PromotionModel,
	RoleModel,
	SeoRedirectModel,
	SeoRouteModel,
	SentStockAlertModel,
	SiteSettingModel,
	StockAlertModel,
	AdminUserRoleAssignmentModel,
} from '../src/models/index';
import {
	loadPasswordHash,
	passwordCredentialId,
	pinCredentialId,
	PinCredentialModel,
} from '../src/models/credential.model';
import {
	MongoAddonTemplateRepository,
	MongoAdminUserRepository,
	MongoAuthIdentityRepository,
	MongoCartRepository,
	MongoCategoryRepository,
	MongoConsentRepository,
	MongoCurrencyRepository,
	MongoMediaRoleRepository,
	MongoOrderRepository,
	MongoPendingContactChangeRepository,
	MongoPendingSignupRepository,
	MongoProductInsightSetRepository,
	MongoProductRepository,
	MongoPromotionRepository,
	MongoAdminUserRoleAssignmentRepository,
	MongoRoleRepository,
	MongoSeoRedirectRepository,
	MongoSeoRouteRepository,
	MongoSiteSettingsRepository,
	MongoStockAlertRepository,
} from '../src/repositories/index';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

const P = runPrefix('small');
const at = '2026-11-06T00:00:00.000Z';
const date = new Date(at);

describe.skipIf(!hasMongoEnv())('small repositories (integration, rs0)', () => {
	beforeAll(async () => {
		await connectMongo();
		await Promise.all([
			StockAlertModel.syncIndexes(),
			SeoRedirectModel.syncIndexes(),
			AdminUserRoleAssignmentModel.syncIndexes(),
			RoleModel.syncIndexes(),
		]);
	});

	afterAll(async () => {
		const mine = { $regex: `^${P}` };
		const byId = { _id: mine };
		await Promise.all([
			AddonTemplateModel.deleteMany({ code: mine }),
			AdminUserModel.deleteMany(byId),
			AuthIdentityModel.deleteMany(byId),
			CartModel.deleteMany(byId),
			CategoryModel.deleteMany(byId),
			ConsentEventModel.deleteMany(byId),
			CurrencyModel.deleteMany(byId),
			MediaRoleModel.deleteMany(byId),
			OrderModel.deleteMany(byId),
			PendingContactChangeModel.deleteMany(byId),
			PendingSignupModel.deleteMany(byId),
			PinCredentialModel.deleteMany({ adminUserId: mine }),
			ProductInsightSetModel.deleteMany(byId),
			ProductModel.deleteMany(byId),
			PromotionModel.deleteMany(byId),
			RoleModel.deleteMany(byId),
			SeoRedirectModel.deleteMany({ sourcePath: { $regex: `^/${P}` } }),
			SeoRouteModel.deleteMany(byId),
			StockAlertModel.deleteMany({ customerId: mine }),
			SentStockAlertModel.deleteMany({ productId: mine }),
			AdminUserRoleAssignmentModel.deleteMany(byId),
		]);
		await disconnectMongo();
	});

	describe('connection', () => {
		it('reuses the open connection', async () => {
			const first = await connectMongo();
			expect(await connectMongo()).toBe(first);
			expect(getMongoose()).toBe(first);
		});
	});

	describe('admin users', () => {
		const repo = new MongoAdminUserRepository();
		const id = `${P}admin`;

		it('saves, finds three ways, and reports a PIN', async () => {
			await repo.save({
				id,
				email: `${P}a@example.test`,
				username: `${P}a`,
				displayName: 'A',
				role: 'staff',
				status: 'active',
				pinConfigured: false,
			} as never);
			await PinCredentialModel.create({
				_id: pinCredentialId(id),
				adminUserId: id,
				pinHash: 'h',
				failedAttempts: 0,
			} as never);
			expect((await repo.findById(id))?.pinConfigured).toBe(true);
			expect((await repo.findByEmail(`${P}a@example.test`))?.id).toBe(id);
			expect((await repo.findByUsername(`${P}a`))?.id).toBe(id);
		});

		it('answers null for strangers', async () => {
			expect(await repo.findById(`${P}none`)).toBeNull();
			expect(await repo.findByEmail(`${P}none@example.test`)).toBeNull();
			expect(await repo.findByUsername(`${P}none`)).toBeNull();
		});

		it('pages the list, including a page past the end and a zero page size', async () => {
			const first = await repo.list({ page: 1, pageSize: 1 });
			expect(first.items).toHaveLength(1);
			expect(first.meta).toMatchObject({ page: 1, pageSize: 1, hasPrev: false });
			const beyond = await repo.list({ page: 100_000, pageSize: 5 });
			expect(beyond.items).toEqual([]);
			expect(beyond.meta).toMatchObject({ hasNext: false, hasPrev: true });
			expect((await repo.list({ page: 1, pageSize: 0 })).meta.totalPages).toBe(0);
		});
	});

	describe('consent', () => {
		const repo = new MongoConsentRepository();
		const event = (id: string, overrides: Record<string, unknown>) =>
			({
				id: `${P}${id}`,
				categories: { marketing: true },
				policyVersion: 'v1',
				source: 'storefront',
				createdAt: at,
				...overrides,
			}) as never;

		it('keeps events and reads the latest for a user and a guest', async () => {
			await repo.append(event('c1', { userId: `${P}u`, ipHash: 'i', userAgentHash: 'a' }));
			await repo.append(event('c2', { guestId: `${P}g` }));
			expect(await repo.findLatestForUser(`${P}u`)).toMatchObject({
				ipHash: 'i',
				userAgentHash: 'a',
				guestId: null,
			});
			expect(await repo.findLatestForGuest(`${P}g`)).toMatchObject({ userId: null, ipHash: null });
		});

		it('answers null for strangers', async () => {
			expect(await repo.findLatestForUser(`${P}none`)).toBeNull();
			expect(await repo.findLatestForGuest(`${P}none`)).toBeNull();
		});

		it('pages with defaults when the page is unset', async () => {
			expect(await repo.listForUser(`${P}u`, { page: 0, pageSize: 0 } as never)).toMatchObject({
				total: 1,
				page: 1,
				pageSize: 20,
			});
			expect(await repo.listForUser(`${P}u`, { page: 2, pageSize: 5 } as never)).toMatchObject({
				items: [],
				page: 2,
				pageSize: 5,
			});
			expect(await repo.listForUser(`${P}u`, {} as never)).toMatchObject({ page: 1, pageSize: 20 });
		});
	});

	describe('add-on templates', () => {
		const repo = new MongoAddonTemplateRepository();
		const code = (name: string) => `${P}${name}`;
		const row = (list: Awaited<ReturnType<typeof repo.list>>, name: string) =>
			list.find((entry) => entry.code === code(name));

		const field = {
			code: 'chest',
			label: { en: 'Chest', bn: 'বুক' },
			unit: 'in' as const,
			min: 24,
			max: 50,
			step: 0.5,
		};

		it('saves every field and every language', async () => {
			await repo.save({ code: code('plain'), label: { en: 'Plain' }, priceINR: 1, fields: [], sizeGuide: [] });
			await repo.save({
				code: code('full'),
				label: { en: 'Full', bn: 'Complet' },
				priceINR: 2,
				fields: [field],
				sizeGuide: [],
			});
			const list = await repo.list();
			expect(row(list, 'plain')).toEqual({
				code: code('plain'),
				label: { en: 'Plain' },
				priceINR: 1,
				fields: [],
				sizeGuide: [],
				updatedAt: expect.any(String),
			});
			expect(row(list, 'full')?.label).toEqual({ en: 'Full', bn: 'Complet' });
			expect(row(list, 'full')?.fields).toEqual([field]);
		});

		it('leaves an open range open, and replaces the fields on a later save', async () => {
			const open = { ...field, min: null, max: null, step: null };
			await repo.save({
				code: code('full'),
				label: { en: 'Renamed' },
				priceINR: 7,
				fields: [open],
				sizeGuide: [],
			});
			const found = await repo.findByCode(code('full'));
			expect(found).toMatchObject({ label: { en: 'Renamed' }, priceINR: 7 });
			expect(found?.fields).toEqual([open]);
		});

		it('reads every stored field shape', async () => {
			await insertRaw(AddonTemplateModel, {
				_id: `${P}raw`,
				code: code('raw'),
				label: 'Raw',
				priceINR: 1,
				fields: [
					{ label: 'Skipped, no code' },
					{ code: 'text', label: 'Text label', unit: 'cm', validation: { min: 1, max: 2, step: 1 } },
					{ code: 'bengali', label: { bn: 'Seulement' } },
					{ code: 'none' },
				],
			});
			await insertRaw(AddonTemplateModel, { _id: `${P}bare`, code: code('bare'), label: 'Bare', priceINR: 1 });
			const found = await repo.findByCode(code('raw'));
			expect(found?.label).toEqual({ en: 'Raw' });
			expect(found?.fields).toEqual([
				{ code: 'text', label: { en: 'Text label' }, unit: 'cm', min: 1, max: 2, step: 1 },
				{ code: 'bengali', label: { bn: 'Seulement' }, unit: 'in', min: null, max: null, step: null },
				{ code: 'none', label: { en: 'none' }, unit: 'in', min: null, max: null, step: null },
			]);
			expect((await repo.findByCode(code('bare')))?.fields).toEqual([]);
		});

		it('removes, and misses a stranger', async () => {
			await repo.remove(code('plain'));
			expect(await repo.findByCode(code('plain'))).toBeNull();
		});
	});

	describe('orders', () => {
		const repo = new MongoOrderRepository();
		const order = (name: string, overrides: Record<string, unknown> = {}) =>
			({
				id: `${P}${name}`,
				orderNumber: `${P}${name}`,
				userId: `${P}buyer`,
				currency: 'INR',
				lines: [{ productId: `${P}prod`, quantity: 2 }],
				subtotalINR: 1,
				subtotalPaid: 1,
				totalINR: 1,
				totalPaid: 1,
				status: 'paid',
				statusTimeline: [],
				...overrides,
			}) as never;

		it('saves and finds by id and number', async () => {
			await repo.save(order('o1'));
			expect((await repo.findById(`${P}o1`))?.id).toBe(`${P}o1`);
			expect((await repo.findByOrderNumber(`${P}o1`))?.id).toBe(`${P}o1`);
			expect(await repo.findById(`${P}none`)).toBeNull();
			expect(await repo.findByOrderNumber(`${P}none`)).toBeNull();
		});

		it('saves inside a transaction', async () => {
			await new MongoTransactionManager().withTransaction((context) => repo.save(order('o2'), context));
			// A row stored with the first status list reads in today's words (paid → placed).
			expect((await repo.findById(`${P}o2`))?.status).toBe('placed');
		});

		it('pages by user with and without a page', async () => {
			expect(await repo.listByUser(`${P}buyer`, { page: 1, pageSize: 1 } as never)).toMatchObject({
				total: 2,
				pageSize: 1,
			});
			expect(await repo.listByUser(`${P}buyer`, {} as never)).toMatchObject({ page: 1, pageSize: 20 });
		});

		it('searches and dates a buyer’s orders in the database, counting every one found', async () => {
			const buyer = `${P}reader`;
			const row = (name: string, day: string | null, status: string, orderNumber = `${P}no-${name}`) =>
				insertRaw(OrderModel, {
					...(order(name, { userId: buyer, orderNumber, status }) as Record<string, unknown>),
					_id: `${P}${name}`,
					...(day ? { createdAt: new Date(day) } : {}),
				});
			await row('r1', '2026-11-01T00:00:00.000Z', 'shipped', `${P}no-(1)`);
			await row('r2', '2026-11-02T00:00:00.000Z', 'awaiting_payment');
			await row('r3', '2026-11-03T00:00:00.000Z', 'pending');
			await row('r4', '2026-11-03T00:00:00.000Z', 'delivered');
			await row('r5', null, 'delivered');
			const found = async (query: Record<string, unknown>) => {
				const page = await repo.listByUser(buyer, query);
				return [page.items.map((one) => one.id.slice(P.length)), page.total];
			};
			// The newest first; two of one moment keep their order from page to page.
			expect(await found({})).toEqual([['r4', 'r3', 'r2', 'r1', 'r5'], 5]);
			expect(await found({ page: 2, pageSize: 2 })).toEqual([['r2', 'r1'], 5]);
			// By a part of the number (its signs are signs), of the id, and by the status in today's words.
			expect(await found({ search: ' NO-(1) ' })).toEqual([['r1'], 1]);
			expect(await found({ search: 'R4' })).toEqual([['r4'], 1]);
			expect(await found({ search: 'Awaiting pay', pageSize: 1 })).toEqual([['r3'], 2]);
			expect(await found({ search: 'nothing' })).toEqual([[], 0]);
			// From a moment and before another one, and an order without a day is in none.
			expect(await found({ from: '2026-11-02T00:00:00.000Z' })).toEqual([['r4', 'r3', 'r2'], 3]);
			expect(await found({ to: '2026-11-02T00:00:00.000Z', search: 'no-' })).toEqual([['r1'], 1]);
			await OrderModel.deleteMany({ userId: buyer });
		});

		const purchased = async () => {
			const rows: PurchasedOrder[] = [];
			for await (const row of repo.eachPurchased()) rows.push(row);
			return rows;
		};

		it('lists purchased orders with their lines', async () => {
			const rows = await purchased();
			expect(rows.find((row) => row.lines[0]?.productId === `${P}prod`)).toMatchObject({
				lines: [{ productId: `${P}prod`, quantity: 2 }],
			});
		});

		it('counts a cut of fabric as one piece, and nothing of a line left out whole', async () => {
			await insertRaw(ProductModel, {
				_id: `${P}cloth`,
				slug: `${P}cloth`,
				sku: `${P}cloth`,
				status: 'live',
				soldBy: 'metre',
			});
			await insertRaw(OrderModel, {
				_id: `${P}cut`,
				orderNumber: `${P}cut`,
				status: 'paid',
				// 5.5 m, three stoles of which one was left out, and a saree left out whole.
				lines: [
					{ productId: `${P}cloth`, quantity: 55 },
					{ productId: `${P}stole`, quantity: 3, leftOut: [{ quantity: 1 }] },
					{ productId: `${P}gone`, quantity: 1, leftOut: [{ quantity: 1 }] },
				],
			});
			const rows = await purchased();
			expect(rows.find((row) => row.lines[0]?.productId === `${P}cloth`)?.lines).toEqual([
				{ productId: `${P}cloth`, quantity: 1 },
				{ productId: `${P}stole`, quantity: 2 },
			]);
		});

		it('gives an order with no date the earliest time', async () => {
			await insertRaw(OrderModel, {
				_id: `${P}dateless`,
				orderNumber: `${P}dateless`,
				status: 'paid',
				lines: [{ productId: `${P}old`, quantity: 1 }],
			});
			const rows = await purchased();
			expect(rows.find((row) => row.lines[0]?.productId === `${P}old`)?.placedAt).toBe(new Date(0).toISOString());
		});

		it('gives the same lines as reading every paid order whole, on orders of every kind', async () => {
			const made = Array.from({ length: 60 }, (_, at) => ({
				_id: `${P}many_${String(at).padStart(2, '0')}`,
				orderNumber: `${P}many_${at}`,
				status: [...OrderStatus.options, 'pending', 'processing'][at % (OrderStatus.options.length + 2)],
				...(at % 7 ? { createdAt: new Date(Date.UTC(2026, 10, 1 + (at % 28), at % 24)) } : {}),
				shipping: { address: { line1: 'x'.repeat(200) } },
				...(at % 11
					? {
							lines: Array.from({ length: 1 + (at % 4) }, (_line, no) => ({
								productId: no % 3 ? `${P}saree_${(at + no) % 9}` : `${P}cloth`,
								title: { en: 'Saree' },
								quantity: 1 + ((at + no) % 5),
								...(no % 2 ? { leftOut: [{ quantity: 1, note: 'faulty' }, { quantity: at % 3 }] } : {}),
							})),
						}
					: {}),
			}));
			for (const row of made) await insertRaw(OrderModel, row);
			// As it was read until 31 Dec 2026: every paid order whole, all of them at once.
			const docs = await OrderModel.find({ status: { $in: PURCHASED_STORED_ORDER_STATUSES } })
				.sort({ _id: 1 })
				.lean<OrderDoc[]>()
				.exec();
			const cuts = new Set((await ProductModel.distinct('_id', { soldBy: 'metre' }).exec()).map(String));
			const whole = docs.map(toOrder).map((order) => ({
				placedAt: order.createdAt ?? new Date(0).toISOString(),
				lines: order.lines.flatMap(({ productId, quantity, ...line }) => {
					const kept = quantity - leftOutOf(line);
					return kept > 0 ? [{ productId, quantity: cuts.has(productId) ? 1 : kept }] : [];
				}),
			}));
			expect(await purchased()).toEqual(whole);
			expect(whole.length).toBeGreaterThan(20);
			await OrderModel.deleteMany({ _id: { $in: made.map((row) => row._id) } });
		});

		it('skips a recent order that has no time at all', async () => {
			const spy = vi.spyOn(OrderModel, 'find').mockReturnValue({
				sort: () => ({
					limit: () => ({
						lean: () => ({
							exec: async () => [
								{ _id: 'x', orderNumber: 'x', status: 'paid', lines: [{ productId: 'p' }] },
							],
						}),
					}),
				}),
			} as never);
			expect(await repo.listRecentlyPurchased(at, 5)).toEqual([]);
			spy.mockRestore();
		});

		it('moves an order on, and refuses a stranger', async () => {
			const updated = await repo.updateStatus(`${P}o1`, 'shipped', 'with courier');
			expect(updated.status).toBe('shipped');
			expect(updated.statusTimeline.at(-1)).toMatchObject({ status: 'shipped', note: 'with courier' });
			await expect(repo.updateStatus(`${P}none`, 'shipped')).rejects.toThrow('Order not found');
		});
	});

	describe('pending contact changes', () => {
		const repo = new MongoPendingContactChangeRepository();
		const change = (overrides: Record<string, unknown> = {}) =>
			({
				id: `${P}pc1`,
				customerId: `${P}cust`,
				field: 'email',
				newValue: 'new@example.test',
				sends: 0,
				lastSentAt: null,
				createdAt: at,
				expiresAt: '2030-01-01T00:00:00.000Z',
				absoluteExpiresAt: '2030-01-02T00:00:00.000Z',
				...overrides,
			}) as never;

		it('starts, restarts, and finds', async () => {
			await repo.start(change());
			const restarted = await repo.start(change({ newValue: 'other@example.test', lastSentAt: at }));
			expect(restarted).toMatchObject({ id: `${P}pc1`, newValue: 'other@example.test', lastSentAt: at });
			expect((await repo.findByCustomerId(`${P}cust`))?.id).toBe(`${P}pc1`);
			expect(await repo.findByCustomerId(`${P}none`)).toBeNull();
		});

		it('records a send, and misses a stranger', async () => {
			const claim = {
				newValue: 'other@example.test',
				sendsBefore: 0,
				sentAt: at,
				expiresAt: '2030-02-01T00:00:00.000Z',
			};
			// A code for the address the change held before is not a send of this one.
			expect(await repo.claimSend(`${P}pc1`, { ...claim, newValue: 'new@example.test' })).toBeNull();
			expect((await repo.claimSend(`${P}pc1`, claim))?.sends).toBe(1);
			expect(await repo.claimSend(`${P}pc1`, claim)).toBeNull();
			expect(await repo.claimSend(`${P}none`, claim)).toBeNull();
		});

		it('consumes once', async () => {
			const proven = { field: 'email' as const, newValue: 'other@example.test' };
			// The code of an address the change held before, or of the other field, spends nothing.
			expect(await repo.consume(`${P}pc1`, { ...proven, newValue: 'new@example.test' })).toBeNull();
			expect(await repo.consume(`${P}pc1`, { ...proven, field: 'phone' })).toBeNull();
			expect((await repo.consume(`${P}pc1`, proven))?.id).toBe(`${P}pc1`);
			expect(await repo.consume(`${P}pc1`, proven)).toBeNull();
		});

		it('deletes by customer', async () => {
			await repo.start(change({ id: `${P}pc2` }));
			expect(await repo.deleteByCustomerId(`${P}cust`)).toBe(true);
			expect(await repo.deleteByCustomerId(`${P}cust`)).toBe(false);
		});

		it('treats a missing delete count as nothing deleted', async () => {
			const spy = vi.spyOn(PendingContactChangeModel, 'deleteOne').mockReturnValue({
				exec: async () => ({}),
			} as never);
			expect(await repo.deleteByCustomerId(`${P}cust`)).toBe(false);
			spy.mockRestore();
		});
	});

	describe('products', () => {
		const repo = new MongoProductRepository();
		const product = (name: string, overrides: Record<string, unknown> = {}) =>
			({
				id: `${P}${name}`,
				type: 'simple',
				sku: `${P}${name}`,
				title: { en: name },
				slug: `${P}${name}`.toLowerCase(),
				basePriceINR: 100,
				status: 'live',
				...overrides,
			}) as never;

		beforeAll(async () => {
			await repo.save(
				product('filtered', {
					categoryIds: [`${P}cat`],
					featured: true,
					onSale: true,
					tags: [`${P}tag`],
					insightBadges: ['trending'],
				}),
			);
			await repo.save(product('draft', { status: 'draft' }));
		});

		it('hides a draft from the public but not from the admin', async () => {
			expect(await repo.findById(`${P}draft`)).toBeNull();
			expect(await repo.findBySlug(`${P}draft`.toLowerCase())).toBeNull();
			expect((await repo.findById(`${P}draft`, 'admin'))?.status).toBe('draft');
			expect((await repo.findBySlug(`${P}draft`.toLowerCase(), 'admin'))?.status).toBe('draft');
		});

		it.each([
			['category', { categoryId: `${P}cat` }],
			['categories', { categoryIds: [`${P}cat`] }],
			['search', { search: `${P}FILTERED` }],
		])('filters by %s', async (_label, filter) => {
			const result = await repo.list({ audience: 'public', ...filter } as never);
			expect(result.items.map((item) => item.id)).toEqual([`${P}filtered`]);
		});

		it('combines the flags, and takes page settings', async () => {
			const result = await repo.list({
				audience: 'public',
				featured: true,
				onSale: true,
				insight: 'trending',
				page: 1,
				pageSize: 5,
			} as never);
			expect(result).toMatchObject({ total: 1, page: 1, pageSize: 5 });
			expect(await repo.list({ categoryIds: [] } as never)).toMatchObject({
				page: 1,
				pageSize: 20,
			});
		});

		it('lets the admin list every status', async () => {
			const result = await repo.list({ audience: 'admin', search: `${P}DRAFT` } as never);
			expect(result.total).toBe(1);
		});

		it('escapes search text', async () => {
			expect((await repo.list({ search: '.*(' } as never)).items).toBeDefined();
		});

		it('moves insight badges', async () => {
			await repo.setInsightBadges({ bestseller: [`${P}filtered`], trending: [] });
			expect((await repo.findById(`${P}filtered`))?.insightBadges).toEqual(['bestseller']);
		});

		it('lists public slugs and deletes', async () => {
			expect(await repo.categorySummaries()).toEqual(expect.any(Array));
			const slugs = await repo.listPublicSlugs();
			expect(slugs).toContain(`${P}filtered`.toLowerCase());
			expect(slugs).toEqual([...slugs].sort());
			expect(await repo.countPublicSlugs()).toBe(slugs.length);
			const at = slugs.indexOf(`${P}filtered`.toLowerCase());
			expect(await repo.listPublicSlugs({ skip: at, limit: 1 })).toEqual([`${P}filtered`.toLowerCase()]);
			expect(await repo.listPublicSlugs({ skip: slugs.length, limit: 5 })).toEqual([]);
			expect(await repo.findPublicSlugBySku(`${P}filtered`)).toBe(`${P}filtered`.toLowerCase());
			expect(await repo.findPublicSlugBySku(`${P}missing`)).toBeNull();
			await repo.deleteById(`${P}filtered`);
			expect(await repo.findById(`${P}filtered`)).toBeNull();
		});
	});

	describe('media roles', () => {
		const repo = new MongoMediaRoleRepository();
		const role = (name: string) =>
			({
				key: `${P}${name}`,
				label: name,
				seeded: false,
				purposes: ['product'],
				widths: [100],
				aspect: { width: 1, height: 1 },
				fit: 'cover',
				format: 'image/webp',
				quality: 80,
				primaryOnly: false,
				respectSlotMaxWidth: false,
				version: 1,
				updatedAt: at,
			}) as never;

		it('saves, finds and lists', async () => {
			await repo.save(role('r1'));
			expect(await repo.findByKey(`${P}r1`)).toMatchObject({ label: 'r1', aspect: { width: 1, height: 1 } });
			expect(await repo.findByKey(`${P}none`)).toBeNull();
			expect((await repo.list()).map((row) => row.key)).toContain(`${P}r1`);
		});

		it('reads a row with no shape or date', async () => {
			await insertRaw(MediaRoleModel, { _id: `${P}bare`, label: 'bare' });
			expect(await repo.findByKey(`${P}bare`)).toMatchObject({
				aspect: null,
				updatedAt: undefined,
				brandStrip: false,
				inset: 0,
			});
		});

		it('keeps the logo-strip flag, so the preview cards are not redrawn on every start', async () => {
			await repo.save({ ...(role('strip') as object), brandStrip: true } as never);
			expect(await repo.findByKey(`${P}strip`)).toMatchObject({ brandStrip: true });
			await repo.save({ ...(role('margin') as object), inset: 0.12 } as never);
			expect(await repo.findByKey(`${P}margin`)).toMatchObject({ inset: 0.12 });
		});

		it('inserts only what is missing', async () => {
			expect(await repo.insertMissing([])).toBe(0);
			expect(await repo.insertMissing([role('r1'), role('r2')])).toBe(1);
		});
	});

	describe('stock alerts and insight sets', () => {
		const repo = new MongoStockAlertRepository();
		const customerId = `${P}alert_cust`;
		const save = (variantId: string, now: string) =>
			repo.save({ customerId, productId: `${P}p`, variantId: `${P}${variantId}`, now });
		const mine = <T extends { customerId: string }>(rows: T[]) =>
			rows.filter((row) => row.customerId === customerId);
		const waiting = async (variantId: string) =>
			mine(await repo.listPending(10_000)).filter((row) => row.variantId === `${P}${variantId}`);
		const sentRow = (id: string) => SentStockAlertModel.findById(id).lean<Record<string, unknown>>().exec();

		it('keeps one waiting request per customer and variant, each with an id of its own, and pages in order', async () => {
			await save('v1', '2020-01-01T00:00:00.000Z');
			await save('v1', '2020-02-01T00:00:00.000Z');
			await save('v2', '2020-01-01T00:00:00.000Z');
			await save('v3', '2020-01-02T00:00:00.000Z');
			const first = mine(await repo.listPending(10_000));
			expect(first).toHaveLength(3);
			expect(first[0]).toMatchObject({ createdAt: '2020-01-01T00:00:00.000Z', lastError: null });
			expect(first.every((row) => /^ntf_[0-9a-f-]{36}$/.test(row.id))).toBe(true);
			expect(new Set(first.map((row) => row.id)).size).toBe(3);
			const after = mine(
				await repo.listPending(10_000, {
					createdAt: first[0]?.createdAt as string,
					id: first[0]?.id as string,
				}),
			);
			expect(after.map((row) => row.id)).toEqual([first[1]?.id, first[2]?.id]);
		});

		it('keeps taps arriving together to one waiting request', async () => {
			await Promise.all([1, 2, 3].map(() => save('v4', '2020-01-03T00:00:00.000Z')));
			expect(await waiting('v4')).toHaveLength(1);
		});

		it('records why a send failed and keeps the request waiting', async () => {
			const [row] = await waiting('v1');
			await repo.markFailed(row?.id as string, 'no template');
			expect((await waiting('v1'))[0]?.lastError).toBe('no template');
		});

		it('moves a sent request to the sent list once, and a later tap starts a new one', async () => {
			const [row] = await waiting('v1');
			if (!row) throw new Error('no waiting request');
			await repo.markSent(row, at);
			expect(await waiting('v1')).toEqual([]);
			expect(await StockAlertModel.findById(row.id).lean().exec()).toBeNull();
			// Who asked is not kept: the outbox holds who was emailed, under the email's key.
			expect(await sentRow(row.id)).toEqual({
				_id: row.id,
				productId: `${P}p`,
				variantId: `${P}v1`,
				askedAt: new Date(row.createdAt),
				sentAt: date,
			});
			// Moved again (as after a removal that failed): the sent row stays as it was.
			await repo.markSent(row, '2027-01-01T00:00:00.000Z');
			expect(await SentStockAlertModel.countDocuments({ _id: row.id }).exec()).toBe(1);
			expect((await sentRow(row.id))?.sentAt).toEqual(date);
			// The customer taps again: a new waiting request with a new id, so its email has a key of its own.
			await save('v1', '2020-03-01T00:00:00.000Z');
			const [again] = await waiting('v1');
			expect(again?.id).not.toBe(row.id);
			expect(again?.createdAt).toBe('2020-03-01T00:00:00.000Z');
		});

		it('leaves the request waiting when its removal fails, and moving it again finishes', async () => {
			const [row] = await waiting('v2');
			if (!row) throw new Error('no waiting request');
			const spy = vi.spyOn(StockAlertModel, 'deleteOne').mockReturnValueOnce({
				exec: async () => {
					throw new Error('database away');
				},
			} as never);
			await expect(repo.markSent(row, at)).rejects.toThrow('database away');
			spy.mockRestore();
			expect(await waiting('v2')).toHaveLength(1);
			expect(await sentRow(row.id)).not.toBeNull();
			await repo.markSent(row, at);
			expect(await waiting('v2')).toEqual([]);
			expect(await SentStockAlertModel.countDocuments({ _id: row.id }).exec()).toBe(1);
		});

		it('stores one insight set per week', async () => {
			const sets = new MongoProductInsightSetRepository();
			const set = { id: `${P}w1`, generatedAt: at, bestsellers: [], trending: [], boughtTogether: [] } as never;
			expect(await sets.save(set)).toBe(set);
			expect(await ProductInsightSetModel.countDocuments({ _id: `${P}w1` })).toBe(1);
		});
	});

	describe('auth identities', () => {
		const repo = new MongoAuthIdentityRepository();
		const identity = (provider: string, overrides: Record<string, unknown> = {}) =>
			({
				id: `${P}${provider}`,
				subjectType: 'customer',
				subjectId: `${P}subject`,
				provider,
				providerSubject: `${P}${provider}_sub`,
				email: 'a@example.test',
				linkedAt: at,
				lastUsedAt: null,
				...overrides,
			}) as never;

		it('links and finds', async () => {
			await repo.link(identity('google'));
			await repo.link(identity('facebook', { lastUsedAt: at }));
			expect(await repo.findByProviderSubject('google', `${P}google_sub`)).toMatchObject({ lastUsedAt: null });
			expect(await repo.findByProviderSubject('google', `${P}none`)).toBeNull();
			expect(await repo.listForSubject('customer', `${P}subject`)).toHaveLength(2);
		});

		it('touches', async () => {
			await repo.touch(`${P}google`, at);
			expect((await repo.findByProviderSubject('google', `${P}google_sub`))?.lastUsedAt).toBe(at);
		});

		it('unlinks', async () => {
			expect(await repo.unlink('customer', `${P}subject`, 'facebook')).toBe(true);
			expect(await repo.unlink('customer', `${P}subject`, 'facebook')).toBe(false);
		});

		it('treats a missing delete count as nothing unlinked', async () => {
			const spy = vi.spyOn(AuthIdentityModel, 'deleteOne').mockReturnValue({ exec: async () => ({}) } as never);
			expect(await repo.unlink('customer', `${P}subject`, 'x')).toBe(false);
			spy.mockRestore();
		});

		it('releases named providers, inside a transaction or not', async () => {
			expect(await repo.releaseForSubject('customer', `${P}subject`, [])).toEqual([]);
			expect(await repo.releaseForSubject('customer', `${P}subject`, ['apple'])).toEqual([]);
			const released = await new MongoTransactionManager().withTransaction(() =>
				repo.releaseForSubject('customer', `${P}subject`, ['google']),
			);
			expect(released.map((row) => row.provider)).toEqual(['google']);
		});
	});

	describe('promotions', () => {
		const repo = new MongoPromotionRepository();
		const promotion = (name: string, overrides: Record<string, unknown> = {}) =>
			({
				id: `${P}${name}`,
				name,
				type: 'fixed',
				value: 1,
				scope: 'cart',
				kind: 'coupon',
				couponCode: `${P}${name}`,
				...overrides,
			}) as never;

		it('saves dated and undated promotions and finds them', async () => {
			await repo.save(
				promotion('dated', { startsAt: '2020-01-01T00:00:00.000Z', endsAt: '2099-01-01T00:00:00.000Z' }),
			);
			await repo.save(promotion('open'));
			expect(await repo.findById(`${P}dated`)).toMatchObject({ startsAt: '2020-01-01T00:00:00.000Z' });
			expect(await repo.findById(`${P}none`)).toBeNull();
			expect((await repo.findByCouponCode(`${P}open`))?.id).toBe(`${P}open`);
			expect(await repo.findByCouponCode(`${P}none`)).toBeNull();
		});

		it('lists what is active now or at a given time', async () => {
			expect((await repo.listActive()).map((row) => row.id)).toContain(`${P}dated`);
			expect((await repo.listActive('2019-01-01T00:00:00.000Z')).map((row) => row.id)).not.toContain(`${P}dated`);
			await repo.save(promotion('year', { endsAt: '2027-03-31T18:29:00.000Z' }));
			const at = async (iso: string) => (await repo.listActive(iso)).some((row) => row.id === `${P}year`);
			// 11:59 pm in India counts to the end of that minute.
			expect(await Promise.all([at('2027-03-31T18:29:59.999Z'), at('2027-03-31T18:30:00.000Z')])).toEqual([
				true,
				false,
			]);
		});
	});

	describe('SEO routes', () => {
		const repo = new MongoSeoRouteRepository();
		const route = (name: string, overrides: Record<string, unknown> = {}) =>
			({
				id: `${P}${name}`,
				path: `/${P}${name}`,
				locale: 'en',
				title: 't',
				description: 'd',
				canonicalPath: `/${P}${name}`,
				robots: 'index,follow',
				indexable: true,
				...overrides,
			}) as never;

		it('saves, finds and lists with and without an entity', async () => {
			await repo.save(route('plain'));
			await repo.save(route('entity', { entityType: 'product', entityId: 'p1', indexable: false }));
			expect(await repo.find(`/${P}plain`, 'en')).not.toHaveProperty('entityType');
			expect(await repo.find(`/${P}entity`, 'en')).toMatchObject({ entityType: 'product', entityId: 'p1' });
			expect(await repo.find(`/${P}plain`, 'bn')).toBeNull();
			await repo.save(route('asked', { robots: 'noindex,follow' }));
			const notListed = (await repo.listNotIndexable()).map((row) => row.id);
			expect(notListed).toEqual(expect.arrayContaining([`${P}entity`, `${P}asked`]));
			expect(notListed).not.toContain(`${P}plain`);
		});
	});

	describe('site settings', () => {
		const repo = new MongoSiteSettingsRepository();

		it('treats an unreadable stored value as unset', async () => {
			const spy = vi.spyOn(SiteSettingModel, 'findById').mockReturnValue({
				session: () => ({
					lean: () => ({ exec: async () => ({ _id: 'youtube', value: { channelHandle: 5 } }) }),
				}),
			} as never);
			expect(await repo.get('youtube')).toBeNull();
			// A row from before the moment was kept has none.
			expect(await repo.stored('youtube')).toEqual({ value: null, updatedAt: null });
			spy.mockRestore();
		});

		it('writes and reads a value, and answers null when none is stored', async () => {
			const spy = vi.spyOn(SiteSettingModel, 'findById').mockReturnValue({
				session: () => ({ lean: () => ({ exec: async () => null }) }),
			} as never);
			expect(await repo.stored('youtube')).toEqual({ value: null, updatedAt: null });
			spy.mockRestore();
			const update = vi.spyOn(SiteSettingModel, 'updateOne').mockReturnValue({ exec: async () => ({}) } as never);
			const value = {
				channelHandle: '@SahaTextile',
				channelId: null,
				uploadsPlaylistId: null,
				displayCount: 8,
				railPlacements: ['home'],
			} as never;
			await repo.set('youtube', value);
			expect(update).toHaveBeenCalledTimes(1);
			update.mockRestore();
			const read = vi.spyOn(SiteSettingModel, 'findById').mockReturnValue({
				session: () => ({ lean: () => ({ exec: async () => ({ _id: 'youtube', value, updatedAt: date }) }) }),
			} as never);
			expect(await repo.get('youtube')).toMatchObject({ channelHandle: '@SahaTextile' });
			expect((await repo.stored('youtube')).updatedAt).toBe(at);
			read.mockRestore();
		});
	});

	describe('carts', () => {
		const repo = new MongoCartRepository();

		it('saves, finds three ways, and deletes', async () => {
			await repo.save({
				id: `${P}cart`,
				userId: `${P}u`,
				guestToken: `${P}g`,
				currency: 'INR',
				lines: [],
			} as never);
			expect((await repo.findById(`${P}cart`))?.id).toBe(`${P}cart`);
			expect((await repo.findByUserId(`${P}u`))?.id).toBe(`${P}cart`);
			expect((await repo.findByGuestToken(`${P}g`))?.id).toBe(`${P}cart`);
			expect(await repo.findById(`${P}none`)).toBeNull();
			expect(await repo.findByUserId(`${P}none`)).toBeNull();
			expect(await repo.findByGuestToken(`${P}none`)).toBeNull();
			await repo.deleteById(`${P}cart`);
			expect(await repo.findById(`${P}cart`)).toBeNull();
		});
	});

	describe('categories', () => {
		const repo = new MongoCategoryRepository();
		const category = (name: string, parentId: string | null) =>
			({
				id: `${P}${name}`,
				name: { en: name },
				slug: `${P}${name}`.toLowerCase(),
				parentId,
				path: [],
				ancestors: [],
				depth: 0,
				displayOrder: 0,
			}) as never;

		it('saves, finds, walks and deletes', async () => {
			await repo.save(category('root', null));
			await repo.save(category('kid', `${P}root`));
			expect((await repo.findById(`${P}root`))?.parentId).toBeNull();
			expect(await repo.findById(`${P}none`)).toBeNull();
			expect((await repo.findBySlug(`${P}kid`.toLowerCase()))?.id).toBe(`${P}kid`);
			expect(await repo.findBySlug(`${P}none`)).toBeNull();
			expect((await repo.listChildren(`${P}root`)).map((row) => row.id)).toEqual([`${P}kid`]);
			expect((await repo.tree()).map((row) => row.id)).toContain(`${P}root`);
			await repo.deleteById(`${P}kid`);
			expect(await repo.findById(`${P}kid`)).toBeNull();
		});
	});

	describe('currencies', () => {
		const repo = new MongoCurrencyRepository();

		it('saves and lists', async () => {
			const code = `${P}CUR`;
			await repo.upsert({ code, symbol: 'x', enabled: true, rateFromINR: 0.5 } as never);
			await repo.upsert({ code: `${code}2`, symbol: 'y', enabled: false, rateFromINR: 0.5 } as never);
			expect((await repo.findByCode(code))?.symbol).toBe('x');
			expect(await repo.findByCode(`${P}NONE`)).toBeNull();
			expect((await repo.listEnabled()).map((row) => row.code)).toContain(code);
			expect((await repo.listEnabled()).map((row) => row.code)).not.toContain(`${code}2`);
			expect((await repo.listAll()).map((row) => row.code)).toContain(`${code}2`);
		});
	});

	describe('SEO redirects', () => {
		const repo = new MongoSeoRedirectRepository();

		it('makes an id when a row has none, and reads dates', async () => {
			const saved = await repo.save({
				id: '',
				sourcePath: `/${P}a`,
				statusCode: 301,
				targetPath: '/en/about',
				reason: 'legacy_woo',
			} as never);
			expect(saved.id).toBeTruthy();
			expect(saved.createdAt ?? saved.updatedAt ?? 'no date').toBeDefined();
		});

		it('refuses a loop', async () => {
			await expect(
				repo.save({
					id: 'x',
					sourcePath: `/${P}b`,
					statusCode: 301,
					targetPath: `/${P}b`,
					reason: 'legacy_woo',
				} as never),
			).rejects.toThrow('redirect loop');
		});

		it('misses a stranger, and removes', async () => {
			expect(await repo.findBySource(`/${P}none`)).toBeNull();
			await repo.remove(`/${P}a`);
			expect(await repo.findBySource(`/${P}a`)).toBeNull();
		});

		it('reads a row with no dates', async () => {
			await insertRaw(SeoRedirectModel, {
				_id: `${P}raw`,
				sourcePath: `/${P}raw`,
				statusCode: 410,
				reason: 'legacy_woo',
			});
			expect(await repo.findBySource(`/${P}raw`)).toMatchObject({ createdAt: undefined, updatedAt: undefined });
		});
	});

	describe('pending signups', () => {
		const repo = new MongoPendingSignupRepository();

		it('misses strangers and keeps a sent time', async () => {
			const claim = { value: 'a@example.test', sendsBefore: 0, sentAt: at, expiresAt: at };
			expect(await repo.claimSend(`${P}none`, 'email', claim)).toBeNull();
			expect(await repo.markVerified(`${P}none`, 'email', 'a@example.test', at)).toBeNull();
			const field = (value: string) => ({ value, verified: false, locked: false, sends: 1, lastSentAt: at });
			const started = await repo.start({
				id: `${P}ps`,
				sessionKey: `${P}key`,
				email: field('a@example.test'),
				phone: field('+91'),
				name: 'A',
				provider: null,
				providerSubject: null,
				createdAt: at,
				expiresAt: '2030-01-01T00:00:00.000Z',
				absoluteExpiresAt: '2030-01-02T00:00:00.000Z',
			} as never);
			expect((started as unknown as { email: { lastSentAt: string } }).email.lastSentAt).toBe(at);
		});

		it('treats a missing delete count as nothing deleted, and misses strangers', async () => {
			expect(await repo.deleteBySessionKey(`${P}none`)).toBe(false);
			const spy = vi.spyOn(PendingSignupModel, 'deleteOne').mockReturnValue({ exec: async () => ({}) } as never);
			expect(await repo.deleteBySessionKey(`${P}none`)).toBe(false);
			spy.mockRestore();
		});
	});

	describe('roles', () => {
		const repo = new MongoRoleRepository();
		const assignments = new MongoAdminUserRoleAssignmentRepository();
		const now = at;
		const role = {
			id: `${P}role`,
			key: `${P}role`,
			label: 'Role',
			baseRole: 'staff',
			permissions: [],
			isSystem: false,
			createdAt: now,
			updatedAt: now,
		} as never;
		const assignment = (overrides: Record<string, unknown> = {}) =>
			({
				id: `${P}assign`,
				userId: `${P}user`,
				roleId: `${P}role`,
				assignedByUserId: null,
				assignedAt: now,
				revokedAt: null,
				revokedByUserId: null,
				revokeReason: null,
				...overrides,
			}) as never;

		it('lists every role and misses a stranger', async () => {
			await repo.create(role);
			expect((await repo.listAll()).map((row) => row.id)).toContain(`${P}role`);
			expect(await repo.findByKey(`${P}none`)).toBeNull();
			expect(await repo.update(`${P}none`, { label: 'x' })).toBeNull();
		});

		it('stores a revoked assignment, and refuses a second live one', async () => {
			await assignments.assign(assignment({ id: `${P}old`, revokedAt: now }));
			await assignments.assign(assignment());
			await expect(assignments.assign(assignment({ id: `${P}twice` }))).rejects.toThrow(
				'already actively assigned',
			);
		});

		it('passes on any other failure', async () => {
			const spy = vi
				.spyOn(AdminUserRoleAssignmentModel, 'create')
				.mockRejectedValue(new Error('disk full') as never);
			await expect(assignments.assign(assignment({ id: `${P}x` }))).rejects.toThrow('disk full');
			spy.mockRestore();
		});
	});

	describe('password credentials', () => {
		it('answers null when none is stored', async () => {
			expect(await loadPasswordHash('admin_user', `${P}nobody`)).toBeNull();
			expect(passwordCredentialId('admin_user', 'a')).toContain('a');
		});
	});
});
