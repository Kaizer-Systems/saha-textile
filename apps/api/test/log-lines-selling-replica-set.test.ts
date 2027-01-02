import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	CommissionRuleSetVersionModel,
	CouponModel,
	CouponUseModel,
	PaperBookModel,
	PriceZoneModel,
	ShippingRuleSetVersionModel,
} from '@saha-textile/adapters-db-mongo';
import {
	CommissionExceptionWrite,
	CommissionRuleSetSave,
	CouponWrite,
	DocumentNumberingWrite,
	OpeningNumberWrite,
	OrderSettingsWrite,
	PaperBookWrite,
	PriceZoneWrite,
	ShippingExceptionWrite,
	ShippingRuleSetSave,
	ShippingSettingsWrite,
} from '@saha-textile/contracts';
import { PREMADE_RULE_SETS } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CommissionRulesService } from '../src/commission/commission-rules.service';
import { CouponsService } from '../src/orders-setup/coupons.service';
import { OrderSettingsService } from '../src/orders-setup/order-settings.service';
import { PaperBooksService } from '../src/orders-setup/paper-books.service';
import { ZonesService } from '../src/orders-setup/zones.service';
import { ShippingAdminService } from '../src/shipping/shipping-admin.service';
import { bootOn, canRun, OWNER_ID, owner, service, shutDown } from './accuracy/boot';
import { addCatalogue } from './accuracy/catalogue';
import { oneWithItsLine } from './accuracy/line-with-step';
import { TwoAccounts } from './accuracy/two-accounts';
import { ONE_PERCENT } from './selling-commission-memory';

/**
 * What decides a price, a delivery charge, a salesman's share and a paper's number: each save of its settings and the
 * save's line in the edit log are one step, on the whole API and the replica set (`oneWithItsLine`).
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_log_lines_selling_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/log-lines-selling-replica-set.test.ts
 */
const DATABASE = 'saha_textile_log_lines_selling_test';
const TODAY = '2026-11-20';

