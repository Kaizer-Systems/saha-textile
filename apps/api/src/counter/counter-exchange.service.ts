import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
} from '@nestjs/common';
import type {
	CounterBill,
	CounterExchange,
	CounterExchangeWrite,
	CounterPaymentWrite,
	CounterSale,
	Order,
} from '@saha-textile/contracts';
import {
	istDay,
	type AdminOrderRepository,
	roundMoney,
	type TaxInvoiceRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { metaOf } from '../admin-orders/admin-orders.service';
import { ADMIN_ORDER_REPOSITORY, TAX_INVOICE_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { codedRefusal } from '../common/coded-refusal';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LocationsService } from '../locations/locations.service';
import { ReturnsService } from '../returns/returns.service';
import { isSameExchange, phoneOf } from './counter-repeat';
import { CounterSalesService, buyerAddressNeeded } from './counter-sales.service';

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (value: number): number => roundMoney(value);
const refuse = (code: string) => new BadRequestException(accountsRefusal(code));

/**
 * The buyer of the first bill carries over; the address only when the first bill needed one (rule 46, by the limit in
 * force on that bill's day: `addressLimit`).
 */
function buyerOf(order: Order, addressLimit: number | null) {
	const buyer = order.buyer;
	const typed = buyerAddressNeeded(buyer?.gstin, order.totalINR, addressLimit);
	return {
		phone: phoneOf(buyer),
		name: buyer?.name && buyer.name !== 'Counter sale' ? buyer.name : '',
		address: typed ? (order.addresses?.billing?.line1 ?? '') : '',
		gstin: buyer?.gstin ?? '',
	};
}

/**
 * Exchange at the counter (accounts brief P3). What comes back is returned, checked and credited on a credit note
 * against the bill; what goes out instead is a new counter sale. The credit note is paid back in cash from the store's
 * till and the new sale is paid with that cash first, so the till's sheet shows the two lines that net to the
 * difference; a difference the buyer pays may be cash, UPI or card. All of it in one transaction.
 */
@Injectable()
export class CounterExchangeService {
	constructor(
		private readonly returns: ReturnsService,
		private readonly sales: CounterSalesService,
		private readonly reach: LocationsService,
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'findById' | 'findByNumber' | 'update'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'list'>,
	) {}

	/** A counter bill found by its order number or its tax invoice number, as printed on the roll. */
	async find(number: string, principal: AuthenticatedPrincipal | undefined): Promise<{ orderId: string }> {
		const typed = number.trim().toUpperCase();
		let orderId = (await this.orders.findByNumber(typed))?.id ?? null;
		if (!orderId) {
			const { items } = await this.invoices.list({
				from: '2000-01-01',
				to: '2999-12-31',
				search: typed,
				page: 1,
				pageSize: 5,
			});
			orderId = items.find((i) => i.number === typed)?.orderId ?? null;
		}
		return { orderId: (await this.counterOrder(orderId ?? '', principal)).id };
	}

	private async counterOrder(orderId: string, principal: AuthenticatedPrincipal | undefined): Promise<Order> {
		const order = await this.orders.findById(orderId);
		if (order?.channel !== 'counter') throw new NotFoundException(accountsRefusal('counter_sale_not_found'));
		const scope = await this.reach.scope(principal);
		if (!scope.all && !scope.ids.includes(order.shipsFromLocationId ?? ''))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		return order;
	}

	/** Rule 46: the address limit in force on the first bill's day (the order's own day; today for one with none). */
	private firstBillAddressLimit(order: Order, now: Date): Promise<number | null> {
		return this.sales.buyerAddressLimit(istDay(order.createdAt ?? now));
	}

	/** The bill as the exchange page reads it: what can still come back, at what was paid. */
	async bill(orderId: string, principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<CounterBill> {
		const order = await this.counterOrder(orderId, principal);
		const view = await this.returns.view(orderId, istDay(now));
		const buyer = buyerOf(order, await this.firstBillAddressLimit(order, now));
		return {
			orderId: order.id,
			orderNumber: order.orderNumber,
			locationId: order.shipsFromLocationId as string,
			buyerName: buyer.name,
			buyerPhone: buyer.phone,
			invoiceNumber: view.invoiceNumber,
			deliveredOn: view.deliveredOn,
			windowOpen: view.windowOpen,
			lines: view.returnable,
			salesman: order.salesman ?? null,
		};
	}

	/**
	 * The exchange this bill already holds under the key, as its first press answered; null when there is none. Read
	 * inside the exchange's transaction too, which writes it on the bill over the bill's revision: of two presses at the
	 * same moment one is made, and the other is run again by the database and finds it here.
	 */
	private async madeBefore(order: Order | null, write: CounterExchangeWrite): Promise<CounterExchange | null> {
		const made = order?.counterExchanges?.find((one) => one.key === write.requestKey);
		if (!order || !made) return null;
		if (!isSameExchange(write, made))
			throw new ConflictException(
				accountsRefusal('counter_exchange_already_made', { number: made.creditNoteNumber }),
			);
		return {
			creditNoteId: made.creditNoteId,
			creditNoteNumber: made.creditNoteNumber,
			backINR: made.backINR,
			outINR: made.outINR,
			differenceINR: made.differenceINR,
			sale: made.saleOrderId ? await this.sales.saleOf(made.saleOrderId) : null,
		};
	}

	async exchange(
		orderId: string,
		write: CounterExchangeWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<CounterExchange> {
		const order = await this.counterOrder(orderId, principal);
		const locationId = order.shipsFromLocationId as string;
		const actorId = principal?.userId ?? null;
		const addressLimit = await this.firstBillAddressLimit(order, now);
		return this.tx.withTransaction(async (context) => {
			const before = await this.madeBefore(await this.orders.findById(orderId), write);
			if (before) return before;
			const till = await this.sales.openTill(locationId);
			const entry = await this.returns.start(
				orderId,
				{
					lines: write.back.map((b) => ({ lineId: b.lineId, quantity: b.quantity })),
					reason: write.reason,
					how: 'customer_sends',
					refundTo: 'original_payment',
					buyerAsked: null,
					// A counter sale has no parcel: the sale's own window decides.
					shipmentId: null,
					note: 'Exchange at the counter',
				},
				actorId,
				now,
			);
			await this.returns.step(entry.id, { to: 'received' }, actorId, now);
			await this.returns.check(
				entry.id,
				{
					lines: write.back.map((b) => ({
						lineId: b.lineId,
						outcome: b.goes === 'stock' ? ('restock' as const) : ('damaged' as const),
						note: '',
					})),
				},
				actorId,
				now,
			);
			const draft = await this.returns.fromReturn(entry.id, actorId, now);
			const note = await this.returns.issue(draft.id, draft.version, actorId, now);
			const backINR = note.totalINR;
			// The pieces' own worth, before the note's Round off: that may also put right what the notes before it rounded.
			if (Math.abs(round2(backINR - note.roundOffINR) - write.expectedBackINR) > 1)
				throw new ConflictException(accountsRefusal('counter_price_changed'));
			const outINR = write.out.length ? write.expectedOutINR : 0;
			const differenceINR = round2(outINR - backINR);
			if (differenceINR < 0 && write.settle !== 'cash') throw refuse('counter_exchange_refund_in_cash');
			// Users and Roles round 2 (owner, 23 Dec 2026): an exchange that hands money back to the buyer is a refund
			// from the till, so it also needs Give money back. Judged here, on the figures of the note just issued, and
			// before any cash moves; the refusal undoes the whole exchange.
			if (differenceINR < 0 && !principal?.permissions.includes('refund.action'))
				throw new ForbiddenException(
					codedRefusal(
						'counter_exchange_money_back_not_allowed',
						'This exchange hands money back, which needs the Give money back permission.',
						'settle',
						{ permission: 'refund.action' },
					),
				);
			let sale: CounterSale | null = null;
			if (write.out.length) {
				// The new bill's salesman: the one picked, else the old bill's. A bill with neither is refused here as the
				// sale itself would refuse it (the cashier picks who is serving); one who no longer works at this shop
				// is refused by the sale.
				const salesmanEmployeeId = write.salesmanEmployeeId ?? order.salesman?.employeeId;
				if (!salesmanEmployeeId) throw refuse('counter_salesman_needed');
				const fromCredit = Math.min(backINR, outINR);
				const owed = round2(outINR - fromCredit);
				const payments: [CounterPaymentWrite, ...CounterPaymentWrite[]] =
					write.settle === 'cash' || owed === 0
						? [{ method: 'cash', amountINR: outINR, reference: '' }]
						: [
								{ method: 'cash', amountINR: fromCredit, reference: '' },
								{ method: write.settle, amountINR: owed, reference: write.reference },
							];
				sale = await this.sales.sell(
					{
						locationId,
						lines: write.out,
						buyer: buyerOf(order, addressLimit),
						payments,
						cashHandedINR: payments[0].amountINR,
						print: 'roll80',
						expectedTotalINR: write.expectedOutINR,
						salesmanEmployeeId,
						requestKey: write.requestKey,
					},
					principal,
					now,
					note.id,
					fromCredit,
					order.buyer ?? null,
					context,
				);
			}
			// The credit note is paid back in cash from the till, after the new sale has put its cash in: the credit note's
			// money goes round the till, so the till only has to hold what is really handed back.
			await this.returns.refund(
				note.id,
				{ how: 'by_hand', method: 'cash', ledgerId: till, reference: `CASH ${note.number}` },
				actorId,
				now,
				principal,
			);
			const done = {
				creditNoteId: note.id,
				creditNoteNumber: note.number as string,
				backINR,
				outINR,
				differenceINR,
			};
			// Read again: the credit note moved the bill's own money in this transaction.
			const bill = (await this.orders.findById(orderId)) as Order;
			const kept: Order = {
				...bill,
				counterExchanges: [
					...(bill.counterExchanges ?? []),
					{
						...done,
						key: write.requestKey,
						at: now.toISOString(),
						by: actorId,
						back: write.back,
						saleOrderId: sale?.orderId ?? null,
					},
				],
				updatedAt: now.toISOString(),
			};
			await this.orders.update(kept, bill.revision, context, metaOf(kept));
			return { ...done, sale };
		});
	}
}
