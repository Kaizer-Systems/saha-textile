import type { BusinessSetOffShare, LocationPlace, OrderPayment, PaymentVoucherAgainst } from '@saha-textile/contracts';
import {
	type BalanceComparisonPort,
	type BalanceDifference,
	type BalanceFigure,
	type BalancePage,
	offWebsiteLocations,
	paymentCameIn,
	rolesOf,
	voucherSettledINR,
} from '@saha-textile/core-domain';
import type { ClientSession, Model } from 'mongoose';

import { EmployeeModel, ExpenseBillModel } from '../models/bank.model';
import { AttributeDefinitionModel } from '../models/catalog-structure.model';
import { GiftCardEntryModel, GiftCardLotModel, GiftCardModel } from '../models/gift-card.model';
import { InventoryCostLayerModel, InventoryLedgerModel } from '../models/inventory.model';
import { JournalLineModel, LedgerModel } from '../models/ledger.model';
import { LocationStockModel } from '../models/location-stock.model';
import { LocationModel } from '../models/locations.model';
import { OrderModel } from '../models/order.model';
import { CouponModel, PaymentModel } from '../models/orders-build.model';
import { PartyOpeningModel } from '../models/party-openings.model';
import { ProductVariantModel } from '../models/product-variant.model';
import { ProductModel } from '../models/product.model';
import { type AggregateDoc, PurchaseInvoiceModel, SupplierPaymentModel } from '../models/purchasing.model';
import { RefundVoucherModel } from '../models/returns.model';
import { PaymentVoucherModel, SelfInvoiceModel } from '../models/self-invoices.model';
import { ShopEventModel } from '../models/shop-event.model';
import { CustomerWalletModel, WalletEntryModel } from '../models/wallet.model';
import { couponCountDrift } from '../release/coupon-counts';
import { REFUND_FAULT_WORDS, type RefundMoneyRow, refundMoneyFaults } from '../release/refund-money-check';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';
import { nameOfLocation } from './location.repository';

type Look = (after: string | null, limit: number, session: ClientSession) => Promise<BalancePage>;

const num = (value: unknown): number => (typeof value === 'number' ? value : 0);
const paise = (rupees: unknown): number => Math.round(num(rupees) * 100);
const rupees = (inPaise: number): string => `₹${inPaise / 100}`;

/** The three counts kept of an item's stock, by their names on the item, at a place and on a movement. */
const PARTS = [
	{ words: 'in stock', item: 'quantity', place: 'onHand', move: 'quantityDelta' },
	{ words: 'on hold', item: 'held', place: 'held', move: 'heldDelta' },
	{ words: 'reserved', item: 'reserved', place: 'reserved', move: 'reservedDelta' },
] as const;
type Counts = Record<(typeof PARTS)[number]['place'], number>;
const NONE: Counts = { onHand: 0, held: 0, reserved: 0 };
/** Where a movement that names no place stands. */
const NOWHERE = 'no place';
type KeptStock = { tracked?: boolean; quantity?: number; held?: number; reserved?: number; offWebsite?: number };
interface KeptLocation {
	_id: string;
	name: string;
	shortCode: string;
	places?: LocationPlace[];
	active: boolean;
	warehouse: boolean;
	shipsOnline: boolean;
	websiteRecount?: string;
}

/** Amounts added up by whatever they belong to. */
type Sums = Map<string, number>;
const totalOf = (sums: Sums, id: string): number => sums.get(id) ?? 0;
const addTo = (sums: Sums, id: string, amount: number): Sums => sums.set(id, totalOf(sums, id) + amount);

const differs = (name: string, what: string, keptPaise: number, by: string, addedPaise: number): BalanceDifference[] =>
	keptPaise === addedPaise ? [] : [{ name, says: `${what} ${rupees(keptPaise)}, ${by} say ${rupees(addedPaise)}` }];

const BILL_FIELDS = 'number billNumber paidINR setOffs businessSetOffs';
interface PaidBill {
	_id: string;
	number?: string | null;
	billNumber?: string | null;
	paidINR?: number;
	/** On an expense bill: what was set against the supplier's advance. */
	setOffs?: { amountINR: number }[];
	businessSetOffs?: Pick<BusinessSetOffShare, 'amountINR' | 'undone'>[];
}

const billDiffers = (bill: PaidBill, paid: Sums): BalanceDifference[] => {
	const setOff = [...(bill.setOffs ?? []), ...(bill.businessSetOffs ?? []).filter((share) => !share.undone)];
	return differs(
		`Bill ${bill.number ?? bill.billNumber ?? bill._id}`,
		'says paid',
		paise(bill.paidINR),
		'its payments',
		totalOf(paid, bill._id) + setOff.reduce((sum, { amountINR }) => sum + paise(amountINR), 0),
	);
};

