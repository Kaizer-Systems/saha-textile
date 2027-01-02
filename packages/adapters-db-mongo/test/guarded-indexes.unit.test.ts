import { describe, expect, it, vi } from 'vitest';

import { COLLECTION_NAMES } from '../src/collection-names';
import { reconcileIndexes } from '../src/migrations/reconcile-indexes';
import {
	CHECKOUT_ORDER_KEY,
	GUARDED_INDEXES,
	SOLD_CARD_LINE_KEY,
	STANDING_ORDER_STATUSES,
	guardedIndexNames,
} from '../src/models/guarded-indexes';
import { describeDrift } from '../src/release/coupon-counts';
import { describeTwice, type LineIssuedTwice } from '../src/release/gift-card-line-key';

describe('guarded indexes', () => {
	it('name one live sold gift card per order line, on the gift card collection only', () => {
		expect(SOLD_CARD_LINE_KEY).toEqual({
			collection: COLLECTION_NAMES.GiftCard,
			name: 'sold_card_order_line',
			key: { orderId: 1, lineId: 1 },
			partialFilterExpression: { kind: 'sold', blocked: null, refundedAt: null },
		});
		expect([...guardedIndexNames(COLLECTION_NAMES.GiftCard)]).toEqual(['sold_card_order_line']);
		expect(guardedIndexNames('products').size).toBe(0);
	});

	it('name every rule a person may have to settle first, each on its own collection', () => {
		expect(GUARDED_INDEXES.map(({ collection, name, key }) => [collection, name, Object.keys(key)])).toEqual([
			['giftCards', 'sold_card_order_line', ['orderId', 'lineId']],
			['taxInvoices', 'issued_invoice_order_line', ['orderId', 'lines.lineId']],
			['shipments', 'order_parcel_number', ['orderId', 'number']],
			['paymentRequests', 'order_request_number', ['orderId', 'number']],
			['tdsChallans', 'tds_challan_month_section_line_cin', ['month', 'code', 'line', 'payee', 'cinKey']],
			['employees', 'employee_login', ['userId']],
			['orders', 'shop_order_per_checkout', ['checkoutKey']],
			['paymentDisputes', 'open_dispute_per_payment', ['paymentId']],
		]);
	});

	it('keep a checkout’s key on every order but a cancelled one, older stored statuses included', () => {
		expect(STANDING_ORDER_STATUSES).toEqual([
			'open',
			'awaiting_payment',
			'placed',
			'processing',
			'packed',
			'shipped',
			'out_for_delivery',
			'delivered',
			'not_delivered',
			'pending',
			'paid',
		]);
		expect(CHECKOUT_ORDER_KEY.partialFilterExpression).toEqual({
			checkoutKey: { $type: 'string' },
			status: { $in: STANDING_ORDER_STATUSES },
		});
	});

	it('are neither leftovers nor dropped when the index step rebuilds their collection', async () => {
		const things = {
			schema: { indexes: () => [[{ a: 1 }, {}]] },
			collection: {
				collectionName: 'things',
				indexes: async () => [
					{ name: '_id_', key: { _id: 1 } },
					{ name: 'kept_by_its_step', key: { b: 1 }, unique: true },
					{ name: 'old_1', key: { old: 1 } },
				],
			},
			diffIndexes: vi.fn(async () => ({ toDrop: ['kept_by_its_step', 'old_1'], toCreate: [[{ a: 1 }, {}]] })),
			cleanIndexes: vi.fn(async () => []),
			createIndexes: vi.fn(async () => undefined),
			syncIndexes: vi.fn(async () => []),
		};
		const guarded = [
			{ collection: 'things', name: 'kept_by_its_step', key: { b: 1 }, partialFilterExpression: {} },
		] as const;
		const report = await reconcileIndexes([things as never], { guarded });
		expect(report.entries[0]).toMatchObject({ dropped: ['old_1'], missing: ['{"a":1}'] });
		expect(things.cleanIndexes).toHaveBeenCalledWith({ toDrop: ['old_1'] });
		expect(things.createIndexes).toHaveBeenCalledWith({ toCreate: [[{ a: 1 }, {}]] });
		expect(things.syncIndexes).not.toHaveBeenCalled();
	});
});

describe('the release’s words', () => {
	const line = (index: number, over: Partial<LineIssuedTwice> = {}): LineIssuedTwice => ({
		orderId: `ord_${index}`,
		orderNumber: `ST-2612-${String(index).padStart(6, '0')}`,
		lineId: 'line_1',
		keptCardId: `gc_${index}a`,
		cards: [
			{ id: `gc_${index}a`, last4: 'AAAA', status: 'active', createdAt: 'x', heldBy: 'cus_1' },
			{ id: `gc_${index}b`, last4: 'BBBB', status: 'not_added', createdAt: 'y', heldBy: null },
		],
		...over,
	});

	it('name the first twenty lines issued twice, by order number or else by order id', () => {
		expect(describeTwice([line(1, { orderNumber: null })])).toBe(
			'ord_1 line line_1: keep ••••AAAA, block ••••BBBB',
		);
		const many = describeTwice(Array.from({ length: 22 }, (_, index) => line(index + 1)));
		expect(many.split('; ')).toHaveLength(21);
		expect(many).toMatch(
			/ST-2612-000020 line line_1: keep ••••AAAA, block ••••BBBB; and 2 more in Governance › Audit$/,
		);
	});

	it('name the first twenty drifted coupons', () => {
		const drift = Array.from({ length: 21 }, (_, index) => ({
			couponId: `c${index}`,
			code: `C${index}`,
			stored: 2,
			rows: 1,
		}));
		expect(describeDrift(drift.slice(0, 1))).toBe('C0 2 → 1');
		expect(describeDrift(drift)).toMatch(/C19 2 → 1, and 1 more$/);
	});
});
