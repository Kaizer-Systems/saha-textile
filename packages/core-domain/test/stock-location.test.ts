import { describe, expect, it } from 'vitest';

import {
	defaultStockLocation,
	offWebsiteLocations,
	stockShowsOnWebsite,
	websiteFreeToSell,
} from '../src/locations/stock-location';

const loc = (
	id: string,
	patch: { active?: boolean; warehouse?: boolean; shipsOnline?: boolean; createdAt?: string } = {},
) => ({
	id,
	active: patch.active ?? true,
	warehouse: patch.warehouse ?? true,
	shipsOnline: patch.shipsOnline ?? false,
	createdAt: patch.createdAt ?? '2026-11-23T00:00:00.000Z',
});

describe('default stock location (accounts brief F4)', () => {
	it('picks the first active warehouse that ships online, else the first active warehouse', () => {
		expect(
			defaultStockLocation([
				loc('store', { createdAt: '2026-11-01T00:00:00.000Z' }),
				loc('online', { shipsOnline: true, createdAt: '2026-11-05T00:00:00.000Z' }),
			]),
		).toBe('online');
		expect(
			defaultStockLocation([
				loc('b', { createdAt: '2026-11-02T00:00:00.000Z' }),
				loc('a', { createdAt: '2026-11-01T00:00:00.000Z' }),
			]),
		).toBe('a');
		expect(
			defaultStockLocation([
				loc('office', { warehouse: false }),
				loc('off', { active: false, shipsOnline: true }),
			]),
		).toBeNull();
	});
});

describe('stock for the website (brief "Locations, refunds and money from abroad" §2, decision 4 Option A)', () => {
	it('counts only active locations that hold stock and ship online orders', () => {
		expect(stockShowsOnWebsite(loc('bar', { shipsOnline: true }))).toBe(true);
		expect(stockShowsOnWebsite(loc('mad'))).toBe(false);
		expect(stockShowsOnWebsite(loc('off', { shipsOnline: true, active: false }))).toBe(false);
		expect(stockShowsOnWebsite(loc('office', { shipsOnline: true, warehouse: false }))).toBe(false);
		expect(
			offWebsiteLocations([
				loc('bar', { shipsOnline: true }),
				loc('mad'),
				loc('off', { shipsOnline: true, active: false }),
			]),
		).toEqual(['mad', 'off']);
	});

	it('sells free stock less what is free at locations off the website', () => {
		expect(websiteFreeToSell({ quantity: 10, held: 1, reserved: 2, offWebsite: 4 })).toBe(3);
		// Nothing kept off the website, and older rows without held or kept-for-orders figures.
		expect(websiteFreeToSell({ quantity: 10 })).toBe(10);
	});

	it('sells none online, never a negative count, when the shipping location went below zero (audit 2 A-13)', () => {
		// Barasat sold 5 of its 1 by admin order (−4); the stores hold 119 free, kept off the website.
		expect(websiteFreeToSell({ quantity: 115, offWebsite: 119 })).toBe(0);
	});
});
