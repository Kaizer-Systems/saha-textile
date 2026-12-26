import 'reflect-metadata';

import { ServiceUnavailableException } from '@nestjs/common';
import { PromotionalSmsHoursRule } from '@saha-textile/contracts';
import type { SmsSendWindow, TimeZoneDataPort } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { BackInStockMovement } from '../src/infra/back-in-stock-movement';
import { FollowedStockMovement } from '../src/infra/followed-stock-movement';
import { LocationStockMovement } from '../src/infra/location-stock-movement';
import { buildMailboxTokenStore } from '../src/infra/mail-adapters-factory';
import { PersistenceModule } from '../src/infra/persistence.module';
import {
	BUNDLE_READER,
	DOCUMENT_RENDERER,
	INSIGHTS_GLOBE_REPOSITORY,
	POSTAL_PLACE_REPOSITORY,
	PRODUCT_VARIANT_REPOSITORY,
	QUEUE_STATS,
	SALE_PRICE_BOOK,
	SEARCH_PORT,
	SEO_REDIRECT_REPOSITORY,
	SMS_SEND_WINDOW,
	STOCK_MOVEMENT,
	SUPPLIER_REPOSITORY,
	TIME_ZONE_DATA_PORT,
} from '../src/infra/tokens';
import { UnavailableMailboxAdapter } from '../src/infra/unavailable-mailbox.adapter';
import { UnavailableYouTubeAdapter } from '../src/infra/unavailable-youtube.adapter';
import { LanguageStore } from '../src/languages/language-store';

const factoryFor = (token: unknown) => {
	const providers = Reflect.getMetadata('providers', PersistenceModule) as Array<{
		provide: unknown;
		useFactory?: (...args: never[]) => unknown;
	}>;
	return providers.find((row) => row.provide === token)?.useFactory as (...args: unknown[]) => unknown;
};

const redis = { host: '127.0.0.1', port: 6379, db: 0, password: undefined };

describe('persistence providers: the last factories', () => {
	it('builds the sale price book, the sale-aware variants, the bundle reader and the bundle stock', () => {
		const book = factoryFor(SALE_PRICE_BOOK)({}, {}, {});
		expect(book).toBeDefined();
		// In the API app it follows the change record every copy shares (N-11).
		const signals = { cache: vi.fn(() => ({ get: vi.fn(), invalidate: vi.fn() })), onChange: vi.fn() };
		factoryFor(SALE_PRICE_BOOK)({}, {}, {}, signals);
		expect(signals.cache).toHaveBeenCalledWith('sale-price-book', expect.any(Function), { maxAgeMs: 60_000 });
		expect(factoryFor(PRODUCT_VARIANT_REPOSITORY)(book)).toBeDefined();
		expect(factoryFor(BUNDLE_READER)({}, {}, {}, book)).toBeDefined();
	});

	it('gives search the languages the store holds now, every copy, and how far each copy is behind', async () => {
		const languages = { content: vi.fn(() => ['en', 'bn']) };
		const lag = { 'http://search-a.test': { waiting: 0, oldestWaitingAt: null } };
		const outbox = { copyLag: vi.fn(async () => lag) };
		const search = factoryFor(SEARCH_PORT)(
			{},
			{ search: { hosts: ['http://search-a.test', 'http://search-b.test'], apiKey: 'k', index: 'products' } },
			languages,
			{},
			outbox,
		) as {
			locales: () => readonly string[];
			copyNames: string[];
			lagOf: (copies: readonly string[]) => Promise<unknown>;
		};
		expect(search.locales()).toEqual(['en', 'bn']);
		expect(languages.content).toHaveBeenCalledOnce();
		expect(search.copyNames).toEqual(['http://search-a.test', 'http://search-b.test']);
		// Searches rank the copies by the search queue in MongoDB.
		await expect(search.lagOf(['http://search-a.test'])).resolves.toBe(lag);
		expect(outbox.copyLag).toHaveBeenCalledWith(['http://search-a.test']);
	});

	it('keeps the language list, every stock move’s location, and the two Redis queues', () => {
		expect(factoryFor(LanguageStore)({}, { locales: ['en', 'bn'] })).toBeInstanceOf(LanguageStore);
		// In the API app the list follows the change record every copy shares.
		const languageSignals = {
			cache: vi.fn(() => ({ get: vi.fn(), invalidate: vi.fn() })),
			onChange: vi.fn(() => () => undefined),
		};
		factoryFor(LanguageStore)({}, { locales: ['en', 'bn'] }, languageSignals);
		expect(languageSignals.cache).toHaveBeenCalledWith('languages', expect.any(Function), { maxAgeMs: 30_000 });
		// Every stock move asks for what follows it, records its location and whether it shows on the website, then may
		// start Back in stock (owner, 2026-12-05; brief "Locations, refunds and money from abroad" §2).
		const followed = factoryFor(STOCK_MOVEMENT)({ list: async () => [] }, {}, {}, {}, {});
		expect(followed).toBeInstanceOf(FollowedStockMovement);
		const moves = (followed as { inner: unknown }).inner;
		expect(moves).toBeInstanceOf(LocationStockMovement);
		// In the API app the default location follows the change record every copy shares (N-12).
		const signals = { cache: vi.fn(() => ({ get: vi.fn(), invalidate: vi.fn() })) };
		factoryFor(STOCK_MOVEMENT)({ list: async () => [] }, {}, {}, {}, {}, signals);
		expect(signals.cache).toHaveBeenCalledWith('default-stock-location', expect.any(Function), {
			maxAgeMs: 300_000,
		});
		expect((moves as { inner: unknown }).inner).toBeInstanceOf(BackInStockMovement);
		expect(factoryFor(DOCUMENT_RENDERER)({ redis, documents: { renderTimeoutMs: 30_000 } })).toBeDefined();
		expect(factoryFor(QUEUE_STATS)({ redis })).toBeDefined();
	});

	it('answers when an offer SMS may go from the stored zones and hours, and reads the zones from the tz data', async () => {
		const row = (country: string, zones: string[]) => ({
			country,
			zones,
			origin: 'tz',
			tzVersion: '2026a',
			source: 'tz data',
			refreshedAt: '2026-12-24T00:00:00.000Z',
			states: [],
		});
		const hours = {
			key: 'IN-2026-12-25',
			country: 'IN',
			from: '2026-12-25',
			to: null,
			windows: [{ days: [1, 2, 3, 4, 5, 6, 7], startMinute: 600, endMinute: 1260 }],
			noPublicHolidays: false,
			uncertain: false,
			note: '',
			source: 'test',
		};
		const smsWindow = factoryFor(SMS_SEND_WINDOW)(
			{ zonesOf: async () => [row('IN', ['Asia/Kolkata'])] },
			{ list: async () => [PromotionalSmsHoursRule.parse(hours)] },
			{ holidaysOf: async () => [] },
			{ findByPhone: async () => null },
		) as SmsSendWindow;
		// 09:59 and 10:00 in India.
		expect(await smsWindow.openFor('+919830012345', new Date('2026-12-28T04:29:00.000Z'))).toBe(false);
		expect(await smsWindow.openFor('+919830012345', new Date('2026-12-28T04:30:00.000Z'))).toBe(true);
		const data = factoryFor(TIME_ZONE_DATA_PORT)() as TimeZoneDataPort;
		// India has one zone, whichever of its two names the tz data of this Node prefers.
		expect(data.countryZones().countries.find((one) => one.country === 'IN')?.zones).toHaveLength(1);
	});

	it('builds the redirects, the places for the maps, and suppliers that refuse a half-filled one', () => {
		expect(factoryFor(SEO_REDIRECT_REPOSITORY)()).toBeDefined();
		expect(factoryFor(SEO_REDIRECT_REPOSITORY)({ bump: vi.fn() })).toBeDefined();
		expect(factoryFor(INSIGHTS_GLOBE_REPOSITORY)()).toBeDefined();
		expect(factoryFor(POSTAL_PLACE_REPOSITORY)()).toBeDefined();
		expect(factoryFor(SUPPLIER_REPOSITORY)()).toBeDefined();
	});
});

