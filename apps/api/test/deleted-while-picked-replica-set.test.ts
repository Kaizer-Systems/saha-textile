import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	BundlePriceMethodModel,
	CommissionExceptionModel,
	CommissionRuleSetModel,
	MongoAuditLogRepository,
	MongoBundlePriceMethodRepository,
	MongoCommissionRepository,
	MongoPriceZoneRepository,
	MongoShippingRuleRepository,
	PriceZoneModel,
	ProductBundleModel,
	ShippingExceptionModel,
	ShippingRuleSetModel,
	SupplierModel,
} from '@saha-textile/adapters-db-mongo';
import {
	BundlePriceMethodWrite,
	type BusinessWrite,
	CashSettingsWrite,
	CommissionExceptionWrite,
	CommissionRuleSetSave,
	PriceZoneWrite,
	ProductBundleWrite,
	ProductCreate,
	ShippingExceptionWrite,
	ShippingRuleSetSave,
	ShippingSettingsWrite,
} from '@saha-textile/contracts';
import { PREMADE_RULE_SETS } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CashService } from '../src/cash/cash.service';
import { BundleAdminService } from '../src/catalog/bundles/bundle-admin.service';
import { ProductBuilderService } from '../src/catalog/product-builder.service';
import { CommissionRulesService } from '../src/commission/commission-rules.service';
import { ZonesService } from '../src/orders-setup/zones.service';
import { ShippingAdminService } from '../src/shipping/shipping-admin.service';
import { bootOn, canRun, OWNER_ID, refusal, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { nothingOfItStays } from './accuracy/line-with-step';
import { meanwhile } from './accuracy/meanwhile';
import { TwoAccounts } from './accuracy/two-accounts';
import { ONE_PERCENT } from './selling-commission-memory';

/**
 * A price zone, a delivery rule set, a commission rule set and a way of pricing a set are not deleted while something
 * uses them, also when it is picked at the same moment: on the whole API and the replica set. Every save that puts one
 * to use is raced against the delete, each of the two first once, both at once, and each stopped before its line in the
 * edit log. What names a category is `category-in-use-replica-set.test.ts`.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_deleted_while_picked_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/deleted-while-picked-replica-set.test.ts
 */
const DATABASE = 'saha_textile_deleted_while_picked_test';

/** How a save ended: saved, or what it was refused for. */
const ended = (save: Promise<unknown>): Promise<string> => refusal(save.then(() => Promise.reject(new Error('saved'))));
const SAVED = 'Error: saved';

describe.skipIf(!canRun())('what is picked while it is deleted', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let round = 0;

	const delivery = () => service(app, ShippingAdminService);
	const commission = () => service(app, CommissionRulesService);

	/** One of the four: how it is added and deleted, and what each of the two is refused for. */
	interface Picked {
		add: () => Promise<string>;
		remove: (id: string) => Promise<unknown>;
		isThere: (id: string) => Promise<unknown>;
		/** Lets `change` be saved whole right before the delete writes, when it has found nothing in use. */
		beforeDelete: (change: () => Promise<unknown>) => unknown;
		/** Lets `change` be saved whole right before the save holds what it picked. */
		beforeHold: (change: () => Promise<unknown>) => unknown;
		line: string;
		inUse: string;
		gone: string;
	}

	const zone: Picked = {
		add: async () => {
			const write = PriceZoneWrite.parse({ code: `ZONE-${round}`, name: `Wholesale ${round}`, rules: [] });
			return (await service(app, ZonesService).create(write, OWNER_ID)).id;
		},
		remove: (id) => service(app, ZonesService).remove(id, OWNER_ID),
		isThere: (id) => PriceZoneModel.exists({ _id: id }),
		beforeDelete: (change) => meanwhile(MongoPriceZoneRepository.prototype, 'delete', 'before', change),
		beforeHold: (change) => meanwhile(MongoPriceZoneRepository.prototype, 'hold', 'before', change),
		line: 'zone.delete',
		inUse: 'zone_in_use',
		gone: 'zone_unknown',
	};
	const deliveryRules: Picked = {
		add: async () => {
			const head = { name: `By the piece ${round}`, description: '', use: 'both' as const };
			const { ruleSet } = await delivery().create({ ...head, copyFromId: null }, OWNER_ID);
			const draft = PREMADE_RULE_SETS[0]?.body;
			const body = ShippingRuleSetSave.parse({ ...head, draft, revision: ruleSet.revision });
			const saved = await delivery().save(ruleSet.id, body, OWNER_ID);
			const use = { revision: saved.ruleSet.revision, acceptChanges: [] };
			expect(await delivery().activate(ruleSet.id, use, OWNER_ID)).toMatchObject({ outcome: 'activated' });
			return ruleSet.id;
		},
		remove: async (id) => {
			const found = await new MongoShippingRuleRepository().findRuleSet(id);
			return delivery().remove(id, found?.revision ?? 0, OWNER_ID);
		},
		isThere: (id) => ShippingRuleSetModel.exists({ _id: id }),
		beforeDelete: (change) => meanwhile(MongoShippingRuleRepository.prototype, 'deleteRuleSet', 'before', change),
		beforeHold: (change) => meanwhile(MongoShippingRuleRepository.prototype, 'holdRuleSet', 'before', change),
		line: 'shipping_rule_set.delete',
		inUse: 'rule_set_in_use',
		gone: 'rule_set_not_active',
	};
	const commissionRules: Picked = {
		add: async () => {
			const head = { name: `Counter staff ${round}`, description: '', use: 'counter' as const };
			const { ruleSet } = await commission().create({ ...head, copyFromId: null }, OWNER_ID);
			const body = CommissionRuleSetSave.parse({ ...head, draft: ONE_PERCENT, revision: ruleSet.revision });
			const saved = await commission().save(ruleSet.id, body, OWNER_ID);
			const use = { revision: saved.ruleSet.revision, acceptChanges: [] };
			expect(await commission().activate(ruleSet.id, use, OWNER_ID)).toMatchObject({ outcome: 'activated' });
			return ruleSet.id;
		},
		remove: async (id) => {
			const found = await new MongoCommissionRepository().findRuleSet(id);
			return commission().remove(id, found?.revision ?? 0, OWNER_ID);
		},
		isThere: (id) => CommissionRuleSetModel.exists({ _id: id }),
		beforeDelete: (change) => meanwhile(MongoCommissionRepository.prototype, 'deleteRuleSet', 'before', change),
		beforeHold: (change) => meanwhile(MongoCommissionRepository.prototype, 'holdRuleSet', 'before', change),
		line: 'commission_rule_set.delete',
		inUse: 'rule_set_in_use',
		gone: 'rule_set_not_active',
	};
	const priceMethod: Picked = {
		add: async () => {
			const write = BundlePriceMethodWrite.parse({
				code: `half_off_${round}`,
				name: { en: 'Half off', bn: 'অর্ধেক ছাড়' },
				help: { en: 'Half of the pieces’ prices', bn: 'কাপড়ের দামের অর্ধেক' },
				base: { kind: 'pieces' },
			});
			return (await service(app, BundleAdminService).createMethod(write, OWNER_ID)).id;
		},
		remove: (id) => service(app, BundleAdminService).deleteMethod(id, OWNER_ID),
		isThere: (id) => BundlePriceMethodModel.exists({ _id: id }),
		beforeDelete: (change) => meanwhile(MongoBundlePriceMethodRepository.prototype, 'deleteById', 'before', change),
		beforeHold: (change) => meanwhile(MongoBundlePriceMethodRepository.prototype, 'hold', 'before', change),
		line: 'catalog.bundle-method.delete',
		inUse: 'price_method_in_use',
		gone: 'picked_price_method_not_found',
	};

	interface Way {
		way: string;
		of: Picked;
		/** The save that puts it to use, as the screen sends it, and whether it is in use afterwards. */
		ready: (id: string) => Promise<{ pick: () => Promise<unknown>; picked: () => Promise<unknown> }>;
	}
	const buyers = (zoneId: string) => () => SupplierModel.exists({ 'roles.customer.zoneId': zoneId });

	const WAYS: Way[] = [
		{
			way: 'a zone, by a new business',
			of: zone,
			ready: async (zoneId) => ({
				pick: () => shop.business({ customer: { zoneId, creditLimitINR: 0, creditDays: 0 } }, null),
				picked: buyers(zoneId),
			}),
		},
		{
			way: 'a zone, by a business changed',
			of: zone,
			ready: async (zoneId) => {
				const business = await shop.businesses.get(await shop.business({}, null));
				const write = {
					...business,
					sellsToUs: true,
					supplier: { paymentTermsDays: 15, usesItemCodes: false },
					customer: { zoneId, creditLimitINR: 0, creditDays: 0 },
				} as never as BusinessWrite;
				return {
					pick: () => shop.businesses.update(business.id, write, OWNER_ID, true, true),
					picked: buyers(zoneId),
				};
			},
		},
		{
			way: 'a zone, on the business’s own page',
			of: zone,
			ready: async (zoneId) => {
				const id = await shop.business({}, null);
				return { pick: () => shop.businesses.setZone(id, zoneId, OWNER_ID), picked: buyers(zoneId) };
			},
		},
		{
			way: 'a delivery rule set, for everywhere in India',
			of: deliveryRules,
			ready: async (ruleSetId) => {
				const { defaults } = await delivery().overview();
				const revision = (await new MongoShippingRuleRepository().getSettings())?.revision ?? 0;
				const domestic = { kind: 'ruleSet', ruleSetId };
				const write = ShippingSettingsWrite.parse({ ...defaults, domestic, revision });
				return {
					pick: () => delivery().saveSettings(write, OWNER_ID),
					picked: async () => {
						const now = (await new MongoShippingRuleRepository().getSettings())?.domestic;
						return now?.kind === 'ruleSet' && now.ruleSetId === ruleSetId ? now : null;
					},
				};
			},
		},
		{
			way: 'a delivery rule set, for one product',
			of: deliveryRules,
			ready: async (ruleSetId) => {
				const write = ShippingExceptionWrite.parse({
					target: { kind: 'product', productId: CATALOGUE.tant.productId },
					domestic: { kind: 'siteWide' },
					international: { kind: 'ruleSet', ruleSetId },
				});
				return {
					pick: () => delivery().saveException(null, write, OWNER_ID),
					picked: () => ShippingExceptionModel.exists({ 'international.ruleSetId': ruleSetId }),
				};
			},
		},
		{
			way: 'a commission rule set, for a shop',
			of: commissionRules,
			ready: async (ruleSetId) => {
				const revision = (await new MongoCommissionRepository().getSettings())?.revision ?? 0;
				const shops = [{ locationId: shop.storeId, enabled: true, ruleSetId }];
				return {
					pick: () => commission().saveShops({ shops, revision }, OWNER_ID),
					picked: async () =>
						(await new MongoCommissionRepository().getSettings())?.shops.find(
							(one) => one.ruleSetId === ruleSetId,
						) ?? null,
				};
			},
		},
		{
			way: 'a commission rule set, for some of the staff',
			of: commissionRules,
			ready: async (ruleSetId) => {
				const write = CommissionExceptionWrite.parse({
					target: { kind: 'designation', designation: 'Helper' },
					choice: { kind: 'ruleSet', ruleSetId },
				});
				return {
					pick: () => commission().saveException(null, write, OWNER_ID),
					picked: () => CommissionExceptionModel.exists({ 'choice.ruleSetId': ruleSetId }),
				};
			},
		},
		{
			way: 'a way of pricing, by a set',
			of: priceMethod,
			ready: async (methodId) => {
				const builder = service(app, ProductBuilderService);
				const set = await builder.create(
					ProductCreate.parse({ type: 'bundle', sku: 'given-by-the-server', title: { en: `Set ${round}` } }),
					OWNER_ID,
				);
				const label = { en: 'Saree', bn: 'শাড়ি' };
				const source = { kind: 'category', categoryId: 'cat_acc_sarees' };
				const write = ProductBundleWrite.parse({
					levels: [{ code: 'g', label, source }],
					pricing: { methodId },
				});
				return {
					pick: () => builder.saveBundle(set.slug, write, OWNER_ID),
					picked: () => ProductBundleModel.exists({ methodId }),
				};
			},
		},
	];

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', '2026-11-20');
		// Commission is for shops with a counter: the store gets its day box.
		const cash = service(app, CashService);
		const { settings } = await cash.settingsView();
		await cash.saveSettings(
			CashSettingsWrite.parse({
				boxes: [
					{
						name: 'Counter',
						locationId: shop.storeId,
						kind: 'day_sheet',
						floatPaise: 0,
						countedBy: 'cashier',
						reviewedBy: 'location_manager',
					},
				],
				denominations: settings.denominations,
				rules: settings.rules,
				expectedUpdatedAt: settings.updatedAt,
			}),
			OWNER_ID,
		);
		await addCatalogue();
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});
	beforeEach(() => {
		vi.restoreAllMocks();
		round += 1;
	});

	const deletes = (of: Picked, id: string) => AuditLogModel.countDocuments({ action: of.line, entityId: id });

	it.each(WAYS)('stays when it is picked meanwhile, though the delete had found nothing: $way', async (one) => {
		const { of } = one;
		const id = await of.add();
		const { pick, picked } = await one.ready(id);
		of.beforeDelete(pick);
		expect(await ended(of.remove(id))).toBe(of.inUse);
		expect(await of.isThere(id)).not.toBeNull();
		expect(await picked()).not.toBeNull();
		expect(await deletes(of, id)).toBe(0);
	});

	it.each(WAYS)('is not picked any more once it is gone, and the save keeps nothing: $way', async (one) => {
		const { of } = one;
		const id = await of.add();
		const { pick, picked } = await one.ready(id);
		of.beforeHold(() => of.remove(id));
		expect(await ended(pick())).toBe(of.gone);
		expect(await of.isThere(id)).toBeNull();
		expect(await picked()).toBeNull();
		expect(await deletes(of, id)).toBe(1);
	});

	it.each(WAYS)('is either picked or deleted when both come at the same moment: $way', async (one) => {
		const { of } = one;
		const id = await of.add();
		const { pick, picked } = await one.ready(id);
		const both = await Promise.all([ended(of.remove(id)), ended(pick())]);
		const stays = (await of.isThere(id)) !== null;
		expect(both).toEqual(stays ? [of.inUse, SAVED] : [SAVED, of.gone]);
		expect((await picked()) !== null).toBe(stays);
		expect(await deletes(of, id)).toBe(stays ? 0 : 1);
	});

	it.each(WAYS)('is picked whole or not at all, and deleted once: $way', async (one) => {
		const { of } = one;
		const id = await of.add();
		const { pick, picked } = await one.ready(id);
		await nothingOfItStays([MongoAuditLogRepository.prototype, 'append'], pick);
		expect(await picked()).toBeNull();
		await nothingOfItStays([MongoAuditLogRepository.prototype, 'append'], () => of.remove(id));
		const pressed = await raceAtOnce(2, () => of.remove(id));
		expect(pressed.filter(({ ok }) => ok)).toHaveLength(1);
		expect(await of.isThere(id)).toBeNull();
		expect(await deletes(of, id)).toBe(1);
	});
});