/**
 * Kept figures read beside the entries they are added up from (`BalanceComparisonPort`). Each page is one transaction that
 * only reads, so both sides are from one moment: a sale going on while it runs is never taken for a difference.
 */
export class MongoBalanceComparison implements BalanceComparisonPort {
	private readonly transactions = new MongoTransactionManager();

	private readonly looks: Record<Exclude<BalanceFigure, 'coupon' | 'refund'>, Look> = {
		stock: (after, limit, session) => this.stock(after, limit, session),
		wallet: (after, limit, session) => this.wallets(after, limit, session),
		gift_card: (after, limit, session) => this.giftCards(after, limit, session),
		order: (after, limit, session) => this.orders(after, limit, session),
		purchase_bill: (after, limit, session) => this.purchaseBills(after, limit, session),
		expense_bill: (after, limit, session) =>
			this.billsPaidByVoucher(ExpenseBillModel, 'expenseBill', after, limit, session),
		self_invoice: (after, limit, session) =>
			this.billsPaidByVoucher(SelfInvoiceModel, 'selfInvoice', after, limit, session),
		opening_bill: (after, limit, session) =>
			// An advance brought in from the old books is an opening too, and no bill.
			this.billsPaidByVoucher(PartyOpeningModel, 'openingBill', after, limit, session, { kind: 'bill' }),
		staff_advance: (_after, _limit, session) => this.staffAdvances(session),
		launch: (_after, _limit, session) => this.launches(session),
		option_value: (after, _limit, session) => this.optionValues(after, session),
	};

	page(figure: BalanceFigure, after: string | null, limit: number): Promise<BalancePage> {
		if (figure === 'coupon') return this.coupons();
		if (figure === 'refund') return this.refunds();
		return this.transactions.withTransaction((context) =>
			this.looks[figure](after, limit, sessionFrom(context) as ClientSession),
		);
	}

	/** The next rows of a collection, by their ids, with these fields of theirs; of these only, when `among` says so. */
	private async next<T extends { _id: string }>(
		model: Model<AggregateDoc>,
		fields: string,
		after: string | null,
		limit: number,
		session: ClientSession,
		among: Record<string, unknown> = {},
	): Promise<{ rows: T[]; ids: string[]; next: string | null }> {
		const rows = await model
			.find(after === null ? among : { ...among, _id: { $gt: after } })
			.select(fields)
			.sort({ _id: 1 })
			.limit(limit)
			.session(session)
			.lean<T[]>()
			.exec();
		const last = rows.at(-1);
		return { rows, ids: rows.map((row) => row._id), next: last && rows.length === limit ? last._id : null };
	}

