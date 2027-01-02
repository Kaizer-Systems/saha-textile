import { expect, type APIRequestContext } from '@playwright/test';

import { addMonths, todayInIndia } from '../packages/core-domain/src/days/days';

import { withDatabase } from './database';
import { formKey } from './form-key';
import { API_URL } from './support';

/**
 * Setup shared by the specs that need Saha Textile's own selling rules in the throwaway database:
 * the pound beside the seeded ₹ and US$, and the two shipping rule sets with "export off, invoice to
 * an Indian address". Each call checks first, so whichever spec runs first sets them up and the
 * others find them in place, in any order and on any worker.
 */

export type Json = Record<string, unknown> & { id?: string };

/** The admin API with the signed-in test administrator's session and CSRF token. */
export class AdminApi {
	private token = '';
	constructor(private readonly request: APIRequestContext) {}

	private async csrf(): Promise<string> {
		if (!this.token) {
			const response = await this.request.get(`${API_URL}/auth/admin/csrf`);
			this.token = ((await response.json()) as { csrfToken: string }).csrfToken;
		}
		return this.token;
	}

	/** A call that must succeed; its body. */
	async ok<T = Json>(method: 'GET' | 'POST' | 'PUT', path: string, data?: unknown): Promise<T> {
		const answer = await this.try(method, path, data);
		expect(answer.status, `${method} ${path}: ${JSON.stringify(answer.body).slice(0, 600)}`).toBeLessThan(300);
		return answer.body as T;
	}

	/** A call that may be refused; its status and body. */
	async try(
		method: 'GET' | 'POST' | 'PUT',
		path: string,
		data?: unknown,
	): Promise<{ status: number; body: unknown }> {
		const headers: Record<string, string> =
			method === 'GET' ? {} : { 'x-csrf-token': await this.csrf(), ...formKey() };
		const response = await this.request.fetch(`${API_URL}${path}`, { method, headers, data });
		const text = await response.text();
		let body: unknown = text;
		try {
			body = text ? JSON.parse(text) : null;
		} catch {
			// not JSON
		}
		return { status: response.status(), body };
	}
}

/** Today in India, as the API dates a payment and the bank a method pays into. */
export const indianToday = () => todayInIndia();

/** A valid GSTIN for this run (state, PAN with this run's digits, entity, Z, then the check character). */
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function gstinFor(state: string, letters: string): string {
	const digits = String(Date.now() + letters.length).slice(-4);
	const body = `${state}${letters}${digits}C1Z`;
	let total = 0;
	for (const [index, char] of [...body].entries()) {
		const value = ALPHABET.indexOf(char) * ((index % 2) + 1);
		total += Math.floor(value / 36) + (value % 36);
	}
	return body + ALPHABET[(36 - (total % 36)) % 36];
}

const listOf = (rows: Json[] | { items: Json[] }): Json[] => (Array.isArray(rows) ? rows : rows.items);

/** The owner's shop sells in eight currencies; the seeded test database has ₹ and US$ only. */
export async function ensurePounds(): Promise<void> {
	await withDatabase(async (db) => {
		const currencies = db.collection('currencies');
		const usd = await currencies.findOne({ _id: 'USD' as never });
		if (!usd) return;
		// One atomic "add it if it is missing": business-flows and checkout-rules call this at the same
		// time on parallel workers, and a look-then-insert let both insert (E11000 on GBP).
		const { _id: _usd, ...fields } = usd;
		await currencies.updateOne(
			{ _id: 'GBP' as never },
			{ $setOnInsert: { ...fields, symbol: '£', paypalFixed: 0.2, rateFromINR: 1 / 107.5 } },
			{ upsert: true },
		);
	});
}

/**
 * The warehouse online orders ship from, whose stock the website sells: the one that stands there, or the specs' own,
 * made in this State when a fresh database has none. Its id.
 */
export async function ensureWarehouse(api: AdminApi, stateCode: string): Promise<string> {
	const shipping = async () =>
		listOf(await api.ok<Json[] | { items: Json[] }>('GET', '/admin/locations')).find(
			(row) => row['warehouse'] && row['shipsOnline'],
		);
	const before = await shipping();
	if (before) return String(before.id);
	// The gift card spec makes the same warehouse on another worker: whichever saves first, one is there after.
	await api.try('POST', '/admin/locations', {
		name: 'Warehouse e2e',
		shortCode: 'WHE2E',
		warehouse: true,
		shipsOnline: true,
		address: '29 KB Basu Road, Barasat',
		city: 'Kolkata',
		pin: '700124',
		stateCode,
	});
	const made = await shipping();
	expect(made, 'a warehouse online orders ship from').toBeTruthy();
	return String(made?.id);
}

