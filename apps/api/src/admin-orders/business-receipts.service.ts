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
	cashInShare,
	checkReceiptSplit,
	roundMoney,
	type TdsRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { CashReceiptLimit } from '../cash/cash-receipt-limit';
import { codedRefusal } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import { DateRulesService } from '../date-rules/date-rules.service';
import { TDS_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { BooksPostingService } from '../ledger/books-posting';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service';
import { BusinessesService } from '../orders-setup/businesses.service';
import { OpeningBills } from '../party-openings/opening-bills';
import { AccountMoneyService } from '../party-openings/account-money.service';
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
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		private readonly books: BooksPostingService,
		/** The papers a receipt settles, opening bills among them. */
		private readonly account: AccountMoneyService,
		private readonly openings: OpeningBills,
		@Optional() @Inject(OrderNoticesService) private readonly notices: OrderNoticesService | null = null,
		/** Brief 26 revision 9 (F4): the method and instrument picked on the receipt. */
		@Optional()
		@Inject(PaymentMethodsService)
		private readonly paymentMethods: Pick<PaymentMethodsService, 'resolve' | 'markUsed' | 'placeOf'> | null = null,
		/** Revision 10, H7: TDS the customer deducted, kept for Accounts › TDS › Deducted from us. */
		@Optional()
		@Inject(TDS_REPOSITORY)
		private readonly tds: Pick<TdsRepository, 'insertReceivable'> | null = null,
		/** A-65: the limit on cash from one person. The app always wires it: a missing provider stops the start. */
		@Inject(CashReceiptLimit)
		private readonly cashReceipts: Pick<CashReceiptLimit, 'refuseOver'> | null = null,
		/** The date rules (Part 9): which days money may be given. The app always wires them: a missing provider stops the start. */
		@Inject(DateRulesService)
		private readonly dates: Pick<DateRulesService, 'check'> | null = null,
	) {}

	/** What the business still owes, oldest first: its opening bills and orders on account (the "Settles" table). */
	async openOrders(businessId: string): Promise<BusinessOpenOrder[]> {
		await this.businesses.get(businessId);
		return this.account.papers(businessId);
	}

	/** What a receipt settles, of what is still owed: as split by hand, or the oldest first. */
	private async splitOf(businessId: string, input: BusinessReceiptWrite) {
		const open = await this.account.papers(businessId);
		// Revision 10, H7: TDS the customer deducted settles their orders with the amount received.
		const settles = roundMoney(input.amountINR + (input.tdsDeducted?.amountINR ?? 0));
		const allocations = input.allocations.length ? input.allocations : allocateReceipt(open, settles).allocations;
		const refusal = checkReceiptSplit(open, allocations, settles);
		if (refusal) {
			throw new BadRequestException(
				codedRefusal(`receipt_${refusal}`, 'That split does not fit the open orders', 'allocations'),
			);
		}
		return { open, allocations };
	}

	/** A receipt recorded before, as `record` answered it. */
	recorded(entryId: string): Promise<LedgerEntry> {
		return this.businesses.receiptRow(entryId);
	}

	async record(businessId: string, input: BusinessReceiptWrite, actor: Actor): Promise<LedgerEntry> {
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
		// Money that came before any bill is an advance on the account, so only the books' start and today limit its day.
		const stamp = await this.dates?.check('businessReceipt.receivedOn', input.receivedOn, {
			person: actor.dates ?? null,
		});
		// Each paper's part that was cash: the TDS they deducted settles it too, and is no cash.
		const cashOf = (shareINR: number): number =>
			input.method === 'cash'
				? cashInShare(
						Math.round(shareINR * 100),
						Math.round(input.amountINR * 100),
						Math.round((input.tdsDeducted?.amountINR ?? 0) * 100),
					) / 100
				: 0;
		const step = async (context: TransactionContext) => {
			// In the account's turn, so of two receipts at once the second sees what the first one paid.
			await this.account.takeTurn(businessId, context);
			const { open, allocations } = await this.splitOf(businessId, input);
			const openingBills = new Set(open.filter((row) => row.opening).map((row) => row.orderId));
			// A-65: cash over the limit for one person is refused before anything of the receipt is written.
			if (input.method === 'cash')
				await this.cashReceipts?.refuseOver(
					{
						day: input.receivedOn,
						buyer: {
							customerId: null,
							businessId,
							gstin: business.gstin,
							pan: business.pan,
							mobile: null,
						},
						cashINR: input.amountINR,
						orders: allocations.map((share) => ({
							orderId: share.orderId,
							cashINR: cashOf(share.amountINR),
						})),
					},
					context,
				);
			const marked = picked
				? { ...input, methodId: picked.pick.methodId, instrumentId: picked.pick.instrumentId }
				: input;
			const entry = await this.businesses.recordReceipt(businessId, marked, actor.id, context);
			// The money in the books, in this same transaction (Postings and Convert brief P1).
			await this.books.businessReceipt(
				{ id: entry.documentId, number: entry.documentNumber, businessName: business.legalName },
				marked,
				context,
				actor.id,
				// In a month shut for receipts the books offer the first open day; taken once it is sent back.
				{ mayPostWhenClosed: actor.mayPostWhenClosed, bookOn: input.bookOn, stamp },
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
				if (openingBills.has(share.orderId)) {
					const cashINR = cashOf(share.amountINR);
					await this.openings.settle(
						share.orderId,
						{
							setOffId: entry.documentId,
							number: entry.documentNumber as string,
							date: input.receivedOn,
							amountINR: share.amountINR,
							...(cashINR ? { cashINR } : {}),
						},
						new Date().toISOString(),
						context,
					);
					continue;
				}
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
			return { entry, open, allocations };
		};
		const { entry, open, allocations } = await addingOnce(
			this.transactions,
			'businessReceipt',
			step,
			({ entry: { id, documentNumber } }) => ({ id, number: documentNumber }),
		);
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
