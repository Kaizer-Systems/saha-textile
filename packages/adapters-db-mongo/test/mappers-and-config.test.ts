import { describe, expect, it, vi } from 'vitest';

import { buildMongoConfig } from '../src/config';
import { disconnectMongo } from '../src/connection';
import { asDuplicateIdentifier } from '../src/duplicate-key';
import {
	toAdminUser,
	toCart,
	toCategory,
	toCurrency,
	toCustomer,
	toOrder,
	toProduct,
	toPromotion,
} from '../src/mappers';
import { MongoTransactionManager, sessionFrom } from '../src/transaction-manager';

const at = new Date('2026-11-06T00:00:00.000Z');
const iso = at.toISOString();

describe('buildMongoConfig', () => {
	it('uses a full URI as it is', () => {
		expect(
			buildMongoConfig({ MONGODB_URI: 'mongodb://h/db?replicaSet=rs0', MONGODB_DB_NAME: 'saha_textile_x' }),
		).toEqual({ uri: 'mongodb://h/db?replicaSet=rs0', dbName: 'saha_textile_x' });
	});

	it('treats blank values as unset and applies the defaults', () => {
		const config = buildMongoConfig({
			MONGODB_URI: '',
			MONGODB_HOST: '',
			MONGODB_PORT: '',
			MONGODB_USERNAME: '',
			MONGODB_PASSWORD: '',
			MONGODB_REPLICA_SET: '',
			MONGODB_DB_NAME: '',
			MONGODB_APP_NAME: '',
		});
		expect(config.dbName).toBe('saha_textile_local');
		expect(config.uri).toContain('mongodb://127.0.0.1:27017/saha_textile_local?replicaSet=rs0');
		expect(config.uri).not.toContain('appName');
	});

	it('encodes credentials and adds the app name', () => {
		const config = buildMongoConfig({
			MONGODB_HOST: 'db',
			MONGODB_PORT: '27018',
			MONGODB_USERNAME: 'app@user',
			MONGODB_PASSWORD: 'test/value',
			MONGODB_APP_NAME: 'saha-textile-api',
		});
		expect(config.uri).toContain('mongodb://app%40user:test%2Fvalue@db:27018/');
		expect(config.uri).toContain('appName=saha-textile-api');
	});

	it('connects to one member directly, as today, with reads and writes that ride over an election', () => {
		const { uri } = buildMongoConfig({
			MONGODB_HOST: 'mongo',
			MONGODB_PORT: '27017',
			MONGODB_DB_NAME: 'saha_textile_x',
		});
		expect(uri).toBe(
			'mongodb://mongo:27017/saha_textile_x?replicaSet=rs0&directConnection=true&retryWrites=true&retryReads=true&w=majority&serverSelectionTimeoutMS=30000',
		);
		// A seed list of one member is the same one-member set.
		expect(buildMongoConfig({ MONGODB_HOSTS: ' mongo:27017 ', MONGODB_DB_NAME: 'saha_textile_x' }).uri).toBe(uri);
	});

	it('names every member of a larger set as a seed, without a direct connection (S-02, R3-C a)', () => {
		const { uri } = buildMongoConfig({
			MONGODB_HOST: 'ignored',
			MONGODB_HOSTS: 'a.mongo.production.internal:27017,b.mongo.production.internal:27017,[fd00::3]:27018',
			MONGODB_USERNAME: 'app',
			MONGODB_PASSWORD: 'p@ss',
			MONGODB_DB_NAME: 'saha_textile_production',
		});
		expect(uri).toBe(
			'mongodb://app:p%40ss@a.mongo.production.internal:27017,b.mongo.production.internal:27017,[fd00::3]:27018/saha_textile_production?replicaSet=rs0&retryWrites=true&retryReads=true&w=majority&serverSelectionTimeoutMS=30000',
		);
		expect(uri).not.toContain('directConnection');
		expect(uri).not.toContain('ignored');
	});

	it('refuses a member it cannot read, and a port out of range', () => {
		const refusal = (hosts: string) => {
			try {
				buildMongoConfig({ MONGODB_HOSTS: hosts });
				return 'accepted';
			} catch (error) {
				return (JSON.parse((error as Error).message) as { message: string }[])[0]?.message;
			}
		};
		expect(refusal('a:27017,b')).toBe('"b" is not a MongoDB member address (host:port).');
		expect(refusal('a:99999')).toBe('"a:99999" is not a MongoDB member address (host:port).');
		expect(() => buildMongoConfig({ MONGODB_PORT: '70000' })).toThrow();
		expect(buildMongoConfig({ MONGODB_HOSTS: ' , ' }).uri).toContain('127.0.0.1:27017/');
	});

	it('refuses half a credential', () => {
		expect(() => buildMongoConfig({ MONGODB_USERNAME: 'app' })).toThrow('set both');
		expect(() => buildMongoConfig({ MONGODB_PASSWORD: 'test-value' })).toThrow('set both');
	});

	it('takes the database a URI names when MONGODB_DB_NAME is not set, never the working default', () => {
		expect(buildMongoConfig({ MONGODB_URI: 'mongodb://h:1/saha_textile_it?replicaSet=rs0' }).dbName).toBe(
			'saha_textile_it',
		);
		expect(buildMongoConfig({ MONGODB_URI: 'mongodb://h:1/saha_textile%5Fe2e' }).dbName).toBe('saha_textile_e2e');
		expect(buildMongoConfig({ MONGODB_URI: 'mongodb://h:1/?replicaSet=rs0' }).dbName).toBe('saha_textile_local');
		expect(buildMongoConfig({ MONGODB_URI: 'mongodb://h:1' }).dbName).toBe('saha_textile_local');
	});

	it('holds the test login to test databases, whichever way the login is given', () => {
		const testUri = (db: string) => `mongodb://saha_textile_tests:p%40ss@h:1/${db}?replicaSet=rs0&authSource=admin`;
		for (const db of [
			'saha_textile_it',
			'saha_textile_e2e',
			'saha_textile_test',
			'saha_textile_it_purchasing_flow',
			'saha_textile_permissions_rename_it',
		]) {
			expect(buildMongoConfig({ MONGODB_URI: testUri(db) }).dbName).toBe(db);
		}
		expect(() => buildMongoConfig({ MONGODB_URI: testUri('saha_textile_local') })).toThrow(
			'the test login may only open a test database (a name ending in _it, _e2e or _test), not saha_textile_local',
		);
		expect(() =>
			buildMongoConfig({ MONGODB_URI: testUri('saha_textile_it'), MONGODB_DB_NAME: 'saha_textile_local' }),
		).toThrow('not saha_textile_local');
		expect(() => buildMongoConfig({ MONGODB_URI: 'mongodb://saha_textile_tests@h:1/' })).toThrow(
			'not saha_textile_local',
		);
		expect(() =>
			buildMongoConfig({
				MONGODB_USERNAME: 'saha_textile_tests',
				MONGODB_PASSWORD: 'p',
				MONGODB_DB_NAME: 'shop',
			}),
		).toThrow('not shop');
		// Any other login is the deployment's business, as before.
		expect(buildMongoConfig({ MONGODB_URI: 'mongodb://saha_textile_app:p@h:1/saha_textile_local' }).dbName).toBe(
			'saha_textile_local',
		);
	});
});