	/**
	 * An item's counts with those of its places, each place with its movements, the pieces in stock with those that have
	 * a cost (an item whose stock isn't kept has none), and the pieces kept off the website with the free ones at the
	 * places that don't sell there.
	 */
	private async stock(after: string | null, limit: number, session: ClientSession): Promise<BalancePage> {
		const { rows, ids, next } = await this.next<{ _id: string; sku: string; stock?: KeptStock }>(
			ProductVariantModel as unknown as Model<AggregateDoc>,
			'sku stock',
			after,
			limit,
			session,
		);
		const these = { variantId: { $in: ids } };
		const sumOf = (field: string) => ({ $sum: { $ifNull: [`$${field}`, 0] } });
		const places = await LocationStockModel.find(these)
			.select('variantId locationId onHand held reserved')
			.session(session)
			.lean<(Partial<Counts> & { variantId: string; locationId: string })[]>()
			.exec();
		const moves = await InventoryLedgerModel.aggregate<Counts & { _id: { variantId: string; at: string } }>([
			{ $match: these },
			{
				$group: {
					_id: { variantId: '$variantId', at: { $ifNull: ['$locationId', NOWHERE] } },
					...Object.fromEntries(PARTS.map(({ place, move }) => [place, sumOf(move)])),
				},
			},
		])
			.session(session)
			.exec();
		const layers = await InventoryCostLayerModel.aggregate<{ _id: string; left: number }>([
			{ $match: these },
			{ $group: { _id: '$variantId', left: sumOf('quantityRemaining') } },
		])
			.session(session)
			.exec();
		const locations = await LocationModel.find({})
			.select('name shortCode places active warehouse shipsOnline websiteRecount')
			.session(session)
			.lean<KeptLocation[]>()
			.exec();

		const costed = new Map(layers.map((layer) => [layer._id, layer.left]));
		const placed = new Map<string, Map<string, { there: Counts; moved: Counts }>>();
		const placesOf = (variantId: string) => {
			const found = placed.get(variantId) ?? new Map<string, { there: Counts; moved: Counts }>();
			placed.set(variantId, found);
			return found;
		};
		for (const { variantId, locationId, onHand = 0, held = 0, reserved = 0 } of places)
			placesOf(variantId).set(locationId, { there: { onHand, held, reserved }, moved: NONE });
		for (const { _id, onHand, held, reserved } of moves) {
			const at = placesOf(_id.variantId);
			at.set(_id.at, { there: at.get(_id.at)?.there ?? NONE, moved: { onHand, held, reserved } });
		}
		const names = new Map(locations.map((location) => [location._id, nameOfLocation(location)]));
		const off = new Set(offWebsiteLocations(locations.map((location) => ({ id: location._id, ...location }))));
		// A place that began or stopped selling on the website a moment ago: its pieces are being counted again.
		const recounting = locations.some((location) => location.websiteRecount);

		const differences = rows.flatMap(({ _id, sku, stock }) => {
			const at = [...placesOf(_id)];
			const quantity = num(stock?.quantity);
			const withCost = costed.get(_id) ?? 0;
			const keptOff = num(stock?.offWebsite);
			const freeOff = at
				.filter(([locationId]) => off.has(locationId))
				.reduce((sum, [, { there }]) => sum + there.onHand - there.held - there.reserved, 0);
			return [
				...PARTS.flatMap(({ words, item, place }) => {
					const whole = num(stock?.[item]);
					const spread = at.reduce((sum, [, { there }]) => sum + there[place], 0);
					return [
						...(whole === spread
							? []
							: [{ name: sku, says: `${whole} ${words}, its places say ${spread}` }]),
						...at
							.filter(([, { there, moved }]) => there[place] !== moved[place])
							.map(([locationId, { there, moved }]) => ({
								name: `${sku} at ${names.get(locationId) ?? locationId}`,
								says: `${there[place]} ${words}, its movements say ${moved[place]}`,
							})),
					];
				}),
				...(stock?.tracked === false || quantity === withCost
					? []
					: [{ name: sku, says: `${quantity} in stock, ${withCost} with a cost` }]),
				...(recounting || keptOff === freeOff
					? []
					: [{ name: sku, says: `${keptOff} kept off the website, its places say ${freeOff}` }]),
			];
		});
		return { checked: rows.length, differences, next };
	}

	private async wallets(after: string | null, limit: number, session: ClientSession): Promise<BalancePage> {
		const { rows, ids, next } = await this.next<{ _id: string; balancePaise: number }>(
			CustomerWalletModel,
			'balancePaise',
			after,
			limit,
			session,
		);
		const entries = await WalletEntryModel.find({ customerId: { $in: ids } })
			.select('customerId amountINR')
			.session(session)
			.lean<{ customerId: string; amountINR: number }[]>()
			.exec();
		const added = new Map<string, number>();
		for (const entry of entries) addTo(added, entry.customerId, paise(entry.amountINR));
		return {
			checked: rows.length,
			differences: rows.flatMap(({ _id, balancePaise }) =>
				differs(`Wallet of ${_id}`, 'keeps', balancePaise, 'its entries', totalOf(added, _id)),
			),
			next,
		};
	}

	private async giftCards(after: string | null, limit: number, session: ClientSession): Promise<BalancePage> {
		const { rows, ids, next } = await this.next<{ _id: string; last4: string; leftPaise?: number }>(
			GiftCardModel,
			'last4 leftPaise',
			after,
			limit,
			session,
		);
		const totals = async (model: Model<AggregateDoc>, field: string) => {
			const found = await model
				.aggregate<{ _id: string; total: number }>([
					{ $match: { cardId: { $in: ids } } },
					{ $group: { _id: '$cardId', total: { $sum: `$${field}` } } },
				])
				.session(session)
				.exec();
			const sums = new Map<string, number>();
			for (const { _id, total } of found) addTo(sums, _id, total);
			return sums;
		};
		const lots = await totals(GiftCardLotModel, 'leftPaise');
		const entries = await totals(GiftCardEntryModel, 'amountPaise');
		return {
			checked: rows.length,
			differences: rows.flatMap(({ _id, last4, leftPaise }) => {
				const name = `Gift card ending ${last4} (${_id})`;
				return [
					...differs(name, 'keeps', num(leftPaise), 'its lots', totalOf(lots, _id)),
					...differs(name, 'has lots of', totalOf(lots, _id), 'its entries', totalOf(entries, _id)),
				];
			}),
			next,
		};
	}