describe('stock moves by location: the last cases', () => {
	const inner = () => ({
		move: vi.fn(),
		consumeLayer: vi.fn(async () => undefined),
		locationStock: vi.fn(async () => [{ variantId: 'var_1', locationId: 'loc_1', onHand: 2 }]),
		placeUnlocatedStock: vi.fn(),
	});
	const warehouse = {
		list: async () => [
			{ id: 'loc_1', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-11-23T00:00:00.000Z' },
		],
	};

	it('tries placing unlocated stock again after a failed first try', async () => {
		const port = inner();
		port.placeUnlocatedStock.mockRejectedValueOnce(new Error('write conflict')).mockResolvedValueOnce({});
		const moves = new LocationStockMovement(port as never, warehouse as never);
		await expect(moves.defaultLocation()).rejects.toThrow('write conflict');
		await expect(moves.defaultLocation()).resolves.toBe('loc_1');
		expect(port.placeUnlocatedStock).toHaveBeenCalledTimes(2);
	});

	it('passes layers and placing straight through, and places stock before its split is read', async () => {
		const port = inner();
		port.placeUnlocatedStock.mockResolvedValue({});
		const moves = new LocationStockMovement(port as never, warehouse as never);
		// Audit V-11: the books' day of the draw passes through too.
		await moves.consumeLayer('lay_1', 2, { session: 's' } as never, '2026-03-31');
		expect(port.consumeLayer).toHaveBeenCalledWith('lay_1', 2, { session: 's' }, '2026-03-31');
		expect(await moves.locationStock(['var_1'])).toEqual([{ variantId: 'var_1', locationId: 'loc_1', onHand: 2 }]);
		expect(port.placeUnlocatedStock).toHaveBeenCalledWith('loc_1');
		await moves.placeUnlocatedStock('loc_2');
		expect(port.placeUnlocatedStock).toHaveBeenCalledWith('loc_2');
	});
});

describe('adapters bound when a service is not set up', () => {
	it('refuses every YouTube read with "unavailable"', async () => {
		const youtube = new UnavailableYouTubeAdapter();
		await expect(youtube.describeVideos()).rejects.toBeInstanceOf(ServiceUnavailableException);
		await expect(youtube.downloadThumbnail()).rejects.toBeInstanceOf(ServiceUnavailableException);
	});

	it('names no Gmail feature as missing when Gmail is not set up at all', () => {
		expect(new UnavailableMailboxAdapter().featuresMissing()).toEqual([]);
	});

	it('keeps the previous mailbox token key for reading tokens saved before a key change', () => {
		const key = Buffer.alloc(32, 1).toString('base64');
		const previous = Buffer.alloc(32, 2).toString('base64');
		const store = buildMailboxTokenStore({
			mail: { tokenKey: key, tokenKeyPrevious: previous },
		} as never) as unknown as {
			previousKey: Buffer | null;
		};
		expect(store.previousKey).toEqual(Buffer.alloc(32, 2));
	});
});
