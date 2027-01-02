import { resolve } from 'node:path';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CategoryModel,
	CustomerModel,
	DATA_MIGRATIONS,
	LocationModel,
	LocationStockModel,
	MongoAdminOrderRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoShipmentRepository,
	MongoShippingRuleRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	CheckoutRequest,
	CouponWrite,
	MoneyLandingWrite,
	type Order,
	type ParcelPiece,
	ParcelStatusWrite,
	ParcelWrite,
	Product,
	ProductVariant,
	PromotionalGiftCardWrite,
	ReturnCheck,
	type ReturnOutcome,
	ReturnStart,
	ShippingSettings,
	StatusChangeWrite,
	StockOutRowWrite,
	WaitingPiecesCancelWrite,
} from '@saha-textile/contracts';
import { addDays, istDay } from '@saha-textile/core-domain';
import { expect } from 'vitest';

import { AdminOrdersService } from '../../src/admin-orders/admin-orders.service';
import { CartLinesService } from '../../src/cart/cart-lines.service';
import { CompanyService } from '../../src/company/company.service';
import { GiftCardsService } from '../../src/gift-cards/gift-cards.service';
import { MoneyLandingService } from '../../src/ledger/money-landing';
import { CouponsService } from '../../src/orders-setup/coupons.service';
import { OpeningStockService } from '../../src/purchasing/opening-stock.service';
import { RefundVouchersService } from '../../src/returns/refund-vouchers.service';
import { ReturnsService } from '../../src/returns/returns.service';
import { ShopCheckoutService } from '../../src/shop-checkout/shop-checkout.service';
import { NoteInvoiceService } from '../../src/stock-out-notes/note-invoice.service';
import { StockOutNotesService } from '../../src/stock-out-notes/stock-out-notes.service';
import { WalletService } from '../../src/wallet/wallet.service';
import { payAsShown } from '../pay-as-shown';
import { bootOn, gstin, key, owner, OWNER_ID, service } from './boot';
import { buy } from './buying';
import { addPlace } from './moving';
import { oneStore, supplierOf } from './one-store';

/** The member of staff the cases act as. */
export const ACTOR = { id: OWNER_ID, name: 'Owner' } as never;

/** One product: its price, what a piece cost, and where its 20 pieces stand; none stand anywhere for one made to order. */
export interface DiscountGoods {
	priceINR: number;
	/** Its own HSN code; a cotton saree's when left out. */
	hsnCode?: string;
	stands: { in: 'store' | 'barasat'; costINR: number } | null;
}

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

/**
 * The API for a discount shop, on a test database emptied first. It is told at its start where the country files are: the
 * browser tests' small ones, which hold the State used here. Without them it reads the bucket's.
 */
export function bootForDiscounts(database: string): Promise<NestFastifyApplication> {
	process.env.GEO_DATA_DIR = resolve(__dirname, '../../../../e2e/fixtures/geo');
	return bootOn(database);
}

/**
 * A shop whose goods are paid with a coupon (`ALLOFIT`, the whole price), promotional gift card money and the wallet, on
 * the whole API: a store and a warehouse in Barasat that both send what the website sells, a shopper at a time, and the steps an
 * order takes from the bag to its parcels. Nothing is left for a gateway, so no payment page is needed.
 */
