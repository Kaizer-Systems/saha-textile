import { expect, test } from '@playwright/test';

import { AdminApi, type Json } from '../business-setup';
import { withDatabase } from '../database';
import { adminOnEveryCopy, needTwoCopies, type CopyApi } from './copies';
import { adminOrder, cancelOrder, ensureSelling, orderOf, run, word } from './selling';

/**
 * N-09, N-11 and N-12 (NCOPY-DESIGN §3.4): a change saved through one copy reaches the other within the change
 * signal's time, not a cache's whole age: e-invoice settings (the order page's Connected label, 6e112b548), a sale's
 * prices (480114414), the warehouse online orders ship from (b95f481be). Copy 2 has read the old value first, so the
 * old answer sits in its cache; it must change within SIGNAL_MS (a change stream answers in about a second, the 30 s
 * re-read of every copy is the backstop), well inside the caches' own ages (60 s, 60 s and 5 minutes).
 */
const SIGNAL_MS = 25_000;

test.describe('settings seen by both API copies', () => {
	test.describe.configure({ mode: 'serial' });
	test.beforeEach(needTwoCopies);

	let copies: CopyApi[] = [];
	let one: CopyApi;
	let two: CopyApi;
	let dispose = async () => {};
	test.beforeAll(async () => {
		test.setTimeout(120_000);
		const signedIn = await adminOnEveryCopy();
		({ copies, dispose } = signedIn);
		[one, two] = copies as [CopyApi, CopyApi];
		await ensureSelling(new AdminApi(signedIn.context));
	});
	test.afterAll(() => dispose());

	test('e-invoice settings saved through one copy show Connected on the other (N-09)', async () => {
		test.setTimeout(120_000);
		const view = await one.ok<{ gstin: string | null; settings: Json | null; keysAvailable: boolean }>(
			'GET',
			'/admin/edocs/settings',
		);
		test.skip(
			!view.keysAvailable,
			'needs EDOC_KEYS_KEY on the API copies (pnpm e2e:stack -- --two-copies sets one)',
		);
		expect(view.gstin, 'Shop details GSTIN').toBeTruthy();
		const orderId = await adminOrder(one, 'prd_1303');
		const connected = async () =>
			((await orderOf(two, orderId)) as unknown as { eDocuments: { eInvoice: { connected: boolean } } })
				.eDocuments.eInvoice.connected;
		const settingsOf = async () =>
			(await one.ok<{ settings: (Json & { updatedAt: string }) | null }>('GET', '/admin/edocs/settings'))
				.settings;
		const save = async (eInvoicePath: string) =>
			one.ok('PUT', '/admin/edocs/settings', {
				settings: {
					eInvoicePath,
					eWayBillPath: 'manual',
					eWayBillWithEInvoice: true,
					eInvoiceEnabledFrom: null,
					eWayBillThresholdINR: null,
				},
				expectedUpdatedAt: (await settingsOf())?.updatedAt ?? null,
			});
		try {
			// Copy 2 reads the order with e-invoices by hand, and keeps that answer.
			if ((await settingsOf())?.['eInvoicePath'] !== 'manual') await save('manual');
			await expect.poll(connected, { timeout: SIGNAL_MS }).toBe(false);
			const kept = ((await settingsOf())?.['keys'] as Json[] | undefined)?.find(
				(row) => row['path'] === 'irpProvider',
			);
			await one.ok('PUT', '/admin/edocs/keys', {
				path: 'irpProvider',
				provider: 'mastersIndia',
				environment: 'sandbox',
				baseUrl: 'https://sandbox.example.invalid',
				userName: `race-${run}`,
				password: `race-password-${run}`,
				clientId: `race-client-${run}`,
				clientSecret: `race-secret-${run}`,
				expectedUpdatedAt: kept?.['savedAt'] ?? null,
			});
			// Test asks the real provider, which a test stack never reaches: the keys are marked tested here instead.
			await withDatabase((db) =>
				db
					.collection('edocSettings')
					.updateOne(
						{ _id: view.gstin as never, 'keys.path': 'irpProvider' },
						{ $set: { 'keys.$.testOk': true, 'keys.$.testedAt': new Date().toISOString() } },
					),
			);
			const saved = Date.now();
			await save('irpProvider');
			await expect.poll(connected, { timeout: SIGNAL_MS, intervals: [250] }).toBe(true);
			test.info().annotations.push({ type: 'seen on copy 2 after', description: `${Date.now() - saved} ms` });
			// And back: e-invoices by hand again, seen by copy 2 as quickly.
			await save('manual');
			await expect.poll(connected, { timeout: SIGNAL_MS, intervals: [250] }).toBe(false);
		} finally {
			if ((await settingsOf())?.['eInvoicePath'] !== 'manual') await save('manual');
			await one.call('DELETE', '/admin/edocs/keys/irpProvider');
			expect((await cancelOrder(one, orderId)).status).toBeLessThan(300);
		}
	});

	test('a sale edited through one copy prices the item the same on the other (N-11)', async () => {
		test.setTimeout(120_000);
		// A product no other spec prices (business flows and the gift cards use their own).
		const product = 'prd_1293';
		const priceOn = async (copy: CopyApi) =>
			JSON.stringify(
				(await copy.ok<{ price: unknown }>('GET', `/catalog/products/${product}/view?locale=en`)).price,
			);
		const before = await priceOn(one);
		expect(await priceOn(two)).toBe(before);
		const startsAt = new Date(Date.now() + 4_000).toISOString();
		const endsAt = new Date(Date.now() + 15 * 60_000).toISOString();
		const form = (value: number) => ({
			name: `Race sale ${word(run)}`,
			title: { en: 'Race sale', bn: 'রেস সেল' },
			message: { en: '<p>Race sale</p>', bn: '<p>রেস সেল</p>' },
			startsAt,
			endsAt,
			linkHref: null,
			showPopup: false,
			sale: {
				categories: [],
				products: [{ productId: product, rule: { kind: 'percent', value } }],
				includeSets: false,
			},
		});
		const event = await one.ok<{ id: string }>('POST', '/admin/events', { type: 'sale', ...form(10) });
		try {
			const published = await one.ok<{ published: boolean; problems: unknown[] }>(
				'POST',
				`/admin/events/${event.id}/publish`,
			);
			expect(published.problems).toEqual([]);
			expect(published.published).toBe(true);
			// Both copies price the item at 10 % off once the sale starts, and agree at every instant after.
			let tenOff = '';
			await expect
				.poll(
					async () => {
						const [a, b] = await Promise.all([priceOn(one), priceOn(two)]);
						tenOff = a;
						return a !== before && a === b;
					},
					{ timeout: SIGNAL_MS, intervals: [500] },
				)
				.toBe(true);
			// The live sale goes to 20 % off through copy 1; copy 2 prices it so within the signal's time.
			const { revision } = await one.ok<{ revision: number }>('GET', `/admin/events/${event.id}`);
			const saved = Date.now();
			await one.ok('POST', `/admin/events/${event.id}`, { ...form(20), revision });
			await expect
				.poll(async () => (await priceOn(two)) !== tenOff, { timeout: SIGNAL_MS, intervals: [250] })
				.toBe(true);
			test.info().annotations.push({ type: 'seen on copy 2 after', description: `${Date.now() - saved} ms` });
			const [a, b] = await Promise.all([priceOn(one), priceOn(two)]);
			expect(b).toBe(a);
			expect(a).not.toBe(tenOff);
		} finally {
			// Ended now (cancelled), so the item's own price comes back on both copies.
			await one.call('POST', `/admin/events/${event.id}/cancel`);
			await expect
				.poll(async () => (await priceOn(one)) === before && (await priceOn(two)) === before, {
					timeout: SIGNAL_MS,
				})
				.toBe(true);
		}
	});

	test('a new online warehouse saved through one copy receives the other copy’s stock moves (N-12)', async () => {
		test.setTimeout(150_000);
		const product = 'prd_1298';
		type Place = Json & {
			id: string;
			warehouse: boolean;
			shipsOnline: boolean;
			active: boolean;
			isDefault?: boolean;
		};
		const places = async () => {
			const rows = await one.ok<Place[] | { items: Place[] }>('GET', '/admin/locations');
			return Array.isArray(rows) ? rows : rows.items;
		};
		const routing = await one.ok<Json & { updatedAt: string | null }>('GET', '/admin/settings/order-routing');
		const setRouting = async (mode: unknown) => {
			const now = await one.ok<Json & { updatedAt: string | null }>('GET', '/admin/settings/order-routing');
			const { updatedAt, updatedBy: _by, ...fields } = now;
			await one.ok('PUT', '/admin/settings/order-routing', { ...fields, mode, expectedUpdatedAt: updatedAt });
		};
		/** Where an order's pieces were held: the location of its reservation in the stock ledger. */
		const heldAt = (orderId: string) =>
			withDatabase(async (db) => {
				const row = await db
					.collection('inventoryLedger')
					.findOne({ referenceType: 'order', referenceId: orderId, source: 'reservation' });
				return row ? String(row['locationId']) : null;
			});
		/** What an order still keeps by location, from its stock ledger rows: nothing once it is cancelled. */
		const stillKept = (orderId: string) =>
			withDatabase(async (db) => {
				const rows = await db
					.collection('inventoryLedger')
					.aggregate<{ _id: string | null; reserved: number }>([
						{ $match: { referenceType: 'order', referenceId: orderId, reservedDelta: { $ne: 0 } } },
						{ $group: { _id: '$locationId', reserved: { $sum: '$reservedDelta' } } },
					])
					.toArray();
				return Object.fromEntries(
					rows.filter((row) => row.reserved !== 0).map((row) => [row._id, row.reserved]),
				);
			});
		const save = (place: Place, shipsOnline: boolean) => {
			const { id, isDefault: _d, people: _p, needsBank: _n, stockValuePaise: _s, ...fields } = place;
			return one.ok('PUT', `/admin/locations/${id}`, {
				...fields,
				shipsOnline,
				expectedUpdatedAt: place['updatedAt'],
			});
		};
		const orders: string[] = [];
		let stocked = false;
		/** Two pieces put at a location, or taken away again (a recount correction, never a sale). */
		const stock = async (action: 'add' | 'remove', locationId: string) => {
			await one.ok('POST', '/admin/stock/adjustments', {
				variantId: 'var_1298_base',
				action,
				quantity: 2,
				reasonCode: 'manual_recount_correction',
				note: 'Two-copy race (N-12): pieces for the new warehouse',
				requestKey: `race-n12-${action}-${run}`,
				locationId,
			});
			stocked = action === 'add';
		};
		// Online orders are placed by hand, so an order's pieces are held at the default location (the oldest active
		// warehouse that ships online), which each copy keeps in a signalled cache.
		await setRouting('manual');
		const older = (await places()).filter((place) => place.active && place.warehouse && place.shipsOnline);
		expect(older.length, 'a warehouse ships online orders (ensureSelling)').toBeGreaterThan(0);
		const created = await one.ok<Place>('POST', '/admin/locations', {
			name: `Warehouse race ${word(run)}`,
			shortCode: `R${run.slice(-5).toUpperCase()}`,
			warehouse: true,
			shipsOnline: true,
			address: '12 Park Street',
			city: 'Kolkata',
			pin: '700016',
			stateCode: '19',
		});
		try {
			// Copy 2 holds an order's pieces at today's default, and keeps that answer.
			orders.push(await adminOrder(two, product));
			const before = await heldAt(orders[0] as string);
			expect(before).not.toBe(created.id);
			// The new warehouse holds two pieces, so an online order can be held there.
			await stock('add', created.id);
			// Through copy 1, the older warehouses stop shipping online: the new one is the default now.
			for (const place of older) await save(place, false);
			const isDefault = (await places()).find((place) => place.id === created.id)?.isDefault;
			expect(isDefault).toBe(true);
			// The change signal reaches copy 2 within a second or so; its next order is held at the new warehouse.
			await new Promise((done) => setTimeout(done, 3_000));
			orders.push(await adminOrder(two, product));
			expect(await heldAt(orders[1] as string)).toBe(created.id);
		} finally {
			// Both orders are cancelled while the new warehouse is the default: each lets go of its pieces where they were
			// kept (255a7e6e3), the first at the older warehouse, so neither keeps anything anywhere afterwards.
			const kept: Record<string, unknown> = {};
			for (const orderId of orders) {
				expect((await cancelOrder(one, orderId)).status).toBeLessThan(300);
				kept[orderId] = await stillKept(orderId);
			}
			if (stocked) await stock('remove', created.id);
			for (const place of older) {
				const now = (await places()).find((row) => row.id === place.id) as Place;
				await save(now, true);
			}
			const mine = (await places()).find((row) => row.id === created.id) as Place;
			await save(mine, false);
			await one.call('POST', `/admin/locations/${created.id}/active`, { data: { active: false } });
			if (routing['mode'] !== 'manual') await setRouting(routing['mode']);
			expect(kept, 'pieces each cancelled order still keeps, by location').toEqual(
				Object.fromEntries(orders.map((orderId) => [orderId, {}])),
			);
		}
	});
});