describe('disconnectMongo', () => {
	it('does nothing when no connection was opened', async () => {
		await expect(disconnectMongo()).resolves.toBeUndefined();
	});
});

describe('asDuplicateIdentifier', () => {
	it('translates email and phone collisions', () => {
		expect(asDuplicateIdentifier({ code: 11000, keyPattern: { email: 1 } })?.field).toBe('email');
		expect(asDuplicateIdentifier({ code: 11000, keyPattern: { phone: 1 } })?.field).toBe('phone');
	});

	it('leaves everything else alone', () => {
		expect(asDuplicateIdentifier({ code: 11000, keyPattern: { provider: 1 } })).toBeNull();
		expect(asDuplicateIdentifier({ code: 11000 })).toBeNull();
		expect(asDuplicateIdentifier({ code: 121 })).toBeNull();
		expect(asDuplicateIdentifier(null)).toBeNull();
	});
});

describe('sessionFrom', () => {
	it('prefers the session on the context and is empty outside a transaction', () => {
		const session = { id: 's1' };
		expect(sessionFrom({ session } as never)).toBe(session);
		expect(sessionFrom()).toBeUndefined();
	});
});

describe('MongoTransactionManager', () => {
	it('refuses a driver that never ran the work, and still ends the session', async () => {
		const mongoose = (await import('mongoose')).default;
		const endSession = vi.fn(async () => {});
		const spy = vi.spyOn(mongoose, 'startSession').mockResolvedValue({
			withTransaction: async () => {},
			endSession,
		} as never);
		await expect(new MongoTransactionManager().withTransaction(async () => 1)).rejects.toThrow(
			'transaction callback did not run',
		);
		expect(endSession).toHaveBeenCalledTimes(1);
		spy.mockRestore();
	});
});

