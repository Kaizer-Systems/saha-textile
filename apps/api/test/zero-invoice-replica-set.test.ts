import { resolve } from 'node:path';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CategoryModel,
	CustomerModel,
	DATA_MIGRATIONS,
	getMongoose,
	LocationModel,
	LocationStockModel,
	MongoAdminOrderRepository,
	MongoCompanyRepository,
	MongoGstReturnRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoShippingRuleRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	CheckoutRequest,
	CouponWrite,
	GstReturnFiling,
	GstReturnPrepare,
	MoneyLandingWrite,
	type Order,
	ParcelWrite,
	Product,
	ProductVariant,
	PromotionalGiftCardWrite,
	ShippingSettings,
	ShipsFromWrite,
	StatusChangeWrite,
	StockOutRowWrite,
	type TaxInvoice,
} from '@saha-textile/contracts';
import { addDays, financialYearOfDay, financialYearSpan, istDay, monthEnd } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { CartLinesService } from '../src/cart/cart-lines.service';
import { CompanyService } from '../src/company/company.service';
import { GiftCardsService } from '../src/gift-cards/gift-cards.service';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { InvoicesService } from '../src/invoicing/invoices.service';
import { MoneyLandingService } from '../src/ledger/money-landing';
import { YearCloseService } from '../src/ledger/year-close';
import { CouponsService } from '../src/orders-setup/coupons.service';
import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import { CustomerMoneyService } from '../src/reports/customer-money.service';
import { OrderShipsFromService } from '../src/routing/order-ships-from.service';
import { ShopCheckoutService } from '../src/shop-checkout/shop-checkout.service';
import { NoteInvoiceService } from '../src/stock-out-notes/note-invoice.service';
import { StockOutNotesService } from '../src/stock-out-notes/stock-out-notes.service';
import { WalletService } from '../src/wallet/wallet.service';
import { bootOn, canRun, gstin, key, owner, OWNER_ID, rs, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addPlace } from './accuracy/moving';
import { oneStore, supplierOf } from './accuracy/one-store';
import { payAsShown } from './pay-as-shown';

/**
 * Goods a coupon or promotional gift card money pays in full, on the whole API and a real replica set, from the shop's
 * bag to the parcel leaving: the tax invoice is for ₹0, its entry holds only what really moves (the goods' cost, the
 * delivery when it is paid), and without anything to move there is no entry. What reads the invoices and the books
 * afterwards finds nothing missing, the year's closing included.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/zero-invoice-replica-set.test.ts
 */
const DATABASE = 'saha_textile_zero_invoice_test';
const ACTOR = { id: OWNER_ID, name: 'Owner' } as never;
/** The saree cost ₹600 and stands in the store; the shawl cost ₹400 and stands in Barasat; the blouse is made to order. */
const PRICE = { p_saree: 2_000, p_shawl: 1_500, p_blouse: 1_200 } as const;
type Goods = keyof typeof PRICE;
const TODAY = istDay(new Date());
/** The financial year the cases fall in, whichever day they run on: the books start with it. */
const YEAR = financialYearOfDay(TODAY, 4);
const shopper = { userId: 'cus_1', sessionId: 's', audience: 'storefront', role: null, permissions: [] } as never;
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