	/** What an order says was paid: the payments on it that came in, sent back since or not. */
	private async orders(after: string | null, limit: number, session: ClientSession): Promise<BalancePage> {
		const { rows, ids, next } = await this.next<{
			_id: string;
			orderNumber?: string | null;
			balance: { paidINR: number };
		}>(
			OrderModel as unknown as Model<AggregateDoc>,
			'orderNumber balance.paidINR',
			after,
			limit,
			session,
			// Orders from before a summary was kept have none to compare.
			{ balance: { $ne: null } },
		);
		const payments = await PaymentModel.find({ orderId: { $in: ids } })
			.select('orderId amountINR state')
			.session(session)
			.lean<Pick<OrderPayment, 'orderId' | 'amountINR' | 'state'>[]>()
			.exec();
		const paid = new Map<string, number>();
		for (const { orderId, amountINR, state } of payments)
			if (paymentCameIn(state)) addTo(paid, orderId, paise(amountINR));
		return {
			checked: rows.length,
			differences: rows.flatMap(({ _id, orderNumber, balance }) =>
				differs(
					`Order ${orderNumber ?? _id}`,
					'says paid',
					paise(balance.paidINR),
					'its payments',
					totalOf(paid, _id),
				),
			),
			next,
		};
	}

	/** Purchase bills: the payments recorded on them that stand, and what was set off against them. */
	private async purchaseBills(after: string | null, limit: number, session: ClientSession): Promise<BalancePage> {
		const { rows, ids, next } = await this.next<PaidBill>(PurchaseInvoiceModel, BILL_FIELDS, after, limit, session);
		const payments = await SupplierPaymentModel.find({ purchaseEntryId: { $in: ids }, reversedAt: null })
			.select('purchaseEntryId amountINR tdsINR')
			.session(session)
			.lean<{ purchaseEntryId: string; amountINR: number; tdsINR?: number }[]>()
			.exec();
		const paid = new Map<string, number>();
		for (const { purchaseEntryId, amountINR, tdsINR } of payments)
			addTo(paid, purchaseEntryId, paise(amountINR) + paise(tdsINR));
		return { checked: rows.length, differences: rows.flatMap((bill) => billDiffers(bill, paid)), next };
	}

	/** The bills a payment voucher pays: the vouchers against them that stand, and what was set off against them. */
	private async billsPaidByVoucher(
		model: Model<AggregateDoc>,
		kind: PaymentVoucherAgainst['kind'],
		after: string | null,
		limit: number,
		session: ClientSession,
		among?: Record<string, unknown>,
	): Promise<BalancePage> {
		const { rows, ids, next } = await this.next<PaidBill>(model, BILL_FIELDS, after, limit, session, among);
		const vouchers = await PaymentVoucherModel.find({
			'against.kind': kind,
			'against.id': { $in: ids },
			status: { $ne: 'cancelled' },
		})
			.select('against.id amountINR tdsINR exchangeINR')
			.session(session)
			.lean<{ against: { id: string }; amountINR: number; tdsINR?: number; exchangeINR?: number }[]>()
			.exec();
		const paid = new Map<string, number>();
		for (const { against, tdsINR = 0, ...voucher } of vouchers)
			addTo(paid, against.id, paise(voucherSettledINR({ ...voucher, tdsINR })));
		return { checked: rows.length, differences: rows.flatMap((bill) => billDiffers(bill, paid)), next };
	}

	/** Read as the release reads them: every coupon in one transaction. */
	private async coupons(): Promise<BalancePage> {
		const drift = await couponCountDrift();
		return {
			checked: await CouponModel.countDocuments({}).exec(),
			differences: drift.map(({ code, stored, rows }) => ({
				name: `Coupon ${code}`,
				says: `used ${stored} times, ${rows} orders used it`,
			})),
			next: null,
		};
	}

	/**
	 * Read as the release reads them, one collection after another: a refund being given at that moment can look like a
	 * fault. One that is still there at a second look is named.
	 */
	private async refunds(): Promise<BalancePage> {
		const key = (row: RefundMoneyRow) => JSON.stringify(row);
		const first = await refundMoneyFaults();
		const again = new Set(first.length ? (await refundMoneyFaults()).map(key) : []);
		return {
			checked: await RefundVoucherModel.countDocuments({}).exec(),
			differences: first
				.filter((row) => again.has(key(row)))
				.map(({ orderId, orderNumber, fault, paidINR, refundedINR }) => ({
					name: `Order ${orderNumber ?? orderId}`,
					says: `${REFUND_FAULT_WORDS[fault]} (paid ₹${paidINR}, refunded ₹${refundedINR})`,
				})),
			next: null,
		};
	}

