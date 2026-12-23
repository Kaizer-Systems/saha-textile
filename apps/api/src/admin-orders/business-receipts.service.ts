import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import {
	TdsReceivable,
	type BusinessOpenOrder,
	type BusinessReceiptWrite,
	type LedgerEntry,
} from '@saha-textile/contracts';
import {
	allocateReceipt,
	checkReceiptSplit,
	type AdminOrderRepository,
	roundMoney,
	type TdsRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { ADMIN_ORDER_REPOSITORY, TDS_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { BooksPostingService } from '../ledger/books-posting';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service';
import { BusinessesService } from '../orders-setup/businesses.service';
import { AdminOrdersService, type Actor } from './admin-orders.service';
import { OrderNoticesService } from './order-notices.service';

/**
 * Recording a receipt on a business's customer account (brief bz06): it settles the oldest open
 * orders first unless staff split it by hand, and the receipt, its RC number and every order's share
 * are written in one transaction. What is left over stays on the account.
 */
@Injectable()
export class BusinessReceiptsService {
	constructor(
		private readonly businesses: BusinessesService,
		private readonly orders: AdminOrdersService,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orderRepo: AdminOrderRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		private readonly books: BooksPostingService,
		@Optional() @Inject(OrderNoticesService) private readonly notices: OrderNoticesService | null = null,
		/** Brief 26 revision 9 (F4): the method and instrument picked on the receipt. */
		@Optional()
		@Inject(PaymentMethodsService)
		private readonly paymentMethods: Pick<PaymentMethodsService, 'resolve' | 'markUsed' | 'placeOf'> | null = null,
		/** Revision 10, H7: TDS the customer deducted, kept for Accounts › TDS › Deducted from us. */
		@Optional()
		@Inject(TDS_REPOSITORY)
		private readonly tds: Pick<TdsRepository, 'insertReceivable'> | null = null,
	) {}

	/** The business's orders on account that still owe money, oldest first (the "Settles" table). */
	async openOrders(businessId: string): Promise<BusinessOpenOrder[]> {
		await this.businesses.get(businessId);
		return (await this.orderRepo.listOpenOnAccount(businessId)).map((row) => ({
			orderId: row.orderId,
			orderNumber: row.orderNumber,
			placedAt: row.placedAt,
			dueOn: row.dueOn,
			dueINR: row.dueINR,
		}));
	}

	async record(businessId: string, input: BusinessReceiptWrite, actor: Actor): Promise<LedgerEntry> {
		const open = await this.orderRepo.listOpenOnAccount(businessId);
		// Revision 10, H7: TDS the customer deducted settles their orders with the amount received.
		const settles = roundMoney(input.amountINR + (input.tdsDeducted?.amountINR ?? 0));
		const allocations = input.allocations.length ? input.allocations : allocateReceipt(open, settles).allocations;
		const refusal = checkReceiptSplit(open, allocations, settles);
		if (refusal) {
			throw new BadRequestException(
				codedRefusal(`receipt_${refusal}`, 'That split does not fit the open orders', 'allocations'),
			);
		}
		// Revision 9 (F4): a method picked from Settings › Payment methods is checked there (a cheque is a transfer's
		// kind); a card machine's receipt needs one, since the fixed list has no machine.
		// Revision 11 (Q-b): the list follows where the receipt was taken (the person's store, or the one they picked).
		const methods = input.methodId ? this.paymentMethods : null;
		const place = methods ? await methods.placeOf(actor.id, input.placeLocationId) : null;
		const picked = methods
			? {
					methods,
					pick: await methods.resolve(
						'businessReceipt',
						place?.locationId ?? undefined,
						input.method === 'cheque' ? 'bankTransfer' : input.method,
						input.methodId,
						input.instrumentId,
					),
				}
			: null;
		if (!picked && input.method === 'card')
			throw new BadRequestException(
				codedRefusal('receipt_card_needs_machine', 'Choose the card machine it was taken on', 'method'),
			);
		const business = await this.businesses.get(businessId);
		const entry = await this.transactions.withTransaction(async (context) => {
			const entry = await this.businesses.recordReceipt(businessId, input, actor.id, context);
			// The money in the books, in this same transaction (Postings and Convert brief P1).
			await this.books.businessReceipt(
				{ id: entry.documentId, number: entry.documentNumber, businessName: business.legalName },
				picked ? { ...input, methodId: picked.pick.methodId, instrumentId: picked.pick.instrumentId } : input,
				context,
				actor.id,
				// In a month shut for receipts the books offer the first open day; taken once it is sent back.
				{ mayPostWhenClosed: actor.mayPostWhenClosed, bookOn: input.bookOn },
			);
			if (picked) await picked.methods.markUsed([picked.pick.methodId, picked.pick.instrumentId], context);
			if (input.tdsDeducted && this.tds)
				await this.tds.insertReceivable(
					TdsReceivable.parse({
						id: `tdsr_${randomUUID()}`,
						date: input.receivedOn,
						businessId,
						partyName: business.legalName,
						section: input.tdsDeducted.section,
						amountINR: input.tdsDeducted.amountINR,
						receiptId: entry.documentId,
						receiptNumber: entry.documentNumber ?? '',
						createdAt: new Date().toISOString(),
						createdBy: actor.id,
					}),
					context,
				);
			for (const share of allocations) {
				await this.orders.settleFromReceipt(
					share.orderId,
					{
						amountINR: share.amountINR,
						receiptNumber: entry.documentNumber,
						reference: input.reference,
						receivedOn: input.receivedOn,
					},
					actor,
					context,
				);
			}
			return entry;
		});
		// The receipt email goes once the receipt is saved, never for one that was rolled back.
		if (this.notices) {
			const numbers = new Map(open.map((row) => [row.orderId, row.orderNumber]));
			await this.notices.sendBusinessReceipt(
				business,
				entry,
				input,
				// checkReceiptSplit took only open orders, so each share has its order's number.
				allocations.map((share) => String(numbers.get(share.orderId))),
				await this.businesses.receivableINR(businessId),
			);
		}
		return entry;
	}
}