/**
 * Purchases wait for the shop's GSTIN (audit MC-05: no home State is assumed), and a fresh database has none. In this
 * order, so the place Shop details would make on its own never becomes the default stock location: a warehouse that
 * ships online first (when there is none), then Shop details with a West Bengal test GSTIN (when none is saved).
 * `shop-details.admin.spec.ts` empties that record, so it runs in its own project after the admin specs.
 */
export async function ensureShopDetails(api: AdminApi, gstin: string): Promise<void> {
	await ensureWarehouse(api, gstin.slice(0, 2));
	const shop = await api.ok<{ homeStateCode: string | null; updatedAt: string | null }>(
		'GET',
		'/admin/settings/shop-details',
	);
	if (shop.homeStateCode) return;
	await api.ok('PUT', '/admin/settings/shop-details', {
		legalName: 'Saha Textile',
		tradeName: '',
		gstin,
		address: '14 Hazra Road, Kalighat',
		city: 'Kolkata',
		pin: '700026',
		phone: '',
		email: '',
		expectedUpdatedAt: shop.updatedAt,
	});
}

/**
 * A location of a spec's own, by its short code. Made the first time only: with `fullyParallel` a file's `beforeAll` runs
 * again for each part of its tests, and the short code is then the location's that stands there already.
 */
export async function ensureLocation(api: AdminApi, location: Json & { shortCode: string }): Promise<string> {
	const there = async () =>
		listOf(await api.ok<Json[] | { items: Json[] }>('GET', '/admin/locations')).find(
			(row) => row['shortCode'] === location.shortCode,
		);
	const before = await there();
	if (before) return String(before.id);
	return String((await api.ok('POST', '/admin/locations', location)).id);
}

/** The seeded UPI method of Settings › Payment methods (apps/api/src/payment-methods: SEEDS). */
export const UPI_METHOD = 'pm_upi';

/**
 * A shop where staff can take UPI on Create order's checkout and on Record payment. Those screens list the methods of
 * Settings › Payment methods for the place the payment is taken at, and someone with a single location is simply at
 * it (the header pill, 23 Dec 2026), so the cards are the shop's own methods and UPI is greyed, "Needs a bank in
 * Settings › Payment methods", until it pays into one. So, each step checked first and safe on two workers at once:
 * the warehouse and Shop details (`ensureShopDetails`), the books, a bank account, and UPI paying into it from today.
 */
export async function ensureShopTakesUpi(api: AdminApi): Promise<void> {
	await ensureShopDetails(api, gstinFor('19', 'AAPFS'));
	const chart = await api.ok<{ groups: unknown[] }>('GET', '/admin/accounts/chart');
	if (!chart.groups.length) {
		const books = await api.try('POST', '/admin/accounts/templates/set-up-books');
		expect([200, 409], JSON.stringify(books.body)).toContain(books.status);
	}
	const bankNamed = async () =>
		listOf(await api.ok<Json[] | { items: Json[] }>('GET', '/admin/accounts/banks')).find(
			(row) => row['shortName'] === 'Gateway bank e2e',
		);
	let bank = await bankNamed();
	if (!bank) {
		// Another worker may be adding the same account: whichever saves first, one is there after.
		await api.try('POST', '/admin/accounts/banks', {
			kind: 'current',
			ifsc: 'HDFC0001234',
			bankName: 'HDFC Bank',
			holder: 'K.R. Marketing',
			number: '50200012345678',
			shortName: 'Gateway bank e2e',
		});
		bank = await bankNamed();
	}
	expect(bank?.id, 'the bank UPI pays into').toBeTruthy();
	type Methods = { rows: Array<{ id: string; version: number; paysInto: unknown[] }> };
	const upi = async () => {
		const row = (await api.ok<Methods>('GET', '/admin/payment-methods')).rows.find((r) => r.id === UPI_METHOD);
		if (!row) throw new Error('Settings › Payment methods has no UPI row');
		return row;
	};
	const row = await upi();
	if (row.paysInto.length) return;
	// A second worker's save over the same version is refused; the bank is there either way.
	await api.try('POST', `/admin/payment-methods/${UPI_METHOD}/bank`, {
		bankAccountId: bank?.id,
		from: indianToday(),
		version: row.version,
	});
	expect((await upi()).paysInto.length, 'UPI pays into a bank').toBeGreaterThan(0);
}

