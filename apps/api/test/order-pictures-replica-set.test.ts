import { resolve } from 'node:path';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CustomerModel,
	DATA_MIGRATIONS,
	LocationModel,
	MediaAssetModel,
	MongoAdminOrderRepository,
	MongoMediaAssetRepository,
	MongoShippingRuleRepository,
	OrderModel,
	ProductModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminOrderCreate,
	CounterSaleWrite,
	EmployeeWrite,
	ManualPaymentWrite,
	MediaAsset,
	MoneyLandingWrite,
	OpenOrderAddLines,
	type Order,
	ShippingSettings,
} from '@saha-textile/contracts';
import { istDay, type NotificationMessage, type NotificationPort, type StoragePort } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminOrderCreateService } from '../src/admin-orders/admin-order-create.service';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { OpenOrdersService } from '../src/admin-orders/open-orders.service';
import { OrderNoticesService } from '../src/admin-orders/order-notices.service';
import { CompanyService } from '../src/company/company.service';
import { CounterSalesService } from '../src/counter/counter-sales.service';
import { NOTIFICATION_PORT, STORAGE_PORT } from '../src/infra/tokens';
import { StorageNotConfiguredError } from '../src/infra/unconfigured-storage.adapter';
import { MoneyLandingService } from '../src/ledger/money-landing';
import { OrdersService } from '../src/orders/orders.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import { OrderShipsFromService } from '../src/routing/order-ships-from.service';
import { StockOutNotesService } from '../src/stock-out-notes/stock-out-notes.service';
import { bootOn, canRun, key, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneStore } from './accuracy/one-store';

/**
 * An old order follows its photo, on the whole API and a real replica set: what staff sell keeps the photo's id beside
 * its address, and after somebody replaces the photo every place that shows the order shows the new picture, while the
 * order as it is stored stays as it was sold.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/order-pictures-replica-set.test.ts
 */
const DATABASE = 'saha_textile_order_pictures_test';
const ACTOR = { id: OWNER_ID, name: 'Owner' } as never;
const RIGHTS = { belowCost: true, creditOverride: true, keepOpen: true };
const PHOTO = 'med_tant';
const CDN = 'https://cdn.example.test/';
const OLD = `${CDN}tant-old-card.webp`;
const NEW = `${CDN}tant-new-card.webp`;
const files = (name: string) =>
	(['gallery', 'card'] as const).map((role) => ({
		role,
		storageKey: `tant-${name}-${role}.webp`,
		width: 400,
		height: 533,
		byteSize: 10,
		format: 'image/webp' as const,
		roleVersion: 1,
	}));
const TANT = { productId: CATALOGUE.tant.productId, variationId: CATALOGUE.tant.variantId, quantity: 1 };
/** A saree without a photo. */
const PLAIN = { productId: CATALOGUE.banarasi.productId, variationId: CATALOGUE.banarasi.variantId, quantity: 1 };

