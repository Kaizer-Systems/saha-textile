import { resolve } from 'node:path';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CategoryModel,
	CustomerModel,
	DATA_MIGRATIONS,
	LocationModel,
	MongoAdminOrderRepository,
	MongoCommissionRepository,
	MongoInsightsRepository,
	MongoProductBundleRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoShippingRuleRepository,
	MongoShopEventRepository,
	MongoTaxInvoiceRepository,
	OrderModel,
	ShopEventModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminOrderCreate,
	CashSettingsWrite,
	CheckoutRequest,
	CommissionRuleSetBody,
	type CommissionNode,
	CounterExchangeWrite,
	CounterSaleWrite,
	EmployeeWrite,
	InsightBreakdownQuery,
	MoneyLandingWrite,
	OpenOrderAddLines,
	type Order,
	type OrderLine,
	Product,
	ProductBundle,
	ProductVariant,
	type SaleRule,
	ShippingSettings,
	ShopEvent,
	type StockOutNote,
	StockOutRowWrite,
} from '@saha-textile/contracts';
import { istDay, partOfInvoiceLine } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AdminCartService } from '../src/admin-orders/admin-cart.service';
import { AdminOrderCreateService } from '../src/admin-orders/admin-order-create.service';
import { OpenOrdersService } from '../src/admin-orders/open-orders.service';
import { CartLinesService } from '../src/cart/cart-lines.service';
import { CashService } from '../src/cash/cash.service';
import { CommissionRulesService } from '../src/commission/commission-rules.service';
import { CompanyService } from '../src/company/company.service';
import { CounterExchangeService } from '../src/counter/counter-exchange.service';
import { CounterSalesService } from '../src/counter/counter-sales.service';
import { EventClock } from '../src/events/event-clock';
import type { SalePriceBook } from '../src/events/sale-price-book';
import { SALE_PRICE_BOOK } from '../src/infra/tokens';
import { InsightsSalesService } from '../src/insights/insights-sales.service';
import { MoneyLandingService } from '../src/ledger/money-landing';
import { PayrollService } from '../src/payroll/payroll.service';
import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import { ShopCheckoutService } from '../src/shop-checkout/shop-checkout.service';
import { NoteInvoiceService } from '../src/stock-out-notes/note-invoice.service';
import { StockOutNotesService } from '../src/stock-out-notes/stock-out-notes.service';
import { WalletService } from '../src/wallet/wallet.service';
import { bootOn, canRun, count, key, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';
import { payAsShown } from './pay-as-shown';

/**
 * A line says which sale event it was sold in, on the whole API and a real replica set: from the shop's checkout, a
 * staff order, a piece added to an open order, the counter and an exchange over it, to what reads it (the salesman's
 * commission, Insights). A saree of ₹2,000 is sold at ₹1,600 in the Puja sale; a shawl of ₹1,500 is in no sale.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/sale-event-lines-replica-set.test.ts
 */
const DATABASE = 'saha_textile_sale_event_lines_test';
const DAY_MS = 86_400_000;
const RIGHTS = { belowCost: true, creditOverride: true, keepOpen: true };
const ACTOR = { id: OWNER_ID, name: 'Owner' } as never;
const PUJA = { regularUnitINR: 2_000, saleUnitINR: 1_600, saleEventId: 'evt_puja' };
const NO_SALE = { saleUnitINR: null, saleEventId: null };
const off = (value: number): SaleRule => ({ kind: 'percent', value, skuPrices: {} });

describe.skipIf(!canRun())('the sale event on a sold line', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let storeId = '';
	let salesmanId = '';
	const orders = new MongoAdminOrderRepository();
	const events = new MongoShopEventRepository();
	const order = async (id: string) => (await orders.findById(id)) as Order;
	const book = () => app.get<SalePriceBook>(SALE_PRICE_BOOK, { strict: false });
	const priced = (lines: readonly OrderLine[]) =>
		Object.fromEntries(
			lines.map(({ sku, pricing }) => [
				sku,
				pricing && {
					regularUnitINR: pricing.regularUnitINR,
					saleUnitINR: pricing.saleUnitINR,
					saleEventId: pricing.saleEventId,
				},
			]),
		);

	/** A sale that runs from yesterday to tomorrow, in the book as its Publish puts it there. */
	const runSale = async (
		id: string,
		products: Record<string, SaleRule>,
		options: { includeSets?: boolean } = {},
	): Promise<ShopEvent> => {
		const event = await events.create(
			ShopEvent.parse({
				id,
				type: 'sale',
				name: id,
				title: { en: id, bn: id },
				status: 'live',
				startsAt: new Date(Date.now() - DAY_MS).toISOString(),
				endsAt: new Date(Date.now() + DAY_MS).toISOString(),
				sale: {
					categories: [],
					tags: [],
					products: Object.entries(products).map(([productId, rule]) => ({ productId, rule })),
					includeSets: options.includeSets ?? false,
				},
			}),
		);
		await book().refresh();
		return event;
	};
	const stopSales = async () => {
		await ShopEventModel.deleteMany({});
		await book().refresh();
	};

	beforeAll(async () => {
		// The browser tests' small country files, which hold the State used here: without them the API reads the bucket's.
		process.env.GEO_DATA_DIR = resolve(__dirname, '../../../e2e/fixtures/geo');
		app = await bootOn(DATABASE);
		for (const step of ['0008', '0013']) await DATA_MIGRATIONS.find((row) => row.id.startsWith(step))?.up();
		const shop = await oneStore(app, '2026-04-01');
		storeId = shop.storeId;
		// It ships what the website sells, so the shop's bag finds its stock.
		await LocationModel.updateOne({ _id: storeId }, { $set: { shipsOnline: true } });
		await service(app, MoneyLandingService).save(
			MoneyLandingWrite.parse({ receivedByBank: shop.bankId, expectedUpdatedAt: null }),
			OWNER_ID,
		);
		await service(app, CompanyService).saveFeatures({ tax_invoices: true }, OWNER_ID, true, null);
		await CategoryModel.collection.insertOne({
			_id: 'cat_s' as never,
			name: { en: 'Sarees' },
			slug: 'sarees',
			parentId: null,
			path: ['cat_s'],
			ancestors: [],
			depth: 0,
			displayOrder: 0,
			hsnCode: '520852',
		});
		const make = async (
			id: string,
			priceINR: number,
			over: Partial<Product> = {},
			mrpINR: number | null = null,
		) => {
			await new MongoProductRepository().save(
				Product.parse({
					id,
					type: 'simple',
					sku: `SKU-${id}`,
					title: { en: id },
					slug: id.replaceAll('_', '-'),
					basePriceINR: priceINR,
					categoryIds: ['cat_s'],
					status: 'live',
					hsnCode: '520852',
					...over,
				}),
			);
			await new MongoProductVariantRepository().save(
				ProductVariant.parse({
					id: `v_${id}`,
					productId: id,
					sku: `SKU-${id}`,
					status: 'live',
					optionSelections: [{ attributeCode: 'base', termCode: 'base' }],
					optionSelectionHash: 'base',
					isBaseVariant: true,
					priceINR,
					compareAtPriceINR: mrpINR,
					stock: { tracked: true, quantity: 0, held: 0 },
				}),
			);
		};
		await make('p_saree', 2_000);
		await make('p_shawl', 1_500);
		await make('p_lining', 200, { soldBy: 'metre', metre: { shortestCutTenths: 10 } } as never, 240);
		// Two sets of one saree and one shawl: ₹3,000, and ₹3,300 but never more than the pieces bought separately. A
		// third of one saree and 2 m of lining, ₹2,300.
		const saree = { productId: 'p_saree', quantity: 1 };
		const shawl = { productId: 'p_shawl', quantity: 1 };
		for (const [id, price, goods] of [
			['p_set', 3_000, [saree, shawl]],
			['p_held_set', 3_300, [saree, shawl]],
			['p_cloth_set', 2_300, [saree, { productId: 'p_lining', quantity: 20 }]],
		] as const) {
			await make(id, price, { type: 'bundle' });
			await new MongoProductBundleRepository().save(
				ProductBundle.parse({
					id: `bundle_${id}`,
					status: 'live',
					productId: id,
					levels: goods.map((item) => ({
						code: item.productId,
						label: { en: item.productId },
						take: 1,
						items: [{ ...item, variantId: null, priceInSetINR: null }],
					})),
					pricing: { methodId: 'bpm_fixed_price', params: { setPrice: price }, capAtSeparately: true },
				}),
			);
		}
		await service(app, OpeningStockService).post(
			['p_saree', 'p_shawl', 'p_lining'].map((id, index) => ({
				row: index + 1,
				sku: `SKU-${id}`,
				quantity: 5_000,
				unitCostINR: 100,
				receivedOn: null,
				note: '',
			})),
			`opening-${key()}`,
			OWNER_ID,
		);
		salesmanId = (
			await service(app, PayrollService).createEmployee(
				EmployeeWrite.parse({
					name: 'Sohini Pal',
					locationId: storeId,
					joinedOn: '2026-04-01',
					dateOfBirth: '1990-05-01',
					ptState: '19',
					structure: { basic: 9_000, special: 9_000 },
				}),
			)
		).id;
		const cash = service(app, CashService);
		const { settings } = await cash.settingsView();
		await cash.saveSettings(
			CashSettingsWrite.parse({
				boxes: [
					{
						name: 'Counter',
						locationId: storeId,
						kind: 'day_sheet',
						floatPaise: 0,
						countedBy: 'cashier',
						reviewedBy: 'location_manager',
					},
				],
				denominations: settings.denominations,
				rules: settings.rules,
				expectedUpdatedAt: settings.updatedAt,
			}),
			OWNER_ID,
		);
		const box = (await cash.settingsView()).boxes[0];
		await cash.open({ boxId: box?.id ?? '', count: count(0), carryDifference: false }, owner);
		// The shop's own pre-made delivery rule, so a staff order and the shop's checkout can be priced.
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
			email: 'amelia@example.test',
			displayName: 'Amelia Shaw',
			status: 'active',
		} as never);
	}, 240_000);
	afterAll(() => shutDown(app));
	beforeEach(() => stopSales());

	type Item = { productId: string; quantity: number };
	/** A counter bill of these goods, paid by UPI, as the counter rings it up. */
	const sell = async (items: Item[]): Promise<Order> => {
		const view = await service(app, AdminCartService).price(
			{
				buyer: null,
				currency: 'INR',
				lines: items.map((item) => ({ ...item, variationId: null, addons: [] })),
			} as never,
			new Date(),
			storeId,
		);
		const total = Math.round(view.subtotalINR);
		const sold = await service(app, CounterSalesService).sell(
			CounterSaleWrite.parse({
				locationId: storeId,
				lines: items,
				buyer: { name: 'Shreya Ghosh', phone: '+91 98311 22334' },
				payments: [{ method: 'upi', amountINR: total, reference: 'UPI 1' }],
				cashHandedINR: 0,
				expectedTotalINR: total,
				salesmanEmployeeId: salesmanId,
				requestKey: key(),
			}),
			owner,
		);
		return order(sold.orderId);
	};
	const address = {
		fullName: 'Amelia Shaw',
		line1: '10 Sample Street',
		city: 'Kolkata',
		state: 'West Bengal',
		subdivisionCode: 'WB',
		postalCode: '700016',
		countryCode: 'IN',
		mobile: { countryCallingCode: '91', number: '9830012345' },
	};
	const staffOrder = async (items: Item[]): Promise<Order> => {
		const made = await service(app, AdminOrderCreateService).create(
			AdminOrderCreate.parse({
				cart: {
					buyer: { kind: 'person', customerId: 'cus_1' },
					currency: 'INR',
					lines: items.map((item) => ({ ...item, variationId: null })),
				},
				delivery: { kind: 'new', address },
				billing: { kind: 'new', address },
				couponCodes: [],
				payment: { method: 'keepOpen' },
				idempotencyKey: key(),
			}),
			ACTOR,
			RIGHTS,
		);
		return order(made.id);
	};
	const both = [
		{ productId: 'p_saree', quantity: 2 },
		{ productId: 'p_shawl', quantity: 1 },
	];
	/** The same goods bought on the shop, from the bag to the paid order. */
	const shopOrder = async (items: Item[]): Promise<Order> => {
		const shopper = {
			userId: 'cus_1',
			sessionId: 's',
			audience: 'storefront',
			role: null,
			permissions: [],
		} as never;
		const bag = service(app, CartLinesService);
		for (const item of items)
			await bag.add({ ...item, variationId: null, addons: [] } as never, { principal: shopper });
		// The wallet pays the whole order, so no gateway is needed to place it.
		await service(app, WalletService).move(
			{
				customerId: 'cus_1',
				kind: 'refund',
				amountINR: 50_000,
				order: { id: 'ord_before', number: 'ST-0' },
				document: { type: 'refundVoucher', id: 'rv_1', number: null },
				by: null,
			} as never,
			new Date(),
		);
		const checkout = service(app, ShopCheckoutService);
		const paid = await payAsShown(
			checkout,
			{
				...CheckoutRequest.parse({
					buyer: { kind: 'personal' },
					delivery: { kind: 'new', address, saveAs: null },
					billing: null,
					currency: 'INR',
					couponCodes: [],
					useWallet: true,
				}),
				idempotencyKey: key(),
			} as never,
			shopper,
			'en',
		);
		return (await OrderModel.findOne({ orderNumber: paid.orderNumber }).lean()) as unknown as Order;
	};

	it('is named by a counter bill, and by the bill of an exchange over the counter', async () => {
		await runSale('evt_puja', { p_saree: off(20) });
		const bill = await sell(both);
		expect(bill.totalINR).toBe(4_700);
		expect(priced(bill.lines)).toEqual({
			'SKU-p_saree': PUJA,
			'SKU-p_shawl': { regularUnitINR: 1_500, ...NO_SALE },
		});
		const shawl = bill.lines.find((row) => row.sku === 'SKU-p_shawl');
		const swap = await service(app, CounterExchangeService).exchange(
			bill.id,
			CounterExchangeWrite.parse({
				back: [{ lineId: shawl?.lineId, quantity: 1, goes: 'stock' }],
				out: [{ productId: 'p_saree', quantity: 1 }],
				settle: 'upi',
				expectedBackINR: 1_500,
				expectedOutINR: 1_600,
				reference: 'UPI 2',
				requestKey: key(),
			}),
			owner,
		);
		expect(priced((await order(swap.sale?.orderId as string)).lines)).toEqual({ 'SKU-p_saree': PUJA });
	});

	it('is named by a staff order and by a piece added to it later, and by neither once the sale is over', async () => {
		await runSale('evt_puja', { p_saree: off(20) });
		const made = await staffOrder(both);
		expect(priced(made.lines)).toEqual({
			'SKU-p_saree': PUJA,
			'SKU-p_shawl': { regularUnitINR: 1_500, ...NO_SALE },
		});
		const add = async (id: string) =>
			service(app, OpenOrdersService).addLines(
				id,
				OpenOrderAddLines.parse({
					lines: [{ productId: 'p_saree', variationId: null, quantity: 1 }],
					revision: (await order(id)).revision,
				}),
				ACTOR,
				RIGHTS,
			);
		await add(made.id);
		expect((await order(made.id)).lines.at(-1)?.pricing).toMatchObject(PUJA);
		await stopSales();
		await add(made.id);
		expect((await order(made.id)).lines.at(-1)?.pricing).toMatchObject({ regularUnitINR: 2_000, ...NO_SALE });
		// What was sold in the sale stays sold in it.
		expect((await order(made.id)).lines[0]?.pricing).toMatchObject(PUJA);
	});

	it('is named by the shop’s checkout, from the bag to the order', async () => {
		await runSale('evt_puja', { p_saree: off(20) });
		expect(priced((await shopOrder(both)).lines)).toEqual({
			'SKU-p_saree': PUJA,
			'SKU-p_shawl': { regularUnitINR: 1_500, ...NO_SALE },
		});
	});

	const shares = (regularUnitINR: number, saleUnitINR: number, saleEventId: string) => ({
		regularUnitINR,
		saleUnitINR,
		saleEventId,
	});

	it('names a set’s own sale on the set and both its pieces, at the counter and in a staff order', async () => {
		await runSale('evt_puja', { p_set: off(10) }, { includeSets: true });
		// ₹3,000 less 10%: ₹2,700, shared as ₹2,000 to ₹1,500.
		const goods = [{ productId: 'p_set', quantity: 1 }];
		for (const made of [await sell(goods), await staffOrder(goods)]) {
			expect(made.lines.find((row) => row.role === 'bundle')?.set).toMatchObject({
				priceINR: 2_700,
				saleEventId: 'evt_puja',
			});
			expect(priced(made.lines.filter((row) => row.role === 'piece'))).toEqual({
				'SKU-p_saree': shares(1_714.29, 1_542.86, 'evt_puja'),
				'SKU-p_shawl': shares(1_285.71, 1_157.14, 'evt_puja'),
			});
		}
	});

	it('names a piece’s own sale only where the set costs what its pieces do today', async () => {
		await runSale('evt_puja', { p_saree: off(20) });
		// ₹3,000 is under the ₹3,100 the pieces cost today: no sale has any part in the price.
		const under = await sell([{ productId: 'p_set', quantity: 1 }]);
		expect(under.totalINR).toBe(3_000);
		expect(under.lines.map((row) => row.pricing?.saleEventId ?? null)).toEqual([null, null, null]);
		// ₹3,300 is held to ₹3,100 by the saree's ₹1,600: the saree's money is the sale's, the shawl's is not.
		const held = await sell([{ productId: 'p_held_set', quantity: 1 }]);
		expect(held.totalINR).toBe(3_100);
		expect(held.lines.find((row) => row.role === 'bundle')?.set).not.toHaveProperty('saleEventId');
		expect(priced(held.lines.filter((row) => row.role === 'piece'))).toEqual({
			'SKU-p_saree': shares(1_885.71, 1_771.43, 'evt_puja'),
			'SKU-p_shawl': { regularUnitINR: 1_328.57, ...NO_SALE },
		});
	});

	it('prices the cloth of a set per metre on the order, and leaves the invoice as it was', async () => {
		// ₹2,300 shared as ₹2,000 to ₹400: ₹383.33 for 2 m of lining is ₹191.67 a metre, beside its MRP of ₹240.
		const bill = await sell([{ productId: 'p_cloth_set', quantity: 1 }]);
		expect(bill.lines.find((row) => row.sku === 'SKU-p_lining')).toMatchObject({
			quantity: 20,
			unitPriceINR: 191.67,
			lineTotalINR: 383.33,
			pricing: { regularUnitINR: 191.67, mrpUnitINR: 240 },
		});
		const [invoice] = await new MongoTaxInvoiceRepository().listForOrder(bill.id);
		expect(invoice).toMatchObject({ taxableINR: 2_190.46, totalINR: 2_300 });
		expect(
			invoice?.lines.map((row) => [row.quantity, row.unit, row.unitPriceINR, row.taxableINR, row.totalINR]),
		).toEqual([
			[1, 'PCS', 1_916.67, 1_825.39, 1_916.67],
			[20, 'MTR', 19.17, 365.07, 383.33],
		]);
	});

	/* ---------------------------------------------------------------- the readers */

	const pay = { after: 'saleMonth' } as const;
	const onePercent: CommissionNode = { kind: 'result', id: 'one', result: { kind: 'percent', percent: 1, pay } };
	const byName = (saleEventId: string): CommissionNode => ({
		kind: 'if',
		id: 'if-sale',
		when: {
			kind: 'group',
			id: 'group',
			join: 'all',
			items: [{ kind: 'condition', id: 'condition', field: 'line.saleEvent', op: 'is', value: saleEventId }],
		},
		then: { kind: 'result', id: 'fifty', result: { kind: 'amount', amount: 50, per: 'piece', pay } },
		otherwise: onePercent,
	});
	const body = (node: CommissionNode, saleEventPieces: boolean) =>
		CommissionRuleSetBody.parse({
			steps: [{ id: 'step', node }],
			leavesOut: { saleEventPieces, discountAbovePercent: null },
		});

	/**
	 * What the salesman earns on these goods, three ways: the real counter bill's entries, Try it on a sale, and a test
	 * sale saved with the rule set, which is asked for its new amount when the set is made active.
	 */
	const commissionOn = async (rules: CommissionRuleSetBody, items: Item[]) => {
		const rulesOf = service(app, CommissionRulesService);
		const lines = items.map((item) => ({ ...item, variationId: null }));
		const today = istDay(new Date());
		const made = await rulesOf.create(
			{ name: `Rules ${key().slice(0, 6)}`, description: '', use: 'counter', copyFromId: null },
			OWNER_ID,
		);
		const { ruleSet } = await rulesOf.save(
			made.ruleSet.id,
			{
				name: made.ruleSet.name,
				description: '',
				use: 'counter',
				draft: rules,
				testSales: [
					{
						id: 'test-1',
						name: 'The same goods',
						locationId: storeId,
						saleDate: today,
						employeeId: salesmanId,
						lines,
						expectedINR: null,
					},
				],
				revision: made.ruleSet.revision,
			},
			OWNER_ID,
		);
		const asked = await rulesOf.activate(ruleSet.id, { revision: ruleSet.revision, acceptChanges: [] }, OWNER_ID);
		if (asked.outcome !== 'testSalesChanged') throw new Error(asked.outcome);
		const testSale = asked.changes[0]?.toINR as number;
		await rulesOf.activate(
			ruleSet.id,
			{ revision: ruleSet.revision, acceptChanges: [{ testSaleId: 'test-1', toINR: testSale }] },
			OWNER_ID,
		);
		const revision = async () => (await rulesOf.where()).settings.revision;
		await rulesOf.setSwitch({ enabled: true, revision: await revision() }, OWNER_ID);
		await rulesOf.saveShops(
			{ shops: [{ locationId: storeId, enabled: true, ruleSetId: ruleSet.id }], revision: await revision() },
			OWNER_ID,
		);
		const tried = await rulesOf.tryRuleSet({
			body: rules,
			locationId: storeId,
			saleDate: today,
			employeeId: salesmanId,
			lines,
			paidBy: ['upi'],
			buyerHasGstin: false,
		});
		const bill = await sell(items);
		const entries = await new MongoCommissionRepository().entriesForOrder(bill.id);
		return {
			bill: Math.round(entries.reduce((sum, entry) => sum + entry.amountINR * 100, 0)) / 100,
			tryIt: tried.totalINR,
			testSale,
			leftOut: tried.lines.map((line) => line.leftOut),
		};
	};

	it('leaves a sale event’s pieces out of commission when the rules say so: ₹14.29 on the bill, in Try it and in a test sale', async () => {
		await runSale('evt_puja', { p_saree: off(20) });
		// Two sarees at ₹1,600 earn nothing; a shawl of ₹1,500 has ₹1,428.57 before GST: 1% is ₹14.29.
		expect(await commissionOn(body(onePercent, true), both)).toEqual({
			bill: 14.29,
			tryIt: 14.29,
			testSale: 14.29,
			leftOut: ['saleEvent', null],
		});
	});

	it('leaves a set sold in a sale out of commission whole, and only the piece on sale of one held to its pieces: ₹12.65', async () => {
		await runSale('evt_puja', { p_saree: off(20), p_set: off(10) }, { includeSets: true });
		// The set on sale earns nothing. Of the other (₹3,300 less 0%, held to ₹3,100), the shawl's ₹1,328.57 has
		// ₹1,265.30 before GST: 1% is ₹12.65.
		const goods = [
			{ productId: 'p_set', quantity: 1 },
			{ productId: 'p_held_set', quantity: 1 },
		];
		expect(await commissionOn(body(onePercent, true), goods)).toMatchObject({
			bill: 12.65,
			tryIt: 12.65,
			testSale: 12.65,
		});
	});

	it('gives a rule on a named sale its pieces and no other sale’s: ₹112.86, all three ways', async () => {
		await runSale('evt_puja', { p_saree: off(20) });
		await runSale('evt_diwali', { p_shawl: off(10) });
		// ₹50 for each of the two sarees of the Puja sale; the shawl, ₹1,350 in the Diwali sale, is 1% of ₹1,285.71.
		expect(await commissionOn(body(byName('evt_puja'), false), both)).toEqual({
			bill: 112.86,
			tryIt: 112.86,
			testSale: 112.86,
			leftOut: [null, null],
		});
	});

	it('splits and filters Insights by the sale', async () => {
		await OrderModel.deleteMany({});
		await runSale('evt_puja', { p_saree: off(20) });
		await sell(both);
		await stopSales();
		await sell(both);
		const repo = new MongoInsightsRepository();
		await repo.refresh({ mode: 'all', settings: await repo.settings(), now: new Date() });
		const ask = async (over: object) =>
			service(app, InsightsSalesService).breakdown(
				{ ...owner, administrator: true },
				InsightBreakdownQuery.parse({ preset: 'last_7_days', compare: 'none', measure: 'sales', ...over }),
			);
		const split = await ask({ dim: 'saleEvent' });
		expect(split.rows.map(({ key: id, value }) => [id, value])).toEqual([
			// 2 × 2,000 + 1,500 after the sale, and the shawl of the first bill.
			['null', 7_000],
			['evt_puja', 3_200],
		]);
		const inSale = await ask({ dim: 'saleEvent', saleEvent: 'evt_puja', measure: 'discounts' });
		expect(inSale.total).toBe(800);
	});

	it('is what the sale’s own record counts: its lines, a cut of cloth as one, a set by its pieces', async () => {
		await OrderModel.deleteMany({});
		// Sold at ₹2,000 inside the sale's days, before it was published: no part of it.
		await sell([{ productId: 'p_saree', quantity: 1 }]);
		const event = await runSale(
			'evt_puja',
			{ p_saree: off(20), p_lining: off(20), p_set: off(10) },
			{ includeSets: true },
		);
		await sell([...both, { productId: 'p_lining', quantity: 23 }]);
		await sell([{ productId: 'p_set', quantity: 1 }]);
		// Its saree, on sale at ₹1,600, brought the set down from ₹3,300 to ₹3,100: ₹1,771.43 of the saree, ₹114.28 off.
		await sell([{ productId: 'p_held_set', quantity: 1 }]);
		await service(app, EventClock).end(event);
		const record = (await events.findById(event.id))?.saleRecord;
		expect(record?.rows.map((row) => [row.sku, row.unitsSold, row.revenueINR, row.discountINR])).toEqual([
			['SKU-p_saree', 3, 4_971, 914],
			['SKU-p_lining', 1, 368, 92],
			['SKU-p_set', 1, 2_700, 300],
		]);
		expect(record).toMatchObject({ orders: 3, unitsSold: 5, revenueINR: 8_039, discountINR: 1_306 });
	});

	it('counts nothing for the pieces a stock-out note left out of the invoice, in the record as in Insights', async () => {
		await OrderModel.deleteMany({});
		const event = await runSale('evt_puja', { p_saree: off(20), p_set: off(10) }, { includeSets: true });
		const made = await shopOrder([
			{ productId: 'p_saree', quantity: 3 },
			{ productId: 'p_set', quantity: 1 },
		]);
		const id = String((made as unknown as { _id: string })._id);
		// One saree of the three is stained and the set's shawl is missing: neither is invoiced or sent.
		const desk = service(app, StockOutNotesService);
		let [note] = (await desk.list(id, owner)) as StockOutNote[];
		const saree = made.lines.find((line) => line.sku === 'SKU-p_saree' && !line.parentLineId)?.lineId;
		const shawl = made.lines.find((line) => line.sku === 'SKU-p_shawl')?.lineId;
		const stained = note?.rows.find((row) => row.lineId === saree)?.rowId;
		for (const row of note?.rows ?? []) {
			const out = row.rowId === stained ? 'stained' : row.lineId === shawl ? 'missing' : null;
			const mark = StockOutRowWrite.parse({
				check: out ? 'cant_go' : 'good',
				reason: out,
				revision: note?.revision,
			});
			note = await desk.check(id, note?.id ?? '', row.rowId, mark, owner);
		}
		const left = { revision: note?.revision ?? 0, moneyLeft: 'hold' as const };
		await service(app, NoteInvoiceService).invoice(id, note?.id ?? '', left, owner);

		await service(app, EventClock).end(event);
		const record = (await events.findById(event.id))?.saleRecord;
		// Two sarees at ₹1,600, and of the set of ₹2,700 its saree: ₹1,542.86, for ₹171.43 less than usual.
		expect(record?.rows.map((row) => [row.sku, row.unitsSold, row.revenueINR, row.discountINR])).toEqual([
			['SKU-p_saree', 2, 3_200, 800],
			['SKU-p_set', 1, 1_543, 171],
		]);
		expect(record).toMatchObject({ orders: 1, unitsSold: 3, revenueINR: 4_743, discountINR: 971 });
	});

	it('takes back a length of cloth at the counter for what its line came to, to the paisa', async () => {
		// The 42 m of lining in 21 sets of ₹2,300 came to ₹8,049.93. At ₹19.17 a tenth, as the invoice rounds it, the
		// screen made that ₹8,051.40: more than a rupee over the credit note, so the exchange was refused as if a price
		// had changed.
		const bill = await sell([{ productId: 'p_cloth_set', quantity: 21 }]);
		const exchange = service(app, CounterExchangeService);
		const line = (await exchange.bill(bill.id, owner)).lines.find((row) => row.unit === 'MTR');
		expect(line).toMatchObject({
			bought: 420,
			unitPriceINR: 19.17,
			invoiced: { quantity: 420, totalINR: 8_049.93 },
		});
		const giveBack = (expectedBackINR: number) =>
			exchange.exchange(
				bill.id,
				CounterExchangeWrite.parse({
					back: [{ lineId: line?.lineId, quantity: 420, goes: 'stock' }],
					settle: 'cash',
					expectedBackINR,
					expectedOutINR: 0,
					requestKey: key(),
				}),
				owner,
			);
		await expect(giveBack(8_051.4)).rejects.toThrow('counter_price_changed');
		expect((await giveBack(partOfInvoiceLine(line!.invoiced, 420))).backINR).toBe(8_050);
	});

	it('says which lines are cloth, whoever makes the order, a set’s cloth too', async () => {
		const goods = [
			{ productId: 'p_saree', quantity: 1 },
			{ productId: 'p_lining', quantity: 23 },
			{ productId: 'p_cloth_set', quantity: 1 },
		];
		for (const made of [await sell(goods), await staffOrder(goods)])
			expect(made.lines.map((row) => [row.sku, row.quantity, row.soldBy])).toEqual([
				['SKU-p_saree', 1, undefined],
				['SKU-p_lining', 23, 'metre'],
				['SKU-p_cloth_set', 1, undefined],
				['SKU-p_saree', 1, undefined],
				['SKU-p_lining', 20, 'metre'],
			]);
	});
});