/**
 * A shop that moves an order along as the Order to Invoice flow does: each piece is checked on its stock-out note, the
 * note's tax invoice makes the order Packed, and the parcel leaves after. For that the shop has what `ensureShopTakesUpi`
 * gives, a GST registration (the shop's own GSTIN) that the warehouse online orders go from is linked to, and Tax
 * invoices on in Settings › Features. Packed comes only from a note's tax invoice: with that switch off an order
 * cannot be invoiced or packed at all.
 */
export async function ensureShopMakesTaxInvoices(api: AdminApi): Promise<void> {
	await ensureShopTakesUpi(api);
	const shop = await api.ok<{ gstin: string | null }>('GET', '/admin/settings/shop-details');
	const registrations = async () =>
		listOf(await api.ok<Json[] | { items: Json[] }>('GET', '/admin/company/registrations'));
	let registration = (await registrations())[0];
	if (!registration) {
		await api.ok('POST', '/admin/company/registrations', {
			gstin: shop.gstin,
			legalName: 'Saha Textile',
			tradeName: 'Saha Textile',
			terms: { from: '2025-04-01', kind: 'regular', scheme: 'monthly' },
		});
		registration = (await registrations())[0];
	}
	expect(registration?.id, 'the shop’s GST registration').toBeTruthy();
	const warehouse = listOf(await api.ok<Json[] | { items: Json[] }>('GET', '/admin/locations')).find(
		(row) => row['warehouse'] && row['shipsOnline'],
	);
	if (!warehouse) throw new Error('No warehouse that ships online orders');
	if (!warehouse['gstRegistrationId']) {
		// The list's row carries figures of its own beside the location's fields; the save takes the fields.
		const {
			id,
			createdAt: _made,
			updatedAt,
			updatedBy: _by,
			people: _people,
			needsBank: _bank,
			stockValuePaise: _value,
			isDefault: _default,
			lookOnly: _look,
			...fields
		} = warehouse;
		await api.ok('PUT', `/admin/locations/${id}`, {
			...fields,
			gstRegistrationId: registration?.id,
			expectedUpdatedAt: updatedAt,
		});
	}
	type Features = { rows: Array<{ key: string; on: boolean }>; updatedAt: string | null };
	const features = await api.ok<Features>('GET', '/admin/company/features');
	if (features.rows.find((row) => row.key === 'tax_invoices')?.on) return;
	const on = Object.fromEntries(features.rows.map((row) => [row.key, row.on || row.key === 'tax_invoices']));
	await api.ok('PUT', '/admin/company/features', { on, expectedUpdatedAt: features.updatedAt });
}

/**
 * The place a supplier's bill is entered for: the first of the form's list that bills under a GSTIN. The list goes by
 * name, and another spec's place with no registration may stand first in it; the credit of a bill is claimed under a GSTIN.
 */
export function billedAt(form: { locations: { id: string; gstin: string | null }[] }): string {
	const place = form.locations.find((location) => location.gstin);
	if (!place) throw new Error('No place of the bill form has a GSTIN');
	return place.id;
}

/**
 * Books that are set up and start on the day given, unless they start earlier already. Nothing posts before they are set
 * up, and with no day set they start in their first entry's month. A chart that is only read is no set-up yet.
 */
export async function ensureBooksFrom(api: AdminApi, from: string): Promise<void> {
	// Another spec may date them at this very moment: a save over its own is refused, and the day it set is read again.
	await expect(async () => {
		const company = await api.ok<Json & { pan: string; booksStartOn: string | null; updatedAt: string | null }>(
			'GET',
			'/admin/company',
		);
		if (company.booksStartOn && company.booksStartOn <= from) return;
		await api.ok('PUT', '/admin/company', {
			profile: {
				...company,
				kind: 'proprietorship',
				proprietor: { name: 'Dilip Sarkar', pan: company.pan },
				booksStartOn: from,
			},
			expectedUpdatedAt: company.updatedAt,
		});
	}).toPass({ timeout: 10_000 });
	// Refused when they are set up already, which is as good.
	expect([200, 409]).toContain((await api.try('POST', '/admin/accounts/templates/set-up-books')).status);
}

/**
 * Books that take the days just gone by, whatever today is: they start on the first of last month, unless earlier. Books
 * nobody gave a first day start in the month of their first entry, so on the first of a month yesterday was before them.
 */
export const ensureBooksTakeLastMonth = (api: AdminApi): Promise<void> =>
	ensureBooksFrom(api, addMonths(`${indianToday().slice(0, 7)}-01`, -1));