describe('mappers fill the gaps in an old row', () => {
	it('category', () => {
		expect(toCategory({ _id: 'c1', name: { en: 'Silk' }, slug: 'silk' } as never)).toMatchObject({
			parentId: null,
			path: [],
			ancestors: [],
			depth: 0,
			isBannerCollection: false,
			displayOrder: 0,
		});
	});

	it('product', () => {
		const product = toProduct({ _id: 'p1', type: 'simple', sku: 's', title: {}, slug: 's' } as never);
		expect(product).toMatchObject({
			categoryIds: [],
			tags: [],
			media: { gallery: [] },
			attributes: [],
			optionGroups: [],
			variations: [],
			addons: [],
			relatedProductIds: [],
			crossSellIds: [],
			upsellIds: [],
			ratingsSummary: { avg: 0, count: 0 },
			madeToOrder: false,
			estimatedDeliveryText: null,
			lowStockThreshold: null,
			lifetimeUnitsReceived: 0,
			featured: false,
			insightBadges: [],
			pinnedBadges: [],
			hiddenBadges: [],
			backInStockAt: null,
			replacementTarget: null,
			addonTemplateCode: null,
			addonPriceINR: null,
			onSale: false,
			hsnCode: null,
			createdAt: undefined,
			lifecycle: { liveAt: null, statusReason: null },
		});
	});

	it('currency, promotion, cart, order', () => {
		expect(toCurrency({ _id: 'USD', symbol: '$', enabled: true, rateFromINR: 0.01 } as never)).toMatchObject({
			paypalActive: false,
			paypalPct: 0,
			paypalFixed: 0,
		});
		expect(toPromotion({ _id: 'x', name: 'n', type: 'fixed', value: 1 } as never)).toMatchObject({
			targetIds: [],
			couponCode: null,
			stackable: false,
			priority: 0,
			conditions: { minCartINR: 0, firstOrderOnly: false },
		});
		expect(toCart({ _id: 'cart' } as never)).toMatchObject({
			userId: null,
			guestToken: null,
			currency: 'INR',
			lines: [],
		});
		expect(toOrder({ _id: 'o', orderNumber: 'n' } as never)).toMatchObject({
			userId: null,
			lines: [],
			promotionsApplied: [],
			statusTimeline: [],
		});
		// Order to Invoice brief: money left and the shared parcel read back; an older order has neither.
		const plain = toOrder({ _id: 'o', orderNumber: 'n' } as never);
		expect(['moneyLeft' in plain, 'sameParcelAs' in plain]).toEqual([false, false]);
		// Date rules: the day of an order keyed later; every other order has none.
		expect(['orderedOn' in plain, 'shipOnOrAfter' in plain]).toEqual([false, false]);
		expect(toOrder({ _id: 'o', orderNumber: 'n', shipOnOrAfter: '2027-02-12' } as never).shipOnOrAfter).toBe(
			'2027-02-12',
		);
		expect(toOrder({ _id: 'o', orderNumber: 'n', orderedOn: '2027-01-30' } as never).orderedOn).toBe('2027-01-30');
		const left = { amountINR: 2_100, since: '2026-12-22T00:44:00.000Z', choice: 'hold', settledAt: null };
		const parcel = { orderId: 'ord_a', orderNumber: 'ST-2612-257560' };
		expect(toOrder({ _id: 'o', orderNumber: 'n', moneyLeft: left, sameParcelAs: parcel } as never)).toMatchObject({
			moneyLeft: left,
			sameParcelAs: parcel,
		});
		// B10-PROMO: promotional gift card money taken off at checkout, and what went back, read back; none on older orders.
		expect(['giftCardDiscounts' in plain, 'promoBacks' in plain]).toEqual([false, false]);
		const draws = [{ lotId: 'gcl_1', cardId: 'gc_1', last4: 'PHMQ', lotKind: 'promotional', amountINR: 1000 }];
		const backs = [{ drawLotId: 'gcl_1', cardId: 'gc_1', last4: 'PHMQ', amountINR: 1000, until: '2027-03-31' }];
		expect(
			toOrder({ _id: 'o', orderNumber: 'n', giftCardDiscounts: draws, promoBacks: backs } as never),
		).toMatchObject({ giftCardDiscounts: draws, promoBacks: backs });
	});

	it('reads the phone a till saved as text as a number, and one that can’t be read as it was typed', () => {
		const buyerOf = (buyer: unknown) => toOrder({ _id: 'o', orderNumber: 'n', buyer } as never).buyer;
		const mobile = { countryCallingCode: '91', number: '9831122334' };
		expect(buyerOf({ name: 'A', mobile: '98311 22334' })).toEqual({ name: 'A', mobile });
		expect(buyerOf({ name: 'A', mobile: '98311 2233' })).toEqual({
			name: 'A',
			mobile: null,
			mobileAsTyped: '98311 2233',
		});
		for (const buyer of [{ name: 'A', mobile }, { name: 'A', mobile: null }, undefined])
			expect(buyerOf(buyer)).toBe(buyer);
	});

	it('customer and admin user', () => {
		expect(toCustomer({ _id: 'u', displayName: 'A' } as never)).toMatchObject({
			email: null,
			emailVerified: false,
			phone: null,
			phoneVerified: false,
			status: 'active',
			identities: [],
			addresses: [],
			contacts: [],
			savedSizes: [],
			measurementProfiles: [],
			guestCartId: null,
		});
		expect(toAdminUser({ _id: 'a', displayName: 'A', role: 'staff' } as never)).toMatchObject({
			email: null,
			emailVerified: false,
			username: null,
			phone: null,
			status: 'active',
			pinConfigured: false,
			preferredLoginMethod: 'password',
			lastLoginAt: null,
		});
	});
});