	/** What everyone together still owes of advances, with the ledger the books keep them on. */
	private async staffAdvances(session: ClientSession): Promise<BalancePage> {
		const ledgers = await LedgerModel.find({})
			.select('roles systemKey')
			.session(session)
			.lean<{ _id: string; roles?: string[]; systemKey: string | null }[]>()
			.exec();
		const kept = ledgers.filter((ledger) => rolesOf(ledger).includes('staff_advance')).map((ledger) => ledger._id);
		// The books have not been set up yet: there is nothing to compare with.
		if (!kept.length) return { checked: 0, differences: [], next: null };
		const employees = await EmployeeModel.find({ advanceDueINR: { $ne: 0 } })
			.select('advanceDueINR')
			.session(session)
			.lean<{ advanceDueINR?: number }[]>()
			.exec();
		const entries = await JournalLineModel.aggregate<{ debit: number; credit: number }>([
			{ $match: { ledgerId: { $in: kept } } },
			{ $group: { _id: null, debit: { $sum: '$debitPaise' }, credit: { $sum: '$creditPaise' } } },
		])
			.session(session)
			.exec();
		const owed = employees.reduce((sum, { advanceDueINR }) => sum + paise(advanceDueINR), 0);
		const inBooks = entries.reduce((sum, { debit, credit }) => sum + debit - credit, 0);
		return {
			checked: employees.length,
			differences: differs('Staff advances', 'employees owe', owed, 'the books', inBooks),
			next: null,
		};
	}

	/** Started before a launch kept its list, and stopped before its report: which products went live is nowhere. */
	private async launches(session: ClientSession): Promise<BalancePage> {
		const live = await ShopEventModel.find({ type: 'launch', status: 'live' })
			.select('name launchList launchReport')
			.sort({ _id: 1 })
			.session(session)
			.lean<{ name: string; launchList?: unknown; launchReport?: unknown }[]>()
			.exec();
		return {
			checked: live.length,
			differences: live
				.filter(({ launchList, launchReport }) => !launchList && !launchReport)
				.map(({ name }) => ({
					name: `Launch ${name}`,
					says: 'started without a list of its products and has no report: look whether they are live',
				})),
			next: null,
		};
	}

	/**
	 * Products that offer a value their attribute no longer has, or an attribute that is gone: one attribute a page, by
	 * its code, then every code that stands nowhere. A discontinued product is left as it ended.
	 */
	private async optionValues(after: string | null, session: ClientSession): Promise<BalancePage> {
		const attributes = await AttributeDefinitionModel.find({})
			.select('code label terms.code')
			.sort({ code: 1 })
			.session(session)
			.lean<{ code: string; label: { en?: string }; terms: { code: string }[] }[]>()
			.exec();
		const at = after === null ? 0 : attributes.findIndex(({ code }) => code > after);
		const attribute = at < 0 ? undefined : attributes[at];
		const standing = { status: { $ne: 'discontinued' as const } };
		const offering = (wrong: Record<string, unknown>) =>
			ProductModel.find({ ...standing, optionGroups: { $elemMatch: wrong } })
				.select('sku optionGroups.attributeCode optionGroups.terms.code')
				.sort({ _id: 1 })
				.session(session)
				.lean<{ sku: string; optionGroups: { attributeCode: string; terms: { code: string }[] }[] }[]>()
				.exec();
		if (!attribute) {
			const codes = attributes.map(({ code }) => code);
			const lost = await offering({ attributeCode: { $nin: codes } });
			return {
				checked: 0,
				differences: lost.map(({ sku, optionGroups }) => ({
					name: sku,
					says: `offers ${optionGroups
						.map((group) => group.attributeCode)
						.filter((code) => !codes.includes(code))
						.join(', ')}, which is no attribute any more`,
				})),
				next: null,
			};
		}
		const { code, label } = attribute;
		const values = attribute.terms.map((term) => term.code);
		const wrong = await offering({ attributeCode: code, terms: { $elemMatch: { code: { $nin: values } } } });
		return {
			checked: await ProductModel.countDocuments({ ...standing, 'optionGroups.attributeCode': code })
				.session(session)
				.exec(),
			differences: wrong.map(({ sku, optionGroups }) => ({
				name: sku,
				says: `offers ${optionGroups
					.filter((group) => group.attributeCode === code)
					.flatMap((group) => group.terms.map((term) => term.code))
					.filter((value) => !values.includes(value))
					.join(', ')}, which “${label.en ?? code}” no longer has`,
			})),
			next: code,
		};
	}
}