describe.skipIf(!canRun())('goods a discount pays in full', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let store = '';
	let barasat = '';
	/** The tax invoice with nothing to post. */
	let noEntry: TaxInvoice;
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);
	const stored = async (id: string) => (await new MongoAdminOrderRepository().findById(id)) as Order;
	const onHand = async (goods: Goods, place: string) =>
		(await LocationStockModel.findById(`v_${goods}:${place}`).lean<{ onHand: number }>())?.onHand;

	/** What the shop charges for a delivery within India. */
	const delivery = async (domestic: number, revision: number) =>
		new MongoShippingRuleRepository().saveSettings(
			ShippingSettings.parse({
				domestic: { kind: 'ruleSet', ruleSetId: 'premade-add-per-unit' },
				international: { kind: 'ruleSet', ruleSetId: 'premade-add-per-unit' },
				defaultCharges: { domestic, internationalFirst: 2_000, internationalFurther: 900 },
				revision: revision + 1,
			}),
			revision,
		);

	beforeAll(async () => {
		// The browser tests' small country files, which hold the State used here: without them the API reads the bucket's.
		process.env.GEO_DATA_DIR = resolve(__dirname, '../../../e2e/fixtures/geo');
		app = await bootOn(DATABASE);
		for (const step of ['0008', '0013']) await DATA_MIGRATIONS.find((row) => row.id.startsWith(step))?.up();
		const shop = await oneStore(app, YEAR.from);
		store = shop.storeId;
		barasat = await addPlace(app, 'Barasat warehouse', 'BAR');
		// Both ship what the website sells, so an order can go from two places.
		await LocationModel.updateMany({}, { $set: { shipsOnline: true } });
		await at(MoneyLandingService).save(
			MoneyLandingWrite.parse({ receivedByBank: shop.bankId, expectedUpdatedAt: null }),
			OWNER_ID,
		);
		await at(CompanyService).saveFeatures({ tax_invoices: true }, OWNER_ID, true, null);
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
		for (const [id, priceINR] of Object.entries(PRICE)) {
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
					...(id === 'p_blouse' ? { madeToOrder: true, estimatedDeliveryText: { en: '3 weeks' } } : {}),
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
					stock: { tracked: true, quantity: 0, held: 0 },
				}),
			);
		}
		await at(OpeningStockService).post(
			[{ row: 1, sku: 'SKU-p_saree', quantity: 20, unitCostINR: 600, receivedOn: null, note: '' }],
			`opening-${key()}`,
			OWNER_ID,
		);
		const supplier = await supplierOf(app, 'Phulia Weavers', {
			kind: 'regular',
			gstin: gstin('19', 'AAACP1234A'),
			pan: 'AAACP1234A',
		});
		await buy(app, {
			supplierId: supplier.id,
			locationId: barasat,
			number: 'PW-1',
			date: TODAY,
			lines: [{ variantId: 'v_p_shawl', quantity: 20, unitPriceINR: 400 }],
		});
		await delivery(0, 0);
		await CustomerModel.create({
			_id: 'cus_1',
			email: 'amelia@example.test',
			displayName: 'Amelia Shaw',
			status: 'active',
		} as never);
		await at(CouponsService).create(
			CouponWrite.parse({
				code: 'ALLOFIT',
				title: 'The whole price',
				kind: 'percentOff',
				value: 100,
				usesPerCustomer: null,
			}),
			OWNER_ID,
		);
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		if (app) await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	/** Bought on the shop, from the bag to Pay, with nothing left for a gateway. */
	const bought = async (goods: Goods[], pay: Partial<CheckoutRequest>): Promise<Order> => {
		for (const productId of goods)
			await at(CartLinesService).add({ productId, variationId: null, quantity: 1, addons: [] } as never, {
				principal: shopper,
			});
		const paid = await payAsShown(
			at(ShopCheckoutService),
			{
				...CheckoutRequest.parse({
					buyer: { kind: 'personal' },
					delivery: { kind: 'new', address, saveAs: null },
					billing: null,
					currency: 'INR',
					...pay,
				}),
				idempotencyKey: key(),
			} as never,
			shopper,
			'en',
		);
		expect(paid.handoff.kind).toBe('none');
		const order = await stored(paid.orderId);
		expect(order.status).toBe('placed');
		return order;
	};
	/** A promotional card on the customer's account, usable for the next half year. */
	const promotional = (amountINR: number) =>
		at(GiftCardsService).issuePromotional(
			PromotionalGiftCardWrite.parse({
				amountINR,
				reason: 'Puja present',
				customerId: 'cus_1',
				expiresOn: addDays(TODAY, 180),
			}),
			ACTOR,
		);

	/** Each place checks its pieces and makes its tax invoice; then each place's parcel leaves. */
	const leaves = async ({ id }: Order): Promise<TaxInvoice[]> => {
		const notes = await at(StockOutNotesService).list(id, owner);
		for (const note of notes) {
			let { revision } = note;
			for (const row of note.rows)
				({ revision } = await at(StockOutNotesService).check(
					id,
					note.id,
					row.rowId,
					StockOutRowWrite.parse({ check: 'good', revision }),
					owner,
				));
			await at(NoteInvoiceService).invoice(id, note.id, { revision, moneyLeft: 'hold' }, owner);
		}
		for (const [index, note] of notes.entries()) {
			const shipped = {
				courierName: 'Blue Dart',
				trackingNumber: `BD-${index + 1}`,
				shippedOn: TODAY,
				lineIds: note.rows.map((row) => row.lineId),
			};
			const { revision } = await stored(id);
			if (index) await at(AdminOrdersService).addParcel(id, ParcelWrite.parse({ shipped, revision }), ACTOR);
			else
				await at(AdminOrdersService).changeStatusFromMenu(
					id,
					StatusChangeWrite.parse({ to: 'shipped', shipped, revision }),
					ACTOR,
				);
		}
		expect((await stored(id)).status).toBe('shipped');
		const invoices = await at(InvoicesService).listForOrder(id);
		// Every parcel left with its own invoice.
		expect(invoices.map((invoice) => [invoice.status, !!invoice.shipmentId])).toEqual(
			notes.map(() => ['issued', true]),
		);
		return invoices;
	};
	/** An invoice's entry as its page shows it, debit positive; null without one. Its check finds nothing missing. */
	const entry = async ({ id }: TaxInvoice) => {
		const { voucherId, lines, checks } = await at(InvoicesService).accounting(id);
		expect(checks.find((check) => check.key === 'period_open')?.ok).toBe(true);
		return (
			voucherId &&
			Object.fromEntries(lines.map((line) => [line.ledgerName, (line.debitPaise - line.creditPaise) / 100]))
		);
	};
	const only = ([invoice, ...others]: TaxInvoice[]): TaxInvoice => {
		expect(others).toEqual([]);
		return invoice as TaxInvoice;
	};

	it('leaves on a coupon for the whole price: only the cost is in the entry', async () => {
		const before = (await onHand('p_saree', store)) as number;
		const order = await bought(['p_saree'], { couponCodes: ['ALLOFIT'] });
		const invoice = only(await leaves(order));
		expect(invoice).toMatchObject({ totalINR: 0, taxableINR: 0, lines: [{ totalINR: 0, ratePercent: 5 }] });
		expect(await entry(invoice)).toEqual({ 'Cost of goods sold': 600, 'Stock in hand': -600 });
		expect(await onHand('p_saree', store)).toBe(before - 1);
	});

	it('leaves without an entry when the cost of its goods is not known', async () => {
		const order = await bought(['p_blouse'], { couponCodes: ['ALLOFIT'] });
		// No stock says where a made-to-order piece goes from, so staff give its order a place.
		expect(order.shipsFromLocationId ?? null).toBeNull();
		await at(OrderShipsFromService).assign(
			order.id,
			ShipsFromWrite.parse({ locationId: store, revision: order.revision }),
			owner,
		);
		noEntry = only(await leaves(order));
		expect(noEntry).toMatchObject({ totalINR: 0, voucherId: null });
		expect(noEntry.number).toMatch(/\d+$/);
		expect(await entry(noEntry)).toBeNull();
	});

	it('leaves when promotional gift card money covers the goods, the delivery free or paid', async () => {
		await promotional(PRICE.p_saree);
		const free = only(await leaves(await bought(['p_saree'], { useGiftCards: true })));
		expect(free.totalINR).toBe(0);
		expect(await entry(free)).toEqual({ 'Cost of goods sold': 600, 'Stock in hand': -600 });

		await promotional(PRICE.p_saree);
		await at(WalletService).move(
			{
				customerId: 'cus_1',
				kind: 'refund',
				amountINR: 100,
				order: { id: 'ord_before', number: 'ST-0' },
				document: { type: 'refundVoucher', id: 'rv_1', number: null },
				by: null,
			} as never,
			new Date(),
		);
		await delivery(100, 1);
		const paid = only(await leaves(await bought(['p_saree'], { useGiftCards: true, useWallet: true })));
		await delivery(0, 2);
		expect(paid).toMatchObject({ totalINR: 100, shippingINR: 100, lines: [{ totalINR: 0 }] });
		expect(await entry(paid)).toEqual({
			'Customer advances': 100,
			Sales: -95.24,
			'Output CGST': -2.38,
			'Output SGST': -2.38,
			'Cost of goods sold': 600,
			'Stock in hand': -600,
		});
	});

	it('leaves in two parcels from two places, each with its own invoice and cost', async () => {
		const order = await bought(['p_saree', 'p_shawl'], { couponCodes: ['ALLOFIT'] });
		const invoices = await leaves(order);
		const byPlace = new Map(invoices.map((invoice) => [invoice.locationId, invoice]));
		expect([...byPlace.keys()].sort()).toEqual([store, barasat].sort());
		for (const [place, cost] of [
			[store, 600],
			[barasat, 400],
		] as const)
			expect(await entry(byPlace.get(place) as TaxInvoice)).toEqual({
				'Cost of goods sold': cost,
				'Stock in hand': -cost,
			});
	});

	it('is in the GST return by its number, and no customer’s money is left waiting for an invoice', async () => {
		const draft = await at(GstReturnsService).prepare(
			GstReturnPrepare.parse({ gstRegistrationId: 'gst_one', returnType: 'GSTR-1', month: TODAY.slice(0, 7) }),
			owner,
		);
		expect(draft.problems).toEqual([]);
		// Six invoices for outward supply, the one without an entry among them.
		expect(draft.portal).toMatchObject({
			doc_issue: {
				doc_det: expect.arrayContaining([
					expect.objectContaining({
						doc_num: 1,
						docs: [expect.objectContaining({ totnum: 6, cancel: 0, net_issue: 6 })],
					}),
				]),
			},
		});
		const { totals } = await at(CustomerMoneyService).report(owner);
		expect(totals).toMatchObject({ paidNotInvoiced: 0, held: 0 });
	});

	it('stands in a month filed and a year closed, and both read as they did before', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${addDays(YEAR.to, 20)}T06:00:00.000Z`));
		const month = TODAY.slice(0, 7);
		const filed = new MongoGstReturnRepository();
		const file = (returnType: 'GSTR-1' | 'GSTR-3B', of: string) =>
			filed.insert(
				GstReturnFiling.parse({
					gstRegistrationId: 'gst_one',
					gstin: noEntry.gstin,
					returnType,
					month: of,
					arn: `AA19${of.replace('-', '')}1234567`,
					filedOn: istDay(new Date()),
					at: new Date().toISOString(),
				}),
			);
		const { months } = financialYearSpan(YEAR.label, 4);
		for (const of of months) {
			if (of !== month) await file('GSTR-1', of);
			await file('GSTR-3B', of);
		}
		// The month's own GSTR-1: worked out, checked and approved as the accountants do, then filed.
		const returns = at(GstReturnsService);
		const asked = GstReturnPrepare.parse({ gstRegistrationId: 'gst_one', returnType: 'GSTR-1', month });
		let draft = await returns.prepare(asked, owner);
		for (const to of ['checked', 'approved'] as const)
			draft = await returns.step(draft.id, { to, version: draft.version }, owner);
		await file('GSTR-1', month);

		const years = at(YearCloseService);
		await years.stockNotCounted(YEAR.label, { locationId: null, reason: 'Counted at the start only' }, owner);
		const [bank] = (await years.view(YEAR.label)).banks;
		await years.confirmBank(YEAR.label, bank?.bankAccountId as string, { statementBalanceINR: 0 }, owner);
		const { revision } = await years.view(YEAR.label);
		const { checks } = await years.confirm(
			YEAR.label,
			{ profitChoice: null, accruals: true, suspenseNote: 'Looked into', revision },
			owner,
		);
		expect(checks.filter(({ state }) => state === 'attention').map((check) => check.key)).toEqual(['closing']);
		// Sold for ₹95.24 (the delivery) what cost ₹2,800: four sarees at ₹600 and a shawl at ₹400.
		expect(await years.postClosing(YEAR.label, owner)).toMatchObject({ profitPaise: rs(95.24 - 2_800) });
		expect((await years.close(YEAR.label, owner)).closedAt).not.toBeNull();

		// The invoice's page finds nothing missing (`entry`), and the month's return gives the same figures as filed.
		expect(await entry(noEntry)).toBeNull();
		const registration = await new MongoCompanyRepository().getRegistration('gst_one');
		const again = await returns.gstr1Between(registration as never, `${month}-01`, monthEnd(month), month);
		expect(again.portal).toEqual(draft.portal);
		expect(again.problems).toEqual([]);
	});
});
