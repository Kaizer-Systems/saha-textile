import { describe, expect, it } from 'vitest';

import { routeOrder, type RoutingInput } from '../src/locations/order-routing';

const row = (variantId: string, locationId: string, onHand: number, held = 0, reserved = 0) => ({
	variantId,
	productId: 'p',
	locationId,
	onHand,
	held,
	reserved,
	updatedAt: null,
});
const input = (stock: ReturnType<typeof row>[], more: Partial<RoutingInput> = {}): RoutingInput => ({
	lines: [
		{ key: 'l1', variantId: 'saree', quantity: 1 },
		{ key: 'l2', variantId: 'petticoat', quantity: 1 },
	],
	stock,
	shippingLocationIds: ['bar', 'salt'],
	defaultLocationId: 'bar',
	...more,
});
const at = (place: string) => ({ places: [place], lines: { l1: place, l2: place } });

describe('order routing (accounts brief M1, M2; Order to Invoice brief, approved 22 Dec 2026)', () => {
	it('sends an order from the one place that has every piece, the main warehouse first', () => {
		const both = input([
			row('saree', 'bar', 2),
			row('petticoat', 'bar', 5),
			row('saree', 'salt', 1),
			row('petticoat', 'salt', 1),
		]);
		expect(routeOrder(both, { mode: 'auto' })).toMatchObject({ assign: at('bar'), suggestion: at('bar') });
		expect(routeOrder(both, { mode: 'auto_no_split' })).toMatchObject({ assign: at('bar') });
		expect(routeOrder(both, { mode: 'manual' })).toMatchObject({ assign: null, suggestion: at('bar') });
	});

	it('prefers a place near the buyer when the main warehouse lacks a piece', () => {
		const stock = [
			row('saree', 'salt', 1),
			row('petticoat', 'salt', 1),
			row('saree', 'gar', 1),
			row('petticoat', 'gar', 1),
		];
		const far = input(stock, { shippingLocationIds: ['bar', 'salt', 'gar'] });
		expect(routeOrder(far, { mode: 'auto' }).assign).toEqual(at('salt'));
		const near = input(stock, { shippingLocationIds: ['bar', 'salt', 'gar'], nearLocationIds: ['gar'] });
		expect(routeOrder(near, { mode: 'auto' }).assign).toEqual(at('gar'));
	});

	it('splits into two parcels by itself only with "Decide automatically"', () => {
		// Barasat has the saree; its petticoat is held, the only free one is at Salt Lake.
		const split = input([row('saree', 'bar', 1), row('petticoat', 'bar', 1, 1), row('petticoat', 'salt', 20)]);
		const plan = { places: ['bar', 'salt'], lines: { l1: 'bar', l2: 'salt' } };
		const auto = routeOrder(split, { mode: 'auto' });
		expect(auto).toMatchObject({ assign: plan, suggestion: plan });
		expect(auto.candidates).toEqual([
			{ locationId: 'bar', has: 1, of: 2 },
			{ locationId: 'salt', has: 1, of: 2 },
		]);
		expect(routeOrder(split, { mode: 'auto_no_split' })).toMatchObject({ assign: null, suggestion: plan });
		expect(routeOrder(split, { mode: 'manual' })).toMatchObject({ assign: null, suggestion: plan });
	});

	it('leaves three places to a manager, with the split worked out', () => {
		const three = input([row('a', 'bar', 1), row('b', 'salt', 1), row('c', 'gar', 1)], {
			lines: [
				{ key: 'l1', variantId: 'a', quantity: 1 },
				{ key: 'l2', variantId: 'b', quantity: 1 },
				{ key: 'l3', variantId: 'c', quantity: 1 },
			],
			shippingLocationIds: ['bar', 'salt', 'gar'],
		});
		expect(routeOrder(three, { mode: 'auto' })).toMatchObject({
			assign: null,
			suggestion: { places: ['bar', 'salt', 'gar'], lines: { l1: 'bar', l2: 'salt', l3: 'gar' } },
		});
	});

	it('keeps a set together and never splits one line between places', () => {
		// The set's two pieces are at Barasat only as one of each; Salt Lake has both too. Line l3 needs 2 sarees.
		const sets = input(
			[row('blouse', 'bar', 1), row('saree', 'bar', 1), row('blouse', 'salt', 1), row('saree', 'salt', 1)],
			{
				lines: [
					{ key: 'p1', variantId: 'blouse', quantity: 1, group: 'set' },
					{ key: 'p2', variantId: 'saree', quantity: 1, group: 'set' },
				],
			},
		);
		expect(routeOrder(sets, { mode: 'auto' }).assign).toEqual({ places: ['bar'], lines: { p1: 'bar', p2: 'bar' } });
		const two = input([row('saree', 'bar', 1), row('saree', 'salt', 1)], {
			lines: [{ key: 'l3', variantId: 'saree', quantity: 2 }],
		});
		expect(routeOrder(two, { mode: 'auto' })).toMatchObject({ assign: null, suggestion: null });
	});

	it('finds no plan when a piece is nowhere free, and nothing for an order with no stocked pieces', () => {
		const short = input([row('saree', 'bar', 1)]);
		expect(routeOrder(short, { mode: 'auto' })).toMatchObject({ assign: null, suggestion: null });
		const shortThree = input([row('saree', 'bar', 1)], { shippingLocationIds: ['bar', 'salt', 'gar'] });
		expect(routeOrder(shortThree, { mode: 'auto' })).toMatchObject({ assign: null, suggestion: null });
		const none = { ...input([row('saree', 'bar', 2)]), lines: [] };
		expect(routeOrder(none, { mode: 'auto' })).toMatchObject({ assign: null, suggestion: null });
		// Stock rows at a place that doesn't ship online are not counted.
		const elsewhere = input([row('saree', 'shop', 5), row('petticoat', 'shop', 5)]);
		expect(routeOrder(elsewhere, { mode: 'auto' }).suggestion).toBeNull();
	});
});
