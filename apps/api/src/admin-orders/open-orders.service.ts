import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
	AdminOrderDetail,
	OpenOrderAddLines,
	OpenOrderClose,
	OpenOrderClosePreview,
	OpenOrderRemoveLine,
	Order,
	OrderLine,
} from '@saha-textile/contracts';
import {
	canChangeLines,
	checkCredit,
	derivePaymentStatus,
	inOrderCurrency,
	istDay,
	onAccountDueDate,
	orderBalance,
	orderTotals,
	roundMoney,
	statusAfterClose,
	statusNotices,
	type BusinessRepository,
	type LedgerRepository,
	type OrderPaymentRepository,
	type OrderSettingsRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal, namesInWords } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import { adminLineConfig } from './admin-line-snapshot';
import {
	BUSINESS_REPOSITORY,
	LEDGER_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	ORDER_SETTINGS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { ShippingAdminService } from '../shipping/shipping-admin.service';
import { AdminCartService } from './admin-cart.service';
import type { CheckoutRights } from './admin-order-create.service';
import { AccountHoldService } from '../invoicing/account-hold.service';
import { AdminOrdersService, historyEntry, linesSummary, type Actor } from './admin-orders.service';
import { childLines, keepsStock, setLine } from '../orders/order-tree';
import { ReturnableAtSale } from '../orders/returnable-at-sale';
import { saleOnLine } from '../orders/sale-on-line';
import { OrderStock } from './order-stock';

/** A line with every line beneath it: a set's pieces, their free items and its extras, or a product's free items. */
function withLinesBeneath(lines: readonly OrderLine[], line: OrderLine): OrderLine[] {
	const beneath = lines.filter((row) => row.parentLineId && row.parentLineId === line.lineId);
	return [line, ...beneath.flatMap((row) => withLinesBeneath(lines, row))];
}

/**
 * Open orders (owner message 18; brief oo01–oo08; K10): a buyer collects pieces over weeks and takes
 * them in one shipment. Pieces are kept from the moment they are added and go back on sale the
 * moment they are removed; the balance stays in rupees; payments come in as they come. Closing
 * stops adding, prices the shipping for one parcel, and either waits for the rest (request it online
 * or record it later) or, for a business, puts it on its account.
 *
 * What each line, the delivery and the order come to in the order's own currency is worked out from those rupees at the
 * rate and mark-up the order was opened at (`inOrderCurrency`), never at the rate of the day (owner, 25 Dec 2026), and
 * the order's totals follow its lines (`orderTotals`), so an order collected over weeks reads as one placed at once.
 */
@Injectable()
export class OpenOrdersService {
	constructor(
		private readonly orders: AdminOrdersService,
		private readonly cart: AdminCartService,
		private readonly shipping: ShippingAdminService,
		private readonly stock: OrderStock,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly payments: OrderPaymentRepository,
		@Inject(ORDER_SETTINGS_REPOSITORY) private readonly settings: OrderSettingsRepository,
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: BusinessRepository,
		@Inject(LEDGER_REPOSITORY) private readonly ledgers: LedgerRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		/** Whether each line can be returned, as on the day of the sale. Always wired: a missing provider stops the start. */
		@Inject(ReturnableAtSale)
		private readonly returnable: Pick<ReturnableAtSale, 'onLines'> | null = null,
		/** What an order put on account writes on its business's account. Always wired: a missing provider stops the start. */
		@Inject(AccountHoldService)
		private readonly accountHold: Pick<AccountHoldService, 'goesOnAccount' | 'creditInTurn'> | null = null,
	) {}

	private async openOrder(id: string): Promise<Order> {
		const order = await this.orders.get(id);
		const refusal = canChangeLines(order.status, (await this.settings.get()).openOrders.enabled);
		if (refusal)
			throw new ConflictException(
				codedRefusal(
					refusal === 'notOpen' ? 'order_not_open' : 'open_orders_off',
					'This order is not open',
					'id',
				),
			);
		return order;
	}

	async addLines(
		id: string,
		input: OpenOrderAddLines,
		actor: Actor,
		rights: CheckoutRights,
		now = new Date(),
	): Promise<AdminOrderDetail> {
		const order = await this.openOrder(id);
		const buyer =
			order.buyer?.kind === 'business' && order.buyer.businessId
				? { kind: 'business' as const, businessId: order.buyer.businessId }
				: order.buyer?.customerId
					? { kind: 'person' as const, customerId: order.buyer.customerId }
					: null;
		// K10: an open order's balance stays in rupees, whatever currency a later request uses. So a piece is priced in
		// rupees, and what it comes to in the order's own currency is worked out at the order's own rate.
		const view = await this.cart.price({ buyer, currency: 'INR', lines: input.lines }, now);
		const problems = view.lines.filter((line) => line.problem && line.problem !== 'limited');
		if (problems.length) {
			throw new ConflictException(
				codedRefusal('cart_problems', 'Some lines cannot be added as they are', 'lines', {
					skus: namesInWords(problems.map((line) => line.sku)),
				}),
			);
		}
		if (
			!rights.belowCost &&
			view.lines.some((line) => line.zonePrice?.kind === 'priced' && line.zonePrice.belowCost)
		) {
			throw new ForbiddenException(codedRefusal('zone_price_below_cost', 'A zone price is below cost', 'lines'));
		}
		const at = now.toISOString();
		const convert = inOrderCurrency(order);
		const sold: OrderLine[] = view.lines.flatMap((line) => {
			const own: OrderLine = {
				lineId: line.lineId,
				productId: line.productId,
				variationId: line.variationId,
				title: { en: line.title },
				sku: line.sku,
				quantity: line.quantity,
				...adminLineConfig(line),
				imageAssetId: line.imageAssetId ?? null,
				imageUrl: line.imageUrl,
				unitPriceINR: line.unitPriceINR,
				unitPricePaid: convert(line.unitPriceINR),
				lineTotalINR: line.lineTotalINR,
				lineTotalPaid: convert(line.lineTotalINR),
				pricing: {
					...saleOnLine(
						line.sale,
						line.zonePrice?.kind === 'priced' ? line.zonePrice.retailUnitPriceINR : line.unitPriceINR,
					),
					mrpUnitINR: line.mrpINR !== null && line.mrpINR > line.unitPriceINR ? line.mrpINR : null,
					zoneRule:
						line.zonePrice?.kind === 'priced' && line.zonePrice.rule.tier !== 'retail'
							? line.zonePrice.rule
							: null,
					discounted: line.mrpINR !== null && line.unitPriceINR < line.mrpINR,
					addOnsZonePriced: line.addOnsZonePriced,
				},
				couponINR: 0,
				categoryIds: [],
				held: false,
				addedAt: at,
				addedBy: actor.id,
				role: 'product',
				parentLineId: null,
				set: null,
			};
			// A set joins as its own line with its pieces, free items and extras beneath it (bundle builder brief E09).
			const tree = {
				id: line.lineId,
				productId: line.productId,
				variationId: line.variationId,
				quantity: line.quantity,
				soldBy: line.soldBy,
				unitPriceINR: line.unitPriceINR,
				sale: line.sale,
				mrpINR: line.mrpINR,
				setHeading: line.setHeading,
				children: line.children,
			};
			const children = childLines(tree, own, convert, 0, at).map((row) => ({
				...row,
				addedBy: actor.id,
			}));
			return [...setLine(own, tree), ...children];
		});
		const added = (await this.returnable?.onLines(sold)) ?? sold;
		const joined = async (context: TransactionContext) => {
			// Read again here, so its lines, and the totals worked out from them, are the order as it stands now.
			const current = await this.openOrder(id);
			// Part 7 (§8, 8.3): kept where the order ships from, only while that location holds them free.
			await this.stock.reserve(current, added, actor.id, context, at, { guardLocation: true });
			const withLines: Order = {
				...current,
				lines: [...current.lines, ...added.map((line) => ({ ...line, held: keepsStock(line) }))],
			};
			await this.orders.settle(withLines, input.revision, actor, at, context, {
				kind: 'lineAdded',
				detail: {
					lines: added.length,
					skus: added.map((line) => line.sku).join(','),
					items: linesSummary(added),
				},
			});
		};
		await addingOnce(this.transactions, 'openOrderLines', joined, () => ({ id }));
		return this.orders.detail(id, now);
	}

	async removeLine(
		id: string,
		input: OpenOrderRemoveLine,
		actor: Actor,
		now = new Date(),
	): Promise<AdminOrderDetail> {
		const at = now.toISOString();
		await this.transactions.withTransaction(async (context) => {
			// Read here, so the lines left, and the totals worked out from them, are the order as it stands now.
			const order = await this.openOrder(id);
			const line = order.lines.find((row) => row.lineId === input.lineId);
			if (!line)
				throw new NotFoundException(codedRefusal('line_missing', 'That line is not on the order', 'lineId'));
			// A set goes with its pieces, their free items and its extras, and a product with its free items.
			const going = withLinesBeneath(order.lines, line);
			// The pieces go back on sale at once (oo06).
			await this.stock.release(order, going, actor.id, context, at);
			await this.orders.settle(
				{ ...order, lines: order.lines.filter((row) => !going.includes(row)) },
				input.revision,
				actor,
				at,
				context,
				{
					kind: 'lineRemoved',
					comment: input.reason,
					detail: {
						sku: line.sku,
						quantity: line.quantity,
						title: line.title.en,
						amountINR: roundMoney(going.reduce((sum, row) => sum + row.lineTotalINR, 0)),
					},
				},
			);
		});
		return this.orders.detail(id, now);
	}

	/** Shipping for the whole order as one parcel to its delivery address (oo08). */
	private async parcelQuote(order: Order) {
		const delivery = order.addresses?.delivery;
		if (!delivery) return { problem: 'no_addresses' as const, quote: null, delivery: null };
		const quote = await this.shipping.tryCart({
			// A set is charged by its pieces, as Create order charges it: its own line is no piece of the parcel (E09).
			lines: order.lines
				.filter((line) => line.role !== 'bundle')
				.map((line) => ({
					productId: line.productId,
					variationId: line.variationId,
					quantity: Math.min(99, line.quantity),
				})),
			delivery: {
				country: delivery.countryCode ?? delivery.country,
				state: delivery.state ?? null,
				pincode: delivery.postalCode || null,
			},
			shopper: { signedIn: true, groups: [], firstOrder: false },
		});
		if (quote.status !== 'priced' || quote.amountINR === null)
			return { problem: 'cannot_ship' as const, quote, delivery };
		return { problem: null, quote: { ...quote, amountINR: quote.amountINR }, delivery };
	}

	/** Whether the buyer is a business that can take `dueINR` on its account now (K9). */
	private async accountFor(order: Order, dueINR: number) {
		const businessId = order.buyer?.kind === 'business' ? order.buyer.businessId : null;
		const business = businessId ? await this.businesses.findById(businessId) : null;
		const customer = business?.roles.customer;
		if (!business || !customer) return null;
		const check = checkCredit({
			standing: customer.standing,
			limitINR: customer.creditLimitINR,
			outstandingINR: Math.max(0, await this.ledgers.balance(business.id, 'receivable')),
			orderINR: dueINR,
			businessAccounts: (await this.settings.get()).businessAccounts,
		});
		return { business, customer, refusal: check.refusal ?? null };
	}

	/** What closing would do (oo08): goods, one parcel's shipping, paid so far, due to close. */
	async closePreview(id: string): Promise<OpenOrderClosePreview> {
		const order = await this.openOrder(id);
		const payments = await this.payments.listByOrder(id);
		const parcel = order.lines.length ? await this.parcelQuote(order) : null;
		const shippingINR = parcel?.problem === null ? parcel.quote.amountINR : null;
		const balance = orderBalance({
			lineTotalsINR: order.lines.map((line) => line.lineTotalINR),
			couponINR: order.balance?.couponINR ?? 0,
			shippingINR: shippingINR ?? 0,
			payments,
			wholeRupees: order.wholeRupees === true,
		});
		const account = await this.accountFor(order, balance.dueINR);
		return {
			pieces: order.lines.reduce((sum, line) => sum + (line.role === 'bundle' ? 0 : line.quantity), 0),
			goodsINR: balance.goodsINR,
			shippingINR,
			zone: parcel?.problem === null ? (parcel.quote.zone ?? null) : null,
			shippingTrace:
				parcel?.problem === null
					? parcel.quote.groups
							.flatMap((group) => group.trace.map((entry) => JSON.stringify(entry)))
							.slice(0, 40)
					: [],
			shippingPieces:
				parcel?.problem === null
					? parcel.quote.lines.map((line) => ({
							lineId: line.lineId,
							units: line.units,
							discounted: line.discounted,
						}))
					: [],
			totalINR: balance.totalINR,
			...(balance.roundOffINR ? { roundOffINR: balance.roundOffINR } : {}),
			paidINR: balance.paidINR,
			dueINR: balance.dueINR,
			paidAheadINR: balance.paidAheadINR,
			toAccount: account ? { allowed: !account.refusal, reason: account.refusal } : null,
			problem: !order.lines.length ? 'nothing_to_close' : (parcel?.problem ?? null),
		};
	}

	/** Close (oo08): shipping for one parcel, then the rest by request, later, or on account. */
	async close(id: string, input: OpenOrderClose, actor: Actor, now = new Date()): Promise<AdminOrderDetail> {
		const order = await this.openOrder(id);
		if (!order.lines.length)
			throw new ConflictException(codedRefusal('nothing_to_close', 'Add pieces before closing', 'id'));
		const parcel = await this.parcelQuote(order);
		if (parcel.problem === 'no_addresses')
			throw new ConflictException(codedRefusal('no_addresses', 'This order has no delivery address', 'id'));
		if (parcel.problem === 'cannot_ship') {
			throw new ConflictException(
				codedRefusal('cannot_ship', 'The shipping for this parcel could not be worked out', 'id', {
					status: parcel.quote.status,
				}),
			);
		}
		const { quote, delivery } = parcel;
		const { businessAccounts } = await this.settings.get();
		const at = now.toISOString();
		const { before, saved } = await this.transactions.withTransaction(async (context) => {
			// The order and its payments are read again here, one after the other, and everything below is worked out from
			// them. The delivery was quoted for the order at the revision the caller names; a later one is refused by the
			// save, so a parcel is never charged for other pieces than it holds.
			const before = await this.openOrder(id);
			const payments = await this.payments.listByOrder(id);
			const balance = orderBalance({
				lineTotalsINR: before.lines.map((line) => line.lineTotalINR),
				couponINR: before.balance?.couponINR ?? 0,
				shippingINR: quote.amountINR,
				payments,
				wholeRupees: before.wholeRupees === true,
			});
			let dueOn: string | null = null;
			if (input.then === 'toAccount') {
				const account = await this.accountFor(before, balance.dueINR);
				if (!account)
					throw new ConflictException(
						codedRefusal('not_a_business', 'Only a business can take it on account', 'then'),
					);
				if (account.refusal)
					throw new ConflictException(
						codedRefusal('credit_refused', 'It cannot go on account', 'then', { reason: account.refusal }),
					);
				dueOn = onAccountDueDate(istDay(now), account.customer.creditDays);
			}
			const status = statusAfterClose(balance.dueINR, input.then);
			const next: Order = {
				...before,
				// Goods, delivery and total as Create order writes them, so it reads as an order placed in one go.
				...orderTotals(before, balance),
				balance,
				status,
				placedWith: input.then === 'toAccount' ? 'onAccount' : before.placedWith,
				onAccountDueOn: input.then === 'toAccount' ? dueOn : (before.onAccountDueOn ?? null),
				paymentStatus: derivePaymentStatus({
					balance,
					cashOnDelivery: false,
					onAccount: input.then === 'toAccount',
					activeRequest: false,
					pendingAtBank: payments.some((payment) => payment.state === 'pending'),
				}),
				shipping: {
					// In the order's own currency at its own rate, beside the rupee charge it is worked out from.
					value: inOrderCurrency(before)(quote.amountINR),
					currency: before.currency,
					chargeINR: quote.amountINR,
					zone: quote.zone,
					deliveryCountry: delivery.countryCode ?? delivery.country,
					trace: quote.groups
						.flatMap((group) => group.trace.map((entry) => JSON.stringify(entry)))
						.slice(0, 40),
					ruleSets: quote.groups.flatMap((group) =>
						group.ruleSetId && group.version
							? [{ id: group.ruleSetId, version: group.version, name: group.ruleSetName ?? '' }]
							: [],
					),
					pending: false,
					pieces: quote.lines.map((line) => ({
						lineId: line.lineId,
						units: line.units,
						discounted: line.discounted,
					})),
				},
				statusTimeline: [...before.statusTimeline, { status, at }],
				history: [
					...before.history,
					historyEntry(actor, at, 'closed', {
						from: 'open',
						to: status,
						// Closed and placed (paid up, or on account): Order confirmed goes once it is saved.
						messages: this.orders.told(before, statusNotices(before.status, status)),
						detail: { shippingINR: quote.amountINR, then: input.then },
					}),
				],
			};
			const businessId = input.then === 'toAccount' ? before.buyer?.businessId : null;
			// R1-28: the limit is asked again in the account's turn, so two orders at once never both pass on it.
			const credit = businessId
				? await this.accountHold?.creditInTurn(businessId, balance.dueINR, businessAccounts, context)
				: null;
			if (credit?.refusal)
				throw new ConflictException(
					codedRefusal('credit_refused', 'It cannot go on account', 'then', { reason: credit.refusal }),
				);
			const saved = await this.orders.updateRaw(next, input.revision, context);
			// The whole order is held and every payment it already has is given to the account (R1-02).
			if (input.then === 'toAccount')
				await this.accountHold?.goesOnAccount(saved, { dueOn, note: null }, actor.id, at, context);
			await this.orders.keepTold(before, saved, context);
			return { before, saved };
		});
		await this.orders.tell(before, saved);
		return this.orders.detail(id, now);
	}
}