/** The bank account the shop's money comes to and is paid from, where nobody has set one: the first of its accounts. */
export async function ensureMoneyLands(api: AdminApi): Promise<void> {
	// Another worker may set them at this very moment: a save over its own is refused, and what it set is read again.
	await expect(async () => {
		const {
			updatedAt: expectedUpdatedAt,
			updatedBy: _by,
			...landing
		} = await api.ok<Json>('GET', '/admin/accounts/money-landing');
		if (landing['receivedByBank'] && landing['paidByBank']) return;
		const { items } = await api.ok<{ items: Json[] }>('GET', '/admin/accounts/banks');
		const bank = items[0]?.['ledgerId'] ?? items[0]?.id;
		expect(bank, 'a bank account of the shop').toBeTruthy();
		await api.ok('PUT', '/admin/accounts/money-landing', {
			...landing,
			receivedByBank: landing['receivedByBank'] ?? bank,
			paidByBank: landing['paidByBank'] ?? bank,
			expectedUpdatedAt,
		});
	}).toPass({ timeout: 10_000 });
}

/**
 * Test data in this database only: an HSN code where a product has none (the demo catalogue is seeded without; a tax
 * invoice is refused for a piece with no HSN code).
 */
export async function giveHsn(productIds: readonly string[]): Promise<void> {
	await withDatabase((db) =>
		db
			.collection('products')
			.updateMany({ _id: { $in: productIds as never[] }, hsnCode: null }, { $set: { hsnCode: '5007' } }),
	);
}

/**
 * Test data in this database only, for the products of one order: an HSN code (`giveHsn`), and for each variant a
 * cost as if bought, since demo stock is seeded with no cost and a piece with no recorded cost is never sold at ₹0.
 */
export async function giveHsnAndCost(productIds: readonly string[], tag: string): Promise<void> {
	await giveHsn(productIds);
	await withDatabase(async (db) => {
		const variants = await db
			.collection('productVariants')
			.find({ productId: { $in: productIds } })
			.toArray();
		expect(variants.length).toBeGreaterThan(0);
		await db.collection('inventoryCostLayers').insertMany(
			variants.map((variant) => ({
				_id: `layer_${tag}_${String(variant['_id'])}`,
				variantId: String(variant['_id']),
				sourceType: 'purchase_invoice',
				sourceNumber: `${tag}`.toUpperCase(),
				unitCostINR: 4_200,
				quantityReceived: 20,
				quantityRemaining: 20,
				receivedAt: new Date('2026-11-01T00:00:00.000Z'),
			})) as never[],
		);
	});
}

interface ShippingOverview {
	settings: {
		revision: number;
		abroadPolicy?: string;
		domestic?: { kind: string };
		international?: { kind: string };
	} | null;
}

const sahaTextileShippingSet = (overview: ShippingOverview): boolean =>
	overview.settings?.abroadPolicy === 'exportOffIndianInvoice' &&
	overview.settings.domestic?.kind === 'ruleSet' &&
	overview.settings.international?.kind === 'ruleSet';

/**
 * Saha Textile's two shipping rule sets, site-wide: ₹100 per discounted piece in India (full-price
 * pieces free), and abroad the first piece's charge once then each further piece's, with export off
 * and an Indian invoice address. Already in place → nothing is done.
 */