describe('mappers keep a complete row', () => {
	it('category', () => {
		expect(
			toCategory({
				_id: 'c1',
				name: {},
				slug: 's',
				parentId: 'c0',
				path: ['c0'],
				ancestors: ['c0'],
				depth: 1,
				isBannerCollection: true,
				displayOrder: 3,
			} as never),
		).toMatchObject({
			parentId: 'c0',
			path: ['c0'],
			ancestors: ['c0'],
			depth: 1,
			isBannerCollection: true,
			displayOrder: 3,
		});
	});

	it('product', () => {
		const doc = {
			_id: 'p1',
			type: 'simple',
			sku: 's',
			title: {},
			slug: 's',
			categoryIds: ['c'],
			tags: ['t'],
			media: { gallery: ['m'] },
			attributes: ['a'],
			optionGroups: ['g'],
			variations: ['v'],
			addons: ['x'],
			relatedProductIds: ['r'],
			crossSellIds: ['c'],
			upsellIds: ['u'],
			ratingsSummary: { avg: 4, count: 2 },
			lifecycle: { liveAt: at, disabledAt: at, discontinuedAt: at, richDataPurgedAt: at, statusReason: 'why' },
			madeToOrder: true,
			estimatedDeliveryText: { en: 'soon' },
			lowStockThreshold: 2,
			lifetimeUnitsReceived: 9,
			featured: true,
			insightBadges: ['trending'],
			pinnedBadges: ['sale'],
			hiddenBadges: ['new'],
			backInStockAt: at,
			replacementTarget: { kind: 'product' },
			addonTemplateCode: 'fall',
			addonPriceINR: 100,
			onSale: true,
			shippingDefaults: { weightGrams: 1, lengthCm: 2, widthCm: 3, heightCm: 4 },
			hsnCode: '5007',
			createdAt: at,
			updatedAt: at,
		};
		expect(toProduct(doc as never)).toMatchObject({
			categoryIds: ['c'],
			lifecycle: { liveAt: iso, statusReason: 'why' },
			backInStockAt: iso,
			addonPriceINR: 100,
			shippingDefaults: { weightGrams: 1 },
			createdAt: iso,
		});
	});

	it('currency, promotion, cart, order', () => {
		expect(
			toCurrency({ _id: 'USD', paypalActive: true, paypalPct: 3, paypalFixed: 1, updatedAt: at } as never),
		).toMatchObject({ paypalActive: true, paypalPct: 3, paypalFixed: 1, updatedAt: iso });
		expect(
			toPromotion({
				_id: 'x',
				targetIds: ['t'],
				couponCode: 'C',
				stackable: true,
				priority: 2,
				startsAt: at,
				endsAt: at,
				conditions: { minCartINR: 5, firstOrderOnly: true },
			} as never),
		).toMatchObject({ couponCode: 'C', priority: 2, startsAt: iso, conditions: { minCartINR: 5 } });
		expect(
			toCart({ _id: 'c', userId: 'u', guestToken: 'g', currency: 'USD', lines: ['l'], updatedAt: at } as never),
		).toMatchObject({ userId: 'u', guestToken: 'g', currency: 'USD', lines: ['l'] });
		expect(
			toOrder({
				_id: 'o',
				userId: 'u',
				lines: ['l'],
				promotionsApplied: ['p'],
				statusTimeline: ['t'],
				createdAt: at,
			} as never),
		).toMatchObject({ userId: 'u', lines: ['l'], promotionsApplied: ['p'], statusTimeline: ['t'], createdAt: iso });
		// The shop hold, a payment under review, how the admin placed it and its on-account due day survive a read.
		const review = { attemptId: 'pa_1', reason: 'amount_mismatch', at: iso };
		expect(
			toOrder({
				_id: 'o',
				orderNumber: 'n',
				holdUntil: iso,
				paymentReview: review,
				placedWith: 'onAccount',
				onAccountDueOn: '2026-12-20',
			} as never),
		).toMatchObject({
			holdUntil: iso,
			paymentReview: review,
			placedWith: 'onAccount',
			onAccountDueOn: '2026-12-20',
		});
		expect(toOrder({ _id: 'o', orderNumber: 'n' } as never)).toMatchObject({
			holdUntil: null,
			paymentReview: null,
			placedWith: null,
			onAccountDueOn: null,
		});
	});

	it('customer and admin user', () => {
		expect(
			toCustomer(
				{
					_id: 'u',
					email: 'a@example.test',
					emailVerified: true,
					phone: '+91',
					phoneVerified: true,
					status: 'suspended',
					addresses: ['a'],
					contacts: ['c'],
					savedSizes: ['s'],
					measurementProfiles: ['m'],
					guestCartId: 'g',
				} as never,
				['i'] as never,
			),
		).toMatchObject({ email: 'a@example.test', status: 'suspended', identities: ['i'], guestCartId: 'g' });
		expect(
			toAdminUser(
				{
					_id: 'a',
					email: 'a@example.test',
					emailVerified: true,
					username: 'a',
					phone: '+91',
					status: 'suspended',
					preferredLoginMethod: 'pin',
					lastLoginAt: at,
				} as never,
				true,
			),
		).toMatchObject({ username: 'a', pinConfigured: true, preferredLoginMethod: 'pin', lastLoginAt: iso });
	});

	it('reads an unset preference as the password', () => {
		expect(toAdminUser({ _id: 'a' } as never, true).preferredLoginMethod).toBe('password');
	});

	it('never reports a PIN preference for an operator with no PIN', () => {
		expect(toAdminUser({ _id: 'a', preferredLoginMethod: 'pin' } as never, false)).toMatchObject({
			pinConfigured: false,
			preferredLoginMethod: 'password',
		});
	});
});