describe.skipIf(!canRun())('an old order and a replaced photo', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let storeId = '';
	let salesmanId = '';
	const photos = new MongoMediaAssetRepository();
	const stored = async (id: string) => (await new MongoAdminOrderRepository().findById(id)) as Order;
	const addresses = (order: Order) => order.lines.map((line) => line.imageUrl);
	/** Somebody replaces the photo: the same record, its files under new names. */
	const replaced = () => photos.change(PHOTO, { derivatives: files('new') });

	beforeAll(async () => {
		// The browser tests' small country files, which hold the State used here: without them the API reads the bucket's.
		process.env.GEO_DATA_DIR = resolve(__dirname, '../../../e2e/fixtures/geo');
		app = await bootOn(DATABASE);
		for (const step of ['0008', '0013']) await DATA_MIGRATIONS.find((row) => row.id.startsWith(step))?.up();
		const store = await oneStore(app, '2026-04-01');
		storeId = store.storeId;
		// It ships what the website sells, so a staff order finds its stock.
		await LocationModel.updateOne({ _id: storeId }, { $set: { shipsOnline: true } });
		await service(app, MoneyLandingService).save(
			MoneyLandingWrite.parse({ receivedByBank: store.bankId }),
			OWNER_ID,
		);
		await service(app, CompanyService).saveFeatures({ tax_invoices: true }, OWNER_ID, true, null);
		await addCatalogue();
		await ProductModel.updateOne({ _id: TANT.productId }, { $set: { 'media.gallery': [PHOTO] } }).exec();
		await service(app, OpeningStockService).post(
			[CATALOGUE.tant, CATALOGUE.banarasi].map(({ sku }, index) => ({
				row: index + 1,
				sku,
				quantity: 20,
				unitCostINR: 1_000,
				receivedOn: null,
				note: '',
			})),
			`opening-${key()}`,
			OWNER_ID,
		);
		const salesman = await service(app, PayrollService).createEmployee(
			EmployeeWrite.parse({
				name: 'Sohini Pal',
				locationId: storeId,
				joinedOn: '2026-04-01',
				dateOfBirth: '1990-05-01',
				ptState: '19',
				structure: { basic: 9_000, special: 9_000 },
			}),
		);
		salesmanId = salesman.id;
		// The shop's own pre-made delivery rule, at no charge, so a staff order can be priced.
		await new MongoShippingRuleRepository().saveSettings(
			ShippingSettings.parse({
				domestic: { kind: 'ruleSet', ruleSetId: 'premade-add-per-unit' },
				international: { kind: 'ruleSet', ruleSetId: 'premade-add-per-unit' },
				defaultCharges: { domestic: 0, internationalFirst: 2_000, internationalFurther: 900 },
				revision: 1,
			}),
			0,
		);
		await CustomerModel.create({
			_id: 'cus_1',
			email: 'rina@example.test',
			displayName: 'Rina Das',
			status: 'active',
		} as never);
	}, 240_000);
	beforeEach(async () => {
		vi.restoreAllMocks();
		vi.spyOn(app.get<StoragePort>(STORAGE_PORT, { strict: false }), 'getUrl').mockImplementation(
			(name) => `${CDN}${name}`,
		);
		await MediaAssetModel.deleteMany({}).exec();
		await photos.create(
			MediaAsset.parse({
				id: PHOTO,
				kind: 'image',
				purpose: 'product',
				originalStorageKey: `originals/${PHOTO}.jpg`,
				originalFormat: 'image/jpeg',
				originalByteSize: 5,
				width: 3000,
				height: 4000,
				slug: 'red-tant',
				visibility: 'public',
				status: 'live',
				derivatives: files('old'),
				processing: { state: 'ready' },
				uploadedBy: { type: 'admin', id: OWNER_ID },
			}),
		);
	});
	afterAll(() => shutDown(app));

	const address = {
		fullName: 'Rina Das',
		line1: '10 Sample Street',
		city: 'Kolkata',
		state: 'West Bengal',
		subdivisionCode: 'WB',
		postalCode: '700016',
		countryCode: 'IN',
		mobile: { countryCallingCode: '91', number: '9830012345' },
	};
	/** An order staff make for a shopper, paid by bank transfer or kept open. */
	const make = async (lines: object[], paidINR?: number) =>
		(
			await service(app, AdminOrderCreateService).create(
				AdminOrderCreate.parse({
					cart: { buyer: { kind: 'person', customerId: 'cus_1' }, currency: 'INR', lines },
					delivery: { kind: 'new', address },
					billing: { kind: 'new', address },
					couponCodes: [],
					payment: paidINR
						? {
								method: 'manual',
								payment: ManualPaymentWrite.omit({ revision: true }).parse({
									method: 'bankTransfer',
									amountINR: paidINR,
									reference: `UTR${key()}`,
									receivedOn: istDay(new Date()),
								}),
							}
						: { method: 'keepOpen' },
					idempotencyKey: key(),
				}),
				ACTOR,
				RIGHTS,
			)
		).id;
	const detail = async (id: string) => (await service(app, AdminOrdersService).detail(id)).order;

	it('what staff sell keeps the photo’s id: a new order, pieces added later and a counter bill', async () => {
		const id = await make([TANT, PLAIN]);
		expect((await stored(id)).lines.map((line) => [line.imageAssetId, line.imageUrl])).toEqual([
			[PHOTO, OLD],
			[null, null],
		]);
		await replaced();
		const now = await service(app, OpenOrdersService).addLines(
			id,
			OpenOrderAddLines.parse({ lines: [TANT], revision: (await stored(id)).revision }),
			ACTOR,
			RIGHTS,
		);
		// The answer shows today's picture on both; what was sold before the Replace keeps its address of that day.
		expect(addresses(now.order)).toEqual([NEW, null, NEW]);
		expect((await stored(id)).lines.map((line) => [line.imageAssetId, line.imageUrl])).toEqual([
			[PHOTO, OLD],
			[null, null],
			[PHOTO, NEW],
		]);

		const sold = await service(app, CounterSalesService).sell(
			CounterSaleWrite.parse({
				locationId: storeId,
				lines: [{ productId: TANT.productId, quantity: 1 }],
				buyer: { name: 'Shreya Ghosh', phone: '+91 98311 22334' },
				payments: [{ method: 'upi', amountINR: 1_890, reference: 'UPI 1' }],
				cashHandedINR: 0,
				expectedTotalINR: 1_890,
				salesmanEmployeeId: salesmanId,
				requestKey: key(),
			}),
			owner,
		);
		expect((await stored(sold.orderId)).lines).toMatchObject([{ imageAssetId: PHOTO, imageUrl: NEW }]);
	});

	it('shows the new picture wherever the order is shown, and leaves the order as it was sold', async () => {
		const id = await make([TANT], 1_890);
		const before = await stored(id);
		expect(addresses(await detail(id))).toEqual([OLD]);
		await replaced();

		const shop = service(app, OrdersService);
		const sent: NotificationMessage[] = [];
		vi.spyOn(app.get<NotificationPort>(NOTIFICATION_PORT, { strict: false }), 'send').mockImplementation(
			async (message) => {
				sent.push(message);
				return { status: 'sent', providerMessageId: null, outboxEntryId: 'out_1' };
			},
		);
		await service(app, OrderNoticesService).deliver(before, 'order_confirmed', {}, `again-${key()}`);
		const email = sent.find((message) => message.channel === 'email');
		const list = await shop.shopList('cus_1', { page: 1, pageSize: 20 });
		expect({
			page: addresses(await detail(id)),
			shopList: list.items.find((row) => row.orderNumber === before.orderNumber)?.firstImageUrl,
			shopPage: (await shop.shopView('cus_1', before.orderNumber)).lines.map((line) => line.imageUrl),
			shipsFrom: (await service(app, OrderShipsFromService).view(id, owner)).lines.map((line) => line.imageUrl),
			stockOutNote: (await service(app, StockOutNotesService).list(id, owner)).flatMap((note) =>
				note.rows.map((row) => row.imageUrl),
			),
			email: (email?.variables?.['items'] as { image: string }[] | undefined)?.map((row) => row.image),
		}).toEqual({
			page: [NEW],
			shopList: NEW,
			shopPage: [NEW],
			shipsFrom: [NEW],
			stockOutNote: [NEW],
			email: [NEW],
		});
		expect((await stored(id)).lines).toEqual(before.lines);
	});

	it('leaves an older line without an id, a photo that is gone and a server without storage as they were', async () => {
		const id = await make([TANT], 1_890);
		await replaced();
		const storage = vi.mocked(app.get<StoragePort>(STORAGE_PORT, { strict: false }).getUrl);
		storage.mockImplementation(() => {
			throw new StorageNotConfiguredError();
		});
		expect(addresses(await detail(id))).toEqual([OLD]);
		storage.mockImplementation((name) => `${CDN}${name}`);
		expect(addresses(await detail(id))).toEqual([NEW]);

		await MediaAssetModel.deleteMany({}).exec();
		expect(addresses(await detail(id))).toEqual([OLD]);

		await photos.create(
			MediaAsset.parse({
				id: PHOTO,
				kind: 'image',
				purpose: 'product',
				originalStorageKey: `originals/${PHOTO}.jpg`,
				originalFormat: 'image/jpeg',
				originalByteSize: 5,
				width: 3000,
				height: 4000,
				derivatives: files('new'),
				uploadedBy: { type: 'admin', id: OWNER_ID },
			}),
		);
		await OrderModel.updateOne({ _id: id }, { $set: { 'lines.0.imageAssetId': null } }).exec();
		expect(addresses(await detail(id))).toEqual([OLD]);
	});
});
