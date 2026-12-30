import { describe, expect, it } from 'vitest';

import { categoryPlaces, placesToCorrect } from '../src/index';

const row = (id: string, parentId: string | null) => ({ id, parentId });

describe('where categories stand, from their parents alone', () => {
	it('gives each its line from the top down, whatever order they come in', () => {
		const { places, circles, parentGone } = categoryPlaces([row('c', 'b'), row('a', null), row('b', 'a')]);
		expect([...places.values()]).toEqual([
			{ id: 'c', ancestors: ['a', 'b'], path: ['a', 'b', 'c'], depth: 2 },
			{ id: 'a', ancestors: [], path: ['a'], depth: 0 },
			{ id: 'b', ancestors: ['a'], path: ['a', 'b'], depth: 1 },
		]);
		expect({ circles, parentGone }).toEqual({ circles: [], parentGone: [] });
	});

	it('names a circle once, and places neither it nor what is under it', () => {
		const { places, circles } = categoryPlaces([
			row('under', 'x'),
			row('x', 'y'),
			row('y', 'x'),
			row('self', 'self'),
			row('top', null),
		]);
		expect(circles).toEqual([['x', 'y'], ['self']]);
		expect([...places.keys()]).toEqual(['top']);
	});

	it('starts the line at a category whose parent is not there, and names it', () => {
		const { places, parentGone } = categoryPlaces([row('left', 'gone'), row('child', 'left')]);
		expect(parentGone).toEqual(['left']);
		expect(places.get('child')).toEqual({ id: 'child', ancestors: ['left'], path: ['left', 'child'], depth: 1 });
	});

	it('gives only the places whose stored copy says something else', () => {
		const right = { id: 'b', ancestors: ['a'], path: ['a', 'b'], depth: 1 };
		const { places } = categoryPlaces([row('a', null), row('b', 'a')]);
		expect(placesToCorrect([right, { id: 'circle', ancestors: [], path: [], depth: 0 }], places)).toEqual([]);
		for (const wrong of [{ depth: 0 }, { ancestors: ['old'] }, { ancestors: [] }, { path: ['old', 'b'] }])
			expect(placesToCorrect([{ ...right, ...wrong }], places)).toEqual([right]);
	});
});