export async function discountShop(
	app: NestFastifyApplication,
	startsOn: string,
	goods: Readonly<Record<string, DiscountGoods>>,
) {
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);
	const today = istDay(new Date());
	const stored = async (id: string) => (await new MongoAdminOrderRepository().findById(id)) as Order;
	const onHand = async (product: string, place: string) =>
		(await LocationStockModel.findById(`v_${product}:${place}`).lean<{ onHand: number }>())?.onHand;

	/** What the shop charges for a delivery within India. */
	const delivery = async (domestic: number) => {
		const revision = (await new MongoShippingRuleRepository().getSettings())?.revision ?? 0;
		await new MongoShippingRuleRepository().saveSettings(
			ShippingSettings.parse({
				domestic: { kind: 'ruleSet', ruleSetId: 'premade-add-per-unit' },
				international: { kind: 'ruleSet', ruleSetId: 'premade-add-per-unit' },
				defaultCharges: { domestic, internationalFirst: 2_000, internationalFurther: 900 },
				revision: revision + 1,
			}),
			revision,
		);
	};

	for (const step of ['0008', '0013']) await DATA_MIGRATIONS.find((row) => row.id.startsWith(step))?.up();
	const shop = await oneStore(app, startsOn);
	const barasat = await addPlace(app, 'Barasat warehouse', 'BAR');
	// Both send what the website sells, so an order can go from two places.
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
	for (const [id, { priceINR, hsnCode = '520852', stands }] of Object.entries(goods)) {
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
				hsnCode,
				...(stands ? {} : { madeToOrder: true, estimatedDeliveryText: { en: '3 weeks' } }),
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
	const standing = (place: 'store' | 'barasat') =>
		Object.entries(goods).flatMap(([id, { stands }]) => (stands?.in === place ? [{ id, ...stands }] : []));
	await at(OpeningStockService).post(
		standing('store').map(({ id, costINR }, index) => ({
			row: index + 1,
			sku: `SKU-${id}`,
			quantity: 20,
			unitCostINR: costINR,
			receivedOn: null,
			note: '',
		})),
		`opening-${key()}`,
		OWNER_ID,
	);
	const supplier = await supplierOf(app, 'Phulia Weavers', {
		kind: 'regular',
		gstin: gstin('19', 'AAACP1234A'),
		pan: 'AAACP1234A',
	});
	const inBarasat = standing('barasat').map(({ id, costINR }) => ({
		variantId: `v_${id}`,
		quantity: 20,
		unitPriceINR: costINR,
	}));
	if (inBarasat.length)
		await buy(app, {
			supplierId: supplier.id,
			locationId: barasat,
			number: 'PW-1',
			date: today,
			lines: inBarasat,
		});
	await delivery(0);
	let shoppers = 0;
	/** Who buys now. */
	let customerId = '';
	/** Another shopper buys from here on, with nothing in the wallet and no card: what one got back never pays for another. */
	const anotherShopper = async () => {
		shoppers += 1;
		customerId = `cus_${shoppers}`;
		await CustomerModel.create({
			_id: customerId,
			email: `amelia${shoppers}@example.test`,
			displayName: 'Amelia Shaw',
			status: 'active',
		} as never);
	};
	await anotherShopper();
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

	/** Bought on the shop, so many of each, from the bag to Pay, with nothing left for a gateway. */
	const bought = async (pieces: Record<string, number>, pay: Partial<CheckoutRequest>): Promise<Order> => {
		const shopper = {
			userId: customerId,
			sessionId: `ses_${customerId}`,
			audience: 'storefront',
			role: null,
			permissions: [],
		} as never;
		for (const [productId, quantity] of Object.entries(pieces))
			await at(CartLinesService).add({ productId, variationId: null, quantity, addons: [] } as never, {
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

	/** A promotional card on the customer's account, usable for so many days. */
	const promotional = (amountINR: number, days = 180) =>
		at(GiftCardsService).issuePromotional(
			PromotionalGiftCardWrite.parse({
				amountINR,
				reason: 'Puja present',
				customerId,
				expiresOn: addDays(today, days),
			}),
			ACTOR,
		);

	/** Money in the customer's wallet, from a refund of an earlier order. */
	const inWallet = (amountINR: number) =>
		at(WalletService).move(
			{
				customerId,
				kind: 'refund',
				amountINR,
				order: { id: 'ord_before', number: 'ST-0' },
				document: { type: 'refundVoucher', id: `rv_${key()}`, number: null },
				by: null,
			} as never,
			new Date(),
		);

	/** Each place checks its pieces and makes its tax invoice; only these places when named. Their lines, by place. */
	const invoiced = async (id: string, places?: readonly string[]) => {
		const notes = (await at(StockOutNotesService).list(id, owner)).filter(
			(note) => !places || places.includes(note.locationId),
		);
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
		return notes.map((note) => [...new Set(note.rows.map((row) => row.lineId))]);
	};

	/** A parcel leaves with these lines, each with every piece still waiting, or with these pieces. */
	const sent = async (id: string, holds: { lineIds: string[] } | { pieces: ParcelPiece[] }) => {
		const { revision, status } = await stored(id);
		const shipped = { courierName: 'Blue Dart', trackingNumber: `BD-${key()}`, shippedOn: today, ...holds };
		if (status === 'shipped')
			await at(AdminOrdersService).addParcel(id, ParcelWrite.parse({ shipped, revision }), ACTOR);
		else
			await at(AdminOrdersService).changeStatusFromMenu(
				id,
				StatusChangeWrite.parse({ to: 'shipped', shipped, revision }),
				ACTOR,
			);
		expect((await stored(id)).status).toBe('shipped');
	};

	/** Every parcel of the order still on its way reaches the buyer today. */
	const delivered = async (id: string) => {
		for (const parcel of await new MongoShipmentRepository().listByOrder(id))
			if (parcel.status !== 'delivered')
				await at(AdminOrdersService).moveParcel(
					id,
					parcel.id,
					ParcelStatusWrite.parse({
						to: 'delivered',
						deliveredOn: istDay(new Date()),
						revision: (await stored(id)).revision,
					}),
					ACTOR,
				);
	};

	/** Delivered pieces asked back, received and checked: their return, ready for its credit note. */
	const cameBack = async (id: string, pieces: ParcelPiece[], outcome: ReturnOutcome = 'restock') => {
		const returns = at(ReturnsService);
		const { id: returnId } = await returns.start(
			id,
			ReturnStart.parse({
				lines: pieces,
				reason: 'damaged_on_arrival',
				how: 'pickup',
				refundTo: 'original_payment',
			}),
			OWNER_ID,
		);
		await returns.step(returnId, { to: 'received' }, OWNER_ID);
		const lines = pieces.map(({ lineId }) => ({ lineId, outcome }));
		await returns.check(returnId, ReturnCheck.parse({ lines }), OWNER_ID);
		return returnId;
	};
	/** …and that credit note, issued. */
	const credited = async (returnId: string) => {
		const draft = await at(ReturnsService).fromReturn(returnId, OWNER_ID);
		return at(ReturnsService).issue(draft.id, draft.version, OWNER_ID);
	};

	/** Pieces no parcel holds yet are cancelled, after another parcel has left. */
	const cancelled = async (id: string, pieces: ParcelPiece[], revision?: number) =>
		at(RefundVouchersService).cancelWaitingPieces(
			id,
			WaitingPiecesCancelWrite.parse({
				pieces,
				cancel: { reason: 'customerAsked', note: null },
				comment: null,
				revision: revision ?? (await stored(id)).revision,
				refund: { how: 'gateway' },
			}),
			ACTOR,
		);

	return {
		anotherShopper,
		barasat,
		/** Who buys now. */
		buyer: () => customerId,
		bought,
		cameBack,
		cancelled,
		credited,
		delivered,
		delivery,
		inWallet,
		invoiced,
		onHand,
		promotional,
		sent,
		store: shop.storeId,
		stored,
		/** Every ledger with a balance, by name, as the trial balance of today has it. */
		trial: () => shop.books.trial(istDay(new Date())),
	};
}
export type DiscountShop = Awaited<ReturnType<typeof discountShop>>;
