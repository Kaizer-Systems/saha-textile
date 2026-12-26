import { describe, expect, it } from 'vitest';

import {
	CountAgainItem,
	EntryAgainstCount,
	EntryCountAgain,
	PurchaseCountMet,
	PurchasePost,
	PurchasePostPreviewQuery,
	PurchaseTwoPlaces,
	PurchaseTwoPlacesQuery,
	StockCountLine,
} from '../src/index';

/** A bill entered after its goods came: its two places in the books, and what a stock count had of it already. */

const refusedAt = (parsed: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
	parsed.error?.issues.map(({ path }) => path.join('.'));

describe('the two places of a late bill', () => {
	it('reads the books’ day and the return’s month, each of them absent when there is none', () => {
		const places = { booksOn: '2026-10-28', booksOpen: true, creditIn: '2026-12', filedMonth: '2026-10' };
		expect(PurchaseTwoPlaces.parse(places)).toEqual(places);
		const none = { booksOn: null, booksOpen: false, creditIn: null, filedMonth: null };
		expect(PurchaseTwoPlaces.parse(none)).toEqual(none);
		expect(refusedAt(PurchaseTwoPlaces.safeParse({ ...places, creditIn: '2026-13' }))).toEqual(['creditIn']);
	});

	it('asks with the bill’s two days, the supplier and place once they are chosen', () => {
		const days = { billDate: '2026-10-26', goodsReceivedOn: '2026-10-28' };
		expect(PurchaseTwoPlacesQuery.parse(days)).toEqual(days);
		expect(refusedAt(PurchaseTwoPlacesQuery.safeParse({ billDate: '2026-10-26' }))).toEqual(['goodsReceivedOn']);
	});
});

describe('a stock count and a bill entered after it', () => {
	it('takes the answer for goods of the count’s own day as a word in an address and as yes or no in a posting', () => {
		expect(PurchasePostPreviewQuery.parse({})).toEqual({});
		expect(PurchasePostPreviewQuery.parse({ counted: 'false' })).toEqual({ counted: 'false' });
		expect(refusedAt(PurchasePostPreviewQuery.safeParse({ counted: 'maybe' }))).toEqual(['counted']);
		const post = { acceptWarningCodes: [], requestKey: 'post-0123456789' };
		for (const counted of [true, false, null])
			expect(PurchasePost.parse({ ...post, counted }).counted).toBe(counted);
		// A page from before the question sends none.
		expect(PurchasePost.parse(post).counted).toBeUndefined();
		expect(refusedAt(PurchasePost.safeParse({ ...post, counted: 'yes' }))).toEqual(['counted']);
	});

	it('keeps on the entry what each count gave up, on the count line which bill took it, and never nought pieces', () => {
		const against = {
			countId: 'sc_9',
			number: 'SC-9',
			day: '2026-12-10',
			variantId: 'v1',
			units: 3,
			gainINR: 9_000,
			countLayerId: 'layer_count',
			swapped: [{ layerId: 'layer_bill', units: 1 }],
		};
		expect(EntryAgainstCount.parse(against)).toEqual(against);
		// Hidden from a person who sees no cost.
		expect(EntryAgainstCount.parse({ ...against, gainINR: null }).gainINR).toBeNull();
		expect(refusedAt(EntryAgainstCount.safeParse({ ...against, units: 0 }))).toEqual(['units']);

		const came = {
			entryId: 'pe_1',
			number: 'PE/26-27/00041',
			units: 3,
			goodsOn: '2026-12-08',
			enteredOn: '2026-12-26',
			gainINR: null,
		};
		expect(StockCountLine.shape.cameWith.parse([came])).toEqual([came]);
		expect(StockCountLine.shape.cameWith.parse(undefined)).toBeUndefined();
	});

	it('says before posting what each count found, takes and missed', () => {
		const met = {
			variantId: 'v1',
			sku: 'TANT-1',
			soldBy: 'piece',
			units: 5,
			number: 'SC-9',
			day: '2026-12-10',
			found: 3,
			takes: 3,
			unseen: 2,
			gainINR: 9_000,
			asks: false,
		};
		expect(PurchaseCountMet.parse(met)).toEqual(met);
		expect(refusedAt(PurchaseCountMet.safeParse({ ...met, unseen: -1 }))).toEqual(['unseen']);
	});

	it('lists what to count again until a count takes it off', () => {
		const waits = {
			variantId: 'v1',
			units: 2,
			countId: 'sc_9',
			countNumber: 'SC-9',
			countDay: '2026-12-10',
			countedIn: null,
		};
		expect(EntryCountAgain.parse(waits)).toEqual(waits);
		expect(EntryCountAgain.parse({ ...waits, countedIn: 'sc_12' }).countedIn).toBe('sc_12');
		// The list's own row names the bill it came with and its goods' day.
		expect(
			refusedAt(
				CountAgainItem.omit({ item: true }).safeParse({
					locationId: null,
					units: 2,
					entryId: 'pe_1',
					entryNumber: 'PE/26-27/00041',
					countNumber: 'SC-9',
					countDay: '2026-12-10',
				}),
			),
		).toEqual(['goodsOn']);
	});
});