export async function ensureSahaTextileShipping(api: AdminApi, run: string): Promise<void> {
	if (sahaTextileShippingSet(await api.ok<ShippingOverview>('GET', '/admin/shipping/overview'))) return;
	const domestic = await api.ok<{ ruleSet: { id: string } }>('POST', '/admin/shipping/rule-sets', {
		name: `Saha Textile — Domestic ${run}`,
		description: '',
		use: 'domestic',
		copyFromId: null,
	});
	const international = await api.ok<{ ruleSet: { id: string } }>('POST', '/admin/shipping/rule-sets', {
		name: `Saha Textile — International ${run}`,
		description: '',
		use: 'international',
		copyFromId: null,
	});
	const bodies = {
		[domestic.ruleSet.id]: {
			steps: [
				{
					id: 'step-1',
					scope: 'eachLine',
					combine: 'sum',
					node: {
						kind: 'if',
						id: 'if-1',
						when: {
							kind: 'group',
							id: 'when-1',
							join: 'all',
							items: [{ kind: 'condition', id: 'c-1', field: 'line.discounted', op: 'is', value: true }],
						},
						then: {
							kind: 'result',
							id: 'r-1',
							result: { kind: 'productCharge', charge: 'domestic', per: 'unit' },
						},
						otherwise: { kind: 'result', id: 'r-2', result: { kind: 'free' } },
					},
				},
			],
			adjust: [],
		},
		[international.ruleSet.id]: {
			steps: [
				{
					id: 'step-1',
					scope: 'wholeCart',
					combine: 'sum',
					node: {
						kind: 'result',
						id: 'r-1',
						result: {
							kind: 'firstAndFurther',
							first: { from: 'product', charge: 'internationalFirst' },
							further: { from: 'product', charge: 'internationalFurther' },
							count: 'acrossCart',
						},
					},
				},
			],
			adjust: [],
		},
	};
	for (const [id, draft] of Object.entries(bodies)) {
		const opened = await api.ok<{ ruleSet: { name: string; use: string; revision: number } }>(
			'GET',
			`/admin/shipping/rule-sets/${id}`,
		);
		const saved = await api.ok<{ ruleSet: { revision: number } }>('POST', `/admin/shipping/rule-sets/${id}`, {
			name: opened.ruleSet.name,
			description: '',
			use: opened.ruleSet.use,
			draft,
			testCarts: [],
			revision: opened.ruleSet.revision,
		});
		const activated = await api.ok<{ outcome: string }>('POST', `/admin/shipping/rule-sets/${id}/activate`, {
			revision: saved.ruleSet.revision,
			acceptChanges: [],
		});
		expect(activated.outcome).toBe('activated');
	}
	const overview = await api.ok<ShippingOverview>('GET', '/admin/shipping/overview');
	if (sahaTextileShippingSet(overview)) return;
	const answer = await api.try('POST', '/admin/shipping/settings', {
		homeCountry: 'IN',
		domestic: { kind: 'ruleSet', ruleSetId: domestic.ruleSet.id },
		international: { kind: 'ruleSet', ruleSetId: international.ruleSet.id },
		mixedRuleSets: 'sum',
		defaultCharges: { domestic: 100, internationalFirst: 2000, internationalFurther: 900 },
		abroadPolicy: 'exportOffIndianInvoice',
		abroadOptions: { askForHomeAddress: true, holdPackingUntilComplete: true },
		revision: overview.settings?.revision ?? 0,
	});
	// Another spec may have saved the same settings a moment earlier (its revision wins).
	if (answer.status >= 300)
		expect(sahaTextileShippingSet(await api.ok<ShippingOverview>('GET', '/admin/shipping/overview'))).toBe(true);
}

/** A live price zone taking 10% off everything, for a business to buy in (every business customer has a zone). */
export async function tenPercentZone(api: AdminApi, code: string, name: string): Promise<{ id: string }> {
	const zone = await api.ok<{ id: string; revision: number }>('POST', '/admin/zones', {
		code,
		name,
		description: '',
		rules: [
			{
				id: 'r1',
				name: '10% off everything',
				enabled: true,
				scope: { tier: 'allProducts' },
				when: null,
				price: { kind: 'percentOffBase', base: 'regularSelling', percent: 10 },
				rounding: 'none',
				floorINR: null,
				ceilingINR: null,
				minQuantityPerLine: null,
				validFrom: null,
				validUntil: null,
			},
		],
	});
	await api.ok('POST', `/admin/zones/${zone.id}/status`, { status: 'live', revision: zone.revision });
	return zone;
}

/** One product's only variant, as a case that counts its pieces needs it; `kept` is what other orders already keep. */
export type Piece = { productId: string; slug: string; title: string; variantId: string; kept: number };

/**
 * Test data in this database only: `free` pieces left to sell, where the shop's stock already stands (nowhere, before
 * the shop's first warehouse).
 */
export const piecesLeft = (productId: string, free: number): Promise<Piece> =>
	withDatabase(async (db) => {
		const product = await db.collection('products').findOne({ _id: productId as never });
		const variant = await db.collection('productVariants').findOne({ productId });
		const variantId = String(variant?._id);
		const { held = 0, reserved = 0 } = variant?.['stock'] as { held?: number; reserved?: number };
		const quantity = held + reserved + free;
		await db
			.collection('productVariants')
			.updateOne({ _id: variantId as never }, { $set: { 'stock.quantity': quantity } });
		const places = await db.collection('locationStock').updateMany({ variantId }, { $set: { onHand: quantity } });
		expect(places.matchedCount, 'places the piece stands in').toBeLessThanOrEqual(1);
		return {
			productId,
			slug: String(product?.['slug']),
			title: (product?.['title'] as { en: string }).en,
			variantId,
			kept: reserved,
		};
	});