describe.skipIf(!canRun())('a selling rule and its line in the edit log', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
	}, 240_000);
	beforeEach(() => shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	it('a commission rule set made, changed, put to use and deleted, where the rules apply, and an exception', async () => {
		const rules = service(app, CommissionRulesService);
		const head = { name: 'Counter staff', description: '', use: 'counter' as const };
		const made = await oneWithItsLine('commission_rule_set.create', () =>
			rules.create({ ...head, copyFromId: null }, OWNER_ID),
		);
		const { id, revision } = made.done.ruleSet;
		expect(made.line).toMatchObject({ actorUserId: OWNER_ID, entityType: 'commission', entityId: id });
		const body = CommissionRuleSetSave.parse({ ...head, draft: ONE_PERCENT, revision });
		const saved = await oneWithItsLine('commission_rule_set.save', () => rules.save(id, body, OWNER_ID));
		expect(saved.done.ruleSet.revision).toBe(revision + 1);
		// Saved over the copy read before: refused, with no line.
		await expect(rules.save(id, body, OWNER_ID)).rejects.toMatchObject({ status: 409 });

		const live = await oneWithItsLine('commission_rule_set.activate', () =>
			rules.activate(id, { revision: revision + 1, acceptChanges: [] }, OWNER_ID),
		);
		expect(live.done).toMatchObject({ outcome: 'activated', version: 1 });
		expect(live.line).toMatchObject({
			entityId: id,
			metadata: { version: 1 },
			retentionTier: 'financial_security',
		});
		expect(await CommissionRuleSetVersionModel.countDocuments({ ruleSetId: id })).toBe(1);

		const on = await oneWithItsLine('commission_settings.switch', () =>
			rules.setSwitch({ enabled: true, revision: 0 }, OWNER_ID),
		);
		expect(on.line.metadata).toEqual({ enabled: true, was: false });
		const shops = await oneWithItsLine('commission_settings.shops', () =>
			rules.saveShops({ shops: [], revision: 1 }, OWNER_ID),
		);
		expect(shops.line).toMatchObject({ entityId: 'settings', metadata: { shops: [] } });

		const exception = CommissionExceptionWrite.parse({
			target: { kind: 'designation', designation: 'Helper' },
			choice: { kind: 'none' },
		});
		const added = await oneWithItsLine('commission_exception.create', () =>
			rules.saveException(null, exception, OWNER_ID),
		);
		const changed = await oneWithItsLine('commission_exception.update', () =>
			rules.saveException(added.done.id, { ...exception, note: 'Puja' }, OWNER_ID, added.done.updatedAt),
		);
		expect(changed.done).toMatchObject({ id: added.done.id, note: 'Puja' });
		await oneWithItsLine('commission_exception.delete', () => rules.removeException(added.done.id, OWNER_ID));
		await expect(rules.removeException(added.done.id, OWNER_ID)).rejects.toMatchObject({ status: 404 });

		const gone = await oneWithItsLine('commission_rule_set.delete', () =>
			rules.remove(id, live.done.outcome === 'activated' ? live.done.detail.ruleSet.revision : 0, OWNER_ID),
		);
		expect(gone.line.metadata).toEqual({ name: 'Counter staff' });
	});

	it('a delivery rule set made, changed, put to use and deleted, the zones, and an exception', async () => {
		const rules = service(app, ShippingAdminService);
		const [ready] = PREMADE_RULE_SETS;
		if (!ready) throw new Error('no pre-made set');
		const head = { name: 'By the piece', description: '', use: 'both' as const };
		const made = await oneWithItsLine('shipping_rule_set.create', () =>
			rules.create({ ...head, copyFromId: null }, OWNER_ID),
		);
		const { id, revision } = made.done.ruleSet;
		const body = ShippingRuleSetSave.parse({ ...head, draft: ready.body, revision });
		await oneWithItsLine('shipping_rule_set.save', () => rules.save(id, body, OWNER_ID));
		await expect(rules.save(id, body, OWNER_ID)).rejects.toMatchObject({ status: 409 });
		const live = await oneWithItsLine('shipping_rule_set.activate', () =>
			rules.activate(id, { revision: revision + 1, acceptChanges: [] }, OWNER_ID),
		);
		expect(live.done).toMatchObject({ outcome: 'activated', version: 1 });
		expect(await ShippingRuleSetVersionModel.countDocuments({ ruleSetId: id })).toBe(1);

		const { defaults } = await rules.overview();
		const zones = ShippingSettingsWrite.parse({ ...defaults, mixedRuleSets: 'highest', revision: 0 });
		const saved = await oneWithItsLine('shipping_settings.save', () => rules.saveSettings(zones, OWNER_ID));
		expect(saved.line).toMatchObject({ entityId: 'zones', metadata: { mixedRuleSets: 'highest' } });

		const free = ShippingExceptionWrite.parse({
			target: { kind: 'product', productId: 'prd_acc_tant' },
			domestic: { kind: 'free' },
			international: { kind: 'siteWide' },
		});
		await addCatalogue();
		const added = await oneWithItsLine('shipping_exception.create', () =>
			rules.saveException(null, free, OWNER_ID),
		);
		await oneWithItsLine('shipping_exception.update', () =>
			rules.saveException(added.done.id, free, OWNER_ID, added.done.updatedAt),
		);
		await oneWithItsLine('shipping_exception.delete', () => rules.removeException(added.done.id, OWNER_ID));
		await expect(rules.removeException(added.done.id, OWNER_ID)).rejects.toMatchObject({ status: 404 });

		await oneWithItsLine('shipping_rule_set.delete', () =>
			rules.remove(id, live.done.outcome === 'activated' ? live.done.detail.ruleSet.revision : 0, OWNER_ID),
		);
	});

	it('a price zone made, changed, put to use and deleted', async () => {
		const zones = service(app, ZonesService);
		const write = PriceZoneWrite.parse({
			code: 'WHOLESALE',
			name: 'Wholesale',
			rules: [
				{
					id: 'zrule_1',
					scope: { tier: 'allProducts' },
					price: { kind: 'percentOffBase', base: 'regularSelling', percent: 10 },
				},
			],
		});
		const made = await oneWithItsLine('zone.create', () => zones.create(write, OWNER_ID));
		const { id } = made.done;
		expect(made.line).toMatchObject({ entityType: 'zone', entityId: id, metadata: { code: 'WHOLESALE' } });
		const changed = await oneWithItsLine('zone.update', () =>
			zones.update(id, { ...write, name: 'Wholesale 2', revision: made.done.revision }, OWNER_ID),
		);
		const live = await oneWithItsLine('zone.live', () =>
			zones.setStatus(id, 'live', changed.done.revision, OWNER_ID),
		);
		expect(live.done.status).toBe('live');
		await oneWithItsLine('zone.delete', () => zones.remove(id, OWNER_ID));
		expect(await PriceZoneModel.exists({ _id: id })).toBeNull();
	});

	it('a coupon made, changed, turned on and off, alone and with others', async () => {
		const coupons = service(app, CouponsService);
		const write = (code: string, over: object = {}) =>
			CouponWrite.parse({
				code,
				title: code,
				kind: 'percentOff',
				value: 10,
				scope: { kind: 'wholeOrder' },
				...over,
			});
		const made = await oneWithItsLine('coupon.create', () => coupons.create(write('PUJA10'), OWNER_ID));
		const { id, revision } = made.done;
		await oneWithItsLine('coupon.update', () =>
			coupons.update(id, write('PUJA10', { value: 12, revision }), OWNER_ID),
		);
		const off = await oneWithItsLine('coupon.turn_off', () => coupons.setEnabled(id, false, OWNER_ID));
		expect(off.done.enabled).toBe(false);
		await oneWithItsLine('coupon.turn_on', () => coupons.setEnabled(id, true, OWNER_ID));

		// Of several, one used on an order is turned off instead of deleted: both, and the one line, or nothing.
		const other = await coupons.create(write('PUJA20'), OWNER_ID);
		await CouponUseModel.create({
			...{ _id: 'cu_1', couponId: other.id, buyerKey: 'customer:cus_1', orderId: 'ord_1' },
			at: new Date().toISOString(),
		});
		const ids = [id, other.id];
		const both = await oneWithItsLine('coupon.bulk_turnOff', () =>
			coupons.bulk({ action: 'turnOff', ids }, OWNER_ID),
		);
		expect([...both.done.done].sort()).toEqual([...ids].sort());
		await coupons.setEnabled(other.id, true, OWNER_ID);
		const deleted = await oneWithItsLine('coupon.bulk_delete', () =>
			coupons.bulk({ action: 'delete', ids }, OWNER_ID),
		);
		expect(deleted.done).toMatchObject({ done: [id], refused: [{ id: other.id, reason: 'used_on_orders' }] });
		expect(await CouponModel.findById(other.id).lean()).toMatchObject({ enabled: false });
	});

	it('the order settings, the number formats, an opening number and the answer at the start', async () => {
		const settings = service(app, OrderSettingsService);
		const { unreadable: _none, updatedAt: _at, updatedBy: _by, ...now } = await settings.getSettings();
		const orders = OrderSettingsWrite.parse(now);
		const saved = await oneWithItsLine('orders.settings', () => settings.saveSettings(orders, OWNER_ID));
		expect(saved.line).toMatchObject({ entityType: 'settings', actorUserId: OWNER_ID });
		await expect(settings.saveSettings(orders, OWNER_ID)).rejects.toMatchObject({ status: 409 });

		const numbering = async () => (await settings.getNumbering(OWNER_ID)).settings;
		const formats = DocumentNumberingWrite.parse(await numbering());
		await oneWithItsLine('orders.numbering', () => settings.saveNumbering(formats, OWNER_ID));
		const first = OpeningNumberWrite.parse({ type: 'moneyReceipt', year: '2026-27', lastNumber: 41 });
		const opening = await oneWithItsLine('orders.numbering.opening', () =>
			settings.setOpeningNumber(first, OWNER_ID),
		);
		expect(opening.line.metadata).toMatchObject({ series: 'moneyReceipt', lastNumber: 41, setBy: OWNER_ID });
		// Typed once more: told that it is there already, and no second line.
		await expect(settings.setOpeningNumber(first, OWNER_ID)).rejects.toMatchObject({ status: 409 });
		const { revision } = await numbering();
		const answered = await oneWithItsLine('orders.numbering.confirmed', () =>
			settings.confirmOpening({ answer: 'opening_numbers', revision }, OWNER_ID),
		);
		expect(answered.done.openingConfirmed).toMatchObject({ answer: 'opening_numbers', by: OWNER_ID });
	});

	it('a paper invoice book set up and changed', async () => {
		const books = service(app, PaperBooksService);
		const write = PaperBookWrite.parse({ locationId: shop.storeId, prefix: 'HB/', first: '001', last: '050' });
		const made = await oneWithItsLine('paper_book.added', () => books.save(null, write, owner));
		expect(made.line).toMatchObject({ entityType: 'paperBook', entityId: made.done.id });
		const changed = await oneWithItsLine('paper_book.changed', () =>
			books.save(made.done.id, { ...write, last: '100', revision: 0 }, owner),
		);
		expect(changed.line.metadata).toMatchObject({ before: { lastLeaf: 50 }, after: { lastLeaf: 100 } });
		expect(await PaperBookModel.findById(made.done.id).lean()).toMatchObject({ lastLeaf: 100, revision: 1 });

		// The form sent twice at the same moment: one book and one line, and the second is told the prefix is taken.
		const lines = () => AuditLogModel.countDocuments({ action: 'paper_book.added' });
		const had = await lines();
		const runs = await raceAtOnce(2, () => books.save(null, { ...write, prefix: 'KB/' }, owner));
		expect(runs.flatMap((run) => (run.ok ? [] : [run.error]))).toEqual([expect.objectContaining({ status: 400 })]);
		expect(await lines()).toBe(had + 1);
	});
});
