import { describe, expect, it } from 'vitest';

import { boxLedgerName, boxLedgersBehind, placeNameTurn } from '../src/cash/box-ledgers';

describe('the ledger of a cash box', () => {
	const box = (id: string, over: object = {}) => ({
		name: `Till ${id}`,
		ledgerId: `led_${id}`,
		locationId: 'loc_1',
		active: true,
		...over,
	});
	const ledger = (id: string, name: string, active = true) => ({ id: `led_${id}`, name, active }) as never;
	const places = [{ id: 'loc_1', name: 'Gariahat' }];

	it('is named after the box and its location, and one turn stands for a location’s name', () => {
		expect(boxLedgerName('Counter till', 'Gariahat')).toBe('Counter till · Gariahat');
		expect(placeNameTurn('loc_1')).toBe('place-name:loc_1');
	});

	it('is behind when its name or its switch is another than the box has now', () => {
		const ledgers = [
			ledger('a', 'Till a · Gariahat'),
			ledger('b', 'Till b · Old name'),
			ledger('c', 'Till c · Gariahat', false),
		];
		expect(boxLedgersBehind([box('a'), box('b'), box('c')], places, ledgers)).toEqual([
			{ ledger: ledgers[1], name: 'Till b · Gariahat', active: true },
			{ ledger: ledgers[2], name: 'Till c · Gariahat', active: true },
		]);
	});

	it('is left alone when the box’s location or the ledger isn’t among those read', () => {
		expect(boxLedgersBehind([box('a', { locationId: 'loc_9' })], places, [ledger('a', 'Old')])).toEqual([]);
		expect(boxLedgersBehind([box('a')], places, [])).toEqual([]);
	});
});
