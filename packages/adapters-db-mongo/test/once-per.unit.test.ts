import { describe, expect, it } from 'vitest';

import { GUARDED_INDEXES } from '../src/models/guarded-indexes';
import { declaredIndexes, enforces, missingOncePer, ONCE_PER, type OncePerRule } from '../src/once-per';
import { allModels } from '../src/release/database-steps';

/** "Once per" rules (NCOPY-DESIGN §3.2): each is a unique index, so two copies racing end with one row. */

const rule: OncePerRule = {
	rule: 'one thing per order line',
	collection: 'things',
	key: { orderId: 1, lineId: 1 },
	partialFilterExpression: { kind: 'sold', blocked: null },
};

describe('which index enforces a rule', () => {
	it('a unique index with the same key in the same order and the same partial filter', () => {
		expect(
			enforces(
				{
					key: { orderId: 1, lineId: 1 },
					unique: true,
					partialFilterExpression: { blocked: null, kind: 'sold' },
				},
				rule,
			),
		).toBe(true);
		expect(enforces({ key: { a: 1 }, unique: true }, { rule: 'a', collection: 'x', key: { a: 1 } })).toBe(true);
	});

	it('not an index that is not unique, keys other fields or another order, or filters other rows', () => {
		const same = { key: { orderId: 1, lineId: 1 }, partialFilterExpression: rule.partialFilterExpression };
		expect(enforces({ ...same }, rule)).toBe(false);
		expect(enforces({ ...same, unique: false }, rule)).toBe(false);
		expect(enforces({ ...same, unique: true, key: { lineId: 1, orderId: 1 } }, rule)).toBe(false);
		expect(enforces({ ...same, unique: true, key: { orderId: 1 } }, rule)).toBe(false);
		expect(enforces({ ...same, unique: true, partialFilterExpression: { kind: 'sold' } }, rule)).toBe(false);
		expect(enforces({ key: same.key, unique: true }, rule)).toBe(false);
		const listed = { ...same, unique: true, partialFilterExpression: { kind: { $in: ['sold', 'promo'] } } };
		expect(enforces(listed, { ...rule, partialFilterExpression: { kind: { $in: ['promo', 'sold'] } } })).toBe(
			false,
		);
		expect(enforces(listed, { ...rule, partialFilterExpression: { kind: { $in: ['sold', 'promo'] } } })).toBe(true);
	});

	it('lists the rules no index of their collection enforces', () => {
		const other: OncePerRule = { rule: 'one per key', collection: 'others', key: { key: 1 } };
		const indexes = (collection: string) =>
			collection === 'things'
				? [
						{
							key: { orderId: 1, lineId: 1 },
							unique: true,
							partialFilterExpression: rule.partialFilterExpression,
						},
					]
				: [];
		expect(missingOncePer([rule, other], indexes)).toEqual([other]);
	});
});

describe('the declared indexes', () => {
	it('come from each schema, plus the guarded ones their release steps build', () => {
		const model = (
			collectionName: string,
			indexes: Array<[Record<string, unknown>, Record<string, unknown>?]>,
		) => ({
			collection: { collectionName },
			schema: { indexes: () => indexes },
		});
		const read = declaredIndexes(
			[
				model('a', [
					[{ x: 1 }, { unique: true, partialFilterExpression: { x: { $type: 'string' } } }],
					[{ y: 1 }],
				]),
				model('a', [[{ z: 1 }, { unique: false }]]),
			],
			[{ collection: 'b', key: { w: 1 }, partialFilterExpression: { live: true } }],
		);
		expect(read('a')).toEqual([
			{ key: { x: 1 }, unique: true, partialFilterExpression: { x: { $type: 'string' } } },
			{ key: { y: 1 }, unique: false, partialFilterExpression: undefined },
			{ key: { z: 1 }, unique: false, partialFilterExpression: undefined },
		]);
		expect(read('b')).toEqual([{ key: { w: 1 }, unique: true, partialFilterExpression: { live: true } }]);
		expect(read('c')).toEqual([]);
		expect(declaredIndexes([])('a')).toEqual([]);
	});

	it('hold a unique index for every rule of the list', () => {
		expect(missingOncePer(ONCE_PER, declaredIndexes(allModels(), GUARDED_INDEXES))).toEqual([]);
		expect(new Set(ONCE_PER.map((one) => one.rule)).size).toBe(ONCE_PER.length);
	});

	it('never filter a unique index by a type alone, which no plain lookup is answered from (`IS_TEXT`)', () => {
		const typed = allModels().flatMap((model) =>
			model.schema
				.indexes()
				.filter(([, options]) => options.unique && JSON.stringify(options).includes('$type'))
				.map(([key]) => `${model.modelName} ${JSON.stringify(key)}`),
		);
		expect(typed).toEqual([]);
	});

	it('mark the guarded rules, which no schema declares', () => {
		const guarded = ONCE_PER.filter((one) => one.guarded);
		expect(guarded.map((one) => one.collection)).toEqual([
			'giftCards',
			'taxInvoices',
			'shipments',
			'paymentRequests',
			'paymentDisputes',
			'tdsChallans',
			'employees',
			'orders',
		]);
		expect(missingOncePer(guarded, declaredIndexes(allModels()))).toEqual(guarded);
	});
});
