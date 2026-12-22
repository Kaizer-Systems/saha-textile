import type { OrderLine } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { isSplit, lineFrom, orderLineKey, placesOf, travelGroup, withPlan } from '../src/orders/places';

const line = (lineId: string | undefined, more: Partial<OrderLine> = {}) =>
	({ lineId, sku: `SKU-${lineId ?? 'x'}`, parentLineId: null, ...more }) as OrderLine;

describe('places an order goes from (Order to Invoice brief, approved 22 Dec 2026)', () => {
	it('reads a line place from the line, then the order', () => {
		expect(lineFrom({ shipsFromLocationId: 'bar' }, { fromLocationId: 'salt' })).toBe('salt');
		expect(lineFrom({ shipsFromLocationId: 'bar' }, {})).toBe('bar');
		expect(lineFrom({ shipsFromLocationId: null }, { fromLocationId: null })).toBeNull();
		expect(lineFrom({}, {})).toBeNull();
		expect(orderLineKey({ lineId: undefined, sku: 'S' })).toBe('S');
	});

	it('lists the places, the main one first, and says when it is split', () => {
		const lines = [line('a', { fromLocationId: 'bar' }), line('b', { fromLocationId: 'salt' }), line('c')];
		expect(placesOf({ shipsFromLocationId: 'bar', lines })).toEqual(['bar', 'salt']);
		expect(isSplit({ shipsFromLocationId: 'bar', lines })).toBe(true);
		expect(placesOf({ shipsFromLocationId: null, lines: [line('a')] })).toEqual([]);
		expect(isSplit({ shipsFromLocationId: 'bar', lines: [line('a')] })).toBe(false);
	});

	it('groups a set piece and a free item under their top line', () => {
		const set = line('set', { role: 'bundle' });
		const piece = line('p1', { parentLineId: 'set' });
		const free = line('f1', { parentLineId: 'p1' });
		const lost = line('o1', { parentLineId: 'gone' });
		const lines = [set, piece, free, lost];
		expect(travelGroup(lines, free)).toBe('set');
		expect(travelGroup(lines, lost)).toBe('o1');
	});

	it('applies a plan: one place clears line places, a split gives every line one', () => {
		const set = line('set', { role: 'bundle' });
		const p1 = line('p1', { parentLineId: 'set' });
		const a = line('a', { fromLocationId: 'old' });
		const made = line('m', { madeToOrder: true });
		const order = { shipsFromLocationId: null as string | null, lines: [set, p1, a, made] };
		const one = withPlan(order, { places: ['bar'], lines: { p1: 'bar', a: 'bar' } });
		expect(one.shipsFromLocationId).toBe('bar');
		expect(one.lines.map((l) => l.fromLocationId ?? null)).toEqual([null, null, null, null]);
		expect(withPlan(order, null).shipsFromLocationId).toBeNull();
		const split = withPlan(order, { places: ['bar', 'salt'], lines: { p1: 'salt', a: 'bar' } });
		expect(split.shipsFromLocationId).toBe('bar');
		expect(split.lines.map((l) => l.fromLocationId)).toEqual(['salt', 'salt', 'bar', 'bar']);
	});
});
