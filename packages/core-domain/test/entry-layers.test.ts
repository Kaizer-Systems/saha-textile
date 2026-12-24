import { describe, expect, it } from 'vitest';

import { boughtOnLine, drawEntryPieces, entryPiecesLeft, freeToReturn } from '../src/purchasing/index';

/** The truth table of a purchase entry's pieces: which layers hold them, where, and which of them a return draws. */
const MAIN = 'loc_main';
const SHOP = 'loc_shop';
const layer = (
	id: string,
	entryLineId: string | null,
	left: number,
	locationId: string | null,
	day = '2026-08-10',
) => ({
	id,
	entryLineId,
	quantityRemaining: left,
	locationId,
	receivedAt: `${day}T06:30:00.000Z`,
});

describe('where a layer’s pieces were bought', () => {
	it.each([
		['the entry’s own layer', { purchaseInvoiceId: 'pe_1', sourceLineId: 'l1' }, 'l1'],
		[
			'one a transfer made',
			{ sourceType: 'transfer', purchaseInvoiceId: 'pe_1', sourceLineId: 'trl_9', entryLineId: 'l1' },
			'l1',
		],
		[
			'one a transfer made before the link',
			{ sourceType: 'transfer', purchaseInvoiceId: null, sourceLineId: 'trl_9' },
			null,
		],
		['an entry with no line', { sourceType: 'transfer', purchaseInvoiceId: 'pe_1', sourceLineId: 'trl_9' }, null],
		['opening stock', { sourceType: 'opening_stock', purchaseInvoiceId: null, sourceLineId: null }, null],
	])('%s', (_name, from, line) => {
		expect(boughtOnLine(from)).toEqual(line ? { purchaseInvoiceId: 'pe_1', entryLineId: line } : null);
	});
});

describe('what is left of an entry line’s pieces, and what a return draws', () => {
	const layers = [
		layer('b', 'l1', 4, SHOP),
		layer('a', 'l1', 3, SHOP, '2026-08-01'),
		layer('used', 'l1', 0, SHOP, '2026-07-01'),
		layer('old', 'l1', 2, null),
		layer('other', 'l2', 9, SHOP),
		layer('none', null, 9, SHOP),
	];
	it('counts every layer of the line, a layer that names no place at the default location', () => {
		expect(entryPiecesLeft(layers, 'l1', { here: SHOP, home: MAIN })).toEqual({ here: 7, elsewhere: 2 });
		expect(entryPiecesLeft(layers, 'l1', { here: MAIN, home: MAIN })).toEqual({ here: 2, elsewhere: 7 });
		expect(entryPiecesLeft(layers, 'l9', { here: SHOP, home: MAIN })).toEqual({ here: 0, elsewhere: 0 });
	});
	it.each([
		[2, [['a', 2]]],
		[3, [['a', 3]]],
		[
			5,
			[
				['a', 3],
				['b', 2],
			],
		],
		[
			7,
			[
				['a', 3],
				['b', 4],
			],
		],
		[8, null],
	] as const)('%i pieces at the shop', (quantity, parts) => {
		expect(drawEntryPieces(layers, 'l1', { here: SHOP, home: MAIN }, quantity)).toEqual(
			parts && parts.map(([layerId, part]) => ({ layerId, quantity: part })),
		);
	});
});

describe('what can go back to the supplier', () => {
	const facts = {
		entryLineId: 'l1',
		accepted: 10,
		missing: 0,
		returnedBefore: 0,
		claimedShortBefore: 0,
		onHand: 6,
		held: 0,
		reserved: 0,
		layerRemaining: 6,
		layerElsewhere: 4,
		soldBy: 'piece' as const,
	};
	it('is what is at the place it is sent from', () => {
		expect(freeToReturn(facts, 'return_goods')).toEqual({
			max: 6,
			capReason: 'Only 6 from this entry is at this location; 4 is at another.',
		});
	});
	it('is nothing from a place under another GSTIN, or for pieces held at another place', () => {
		expect(freeToReturn({ ...facts, otherGstin: true }, 'return_goods')).toMatchObject({
			max: 0,
			capReason: expect.stringContaining('another GSTIN'),
		});
		expect(freeToReturn(facts, 'return_goods', { quantity: 2, elsewhere: true })).toMatchObject({
			max: 0,
			capReason: expect.stringContaining('held at another location'),
		});
		expect(freeToReturn(facts, 'return_goods', { quantity: 2 })).toEqual({ max: 2, capReason: null });
	});
});
