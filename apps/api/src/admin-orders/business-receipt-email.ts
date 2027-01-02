import { Inject, Injectable } from '@nestjs/common';
import type { LedgerEntry } from '@saha-textile/contracts';
import {
	type LedgerRepository,
	type OrderPaymentRepository,
	type OrderRepository,
	receiptTakenBack,
	type TransactionContext,
	type WaitingMessage,
} from '@saha-textile/core-domain';

import { LEDGER_REPOSITORY, ORDER_PAYMENT_REPOSITORY, ORDER_REPOSITORY } from '../infra/tokens';
import { WaitingMessages, type WaitingMessageOutcome } from '../infra/waiting-messages';
import { BusinessesService } from '../orders-setup/businesses.service';
import { OpeningBills } from '../party-openings/opening-bills';
import { OrderNoticesService } from './order-notices.service';

const emailOf = ({ id }: Pick<LedgerEntry, 'id'>): WaitingMessage => ({
	id: `business_receipt:${id}`,
	kind: 'business_receipt',
	recordId: id,
	about: {},
});

/**
 * The email a business gets for a receipt on its customer account (bz06). It is written down in the receipt's own step,
 * so a server that stops right after it loses none. What it says is read from the receipt, the orders and opening bills
 * it settled and the account when it is sent, whichever copy sends it. A receipt taken back meanwhile is not told.
 */
@Injectable()
export class BusinessReceiptEmail {
	constructor(
		private readonly waiting: WaitingMessages,
		private readonly notices: OrderNoticesService,
		private readonly businesses: BusinessesService,
		private readonly openings: OpeningBills,
		@Inject(LEDGER_REPOSITORY) private readonly accounts: Pick<LedgerRepository, 'forDocument'>,
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<OrderPaymentRepository, 'listByReceiptNumber'>,
		@Inject(ORDER_REPOSITORY) private readonly orders: Pick<OrderRepository, 'findById'>,
	) {
		waiting.onSend('business_receipt', (message) => this.email(message));
	}

	/** Writes the email down in the step of its receipt. */
	keep(receipt: Pick<LedgerEntry, 'id'>, context: TransactionContext): Promise<void> {
		return this.waiting.keep(emailOf(receipt), context);
	}

	/** Sends it now. The receipt stands whatever happens here. */
	send(receipt: Pick<LedgerEntry, 'id'>): Promise<void> {
		return this.waiting.send(emailOf(receipt));
	}

	private async email({ recordId }: WaitingMessage): Promise<WaitingMessageOutcome> {
		const receipt = await this.businesses.receiptRow(recordId);
		if (receiptTakenBack(await this.accounts.forDocument(receipt.documentId))) return 'done';
		return this.notices.sendBusinessReceipt(
			await this.businesses.get(receipt.businessId),
			receipt,
			await this.settled(receipt),
			await this.businesses.receivableINR(receipt.businessId),
		);
	}

	/** The numbers of what it settled: the opening bills, which are the older, then the orders. */
	private async settled({ businessId, documentId, documentNumber }: LedgerEntry): Promise<string[]> {
		const numbers = (await this.openings.settledBy(businessId, documentId)).map(({ number }) => number);
		const shares = documentNumber ? await this.payments.listByReceiptNumber(documentNumber) : [];
		for (const { orderId } of shares) {
			const order = await this.orders.findById(orderId);
			if (order) numbers.push(order.orderNumber);
		}
		return numbers;
	}
}
