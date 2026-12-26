import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
	buyerKeys,
	cashReceiptProblem,
	type CashBuyer,
	type CashRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { CASH_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';

const paise = (inr: number): number => Math.round(inr * 100);

/**
 * A-65: the income-tax limit on cash from one person (rule data `cash_receipt_one_person`, read by the receipt's own
 * day). Every cash receipt passes it: a counter bill, cash our staff take on an order, a receipt on a business's
 * account. The law looks at a day and at one transaction, so the buyer's cash of that day at every place, and the cash
 * for each order the receipt is for on any day, are each added up, and the receipt that reaches the limit is refused.
 */
@Injectable()
export class CashReceiptLimit {
	constructor(
		@Inject(CASH_REPOSITORY)
		private readonly repo: Pick<CashRepository, 'takeTurns' | 'cashReceivedOn' | 'cashReceivedFor'>,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'limitOn'>,
	) {}

	/**
	 * Called first in the receipt's transaction, before anything of it is saved. It takes the buyer's turn for the day
	 * (by PAN, account and mobile, whichever are known) and each order's, then adds up, so two people taking cash from
	 * one buyer at the same moment, at two tills or through two API copies, cannot both pass. The refusal carries the
	 * limit, what had been taken and on which test (`test`: 'day' or 'order'), for the screen's own words.
	 */
	async refuseOver(
		receipt: {
			/** The day the cash was received. */
			day: string;
			buyer: CashBuyer;
			cashINR: number;
			/** The orders it is for, with the cash for each; none for a counter bill, whose order is made with it. */
			orders?: readonly { orderId: string; cashINR: number }[];
		},
		context: TransactionContext,
	): Promise<void> {
		if (receipt.cashINR <= 0) return;
		const limitINR = await this.templates.limitOn('cash_receipt_one_person', receipt.day);
		if (limitINR === null) return;
		const orders = (receipt.orders ?? []).map((row) => ({ orderId: row.orderId, paise: paise(row.cashINR) }));
		const keys = buyerKeys(receipt.buyer);
		const turns = [
			...keys.map((key) => `buyer:${receipt.day}:${key}`),
			...orders.map((order) => `order:${order.orderId}`),
		];
		if (turns.length) await this.repo.takeTurns(turns, receipt.day, context);
		const problem = cashReceiptProblem({
			limitPaise: paise(limitINR),
			buyer: receipt.buyer,
			paise: paise(receipt.cashINR),
			orders,
			sameDay: keys.length ? await this.repo.cashReceivedOn(receipt.day, context) : [],
			sameOrders: orders.length
				? await this.repo.cashReceivedFor(
						orders.map((order) => order.orderId),
						context,
					)
				: [],
		});
		if (!problem) return;
		throw new BadRequestException(
			accountsRefusal('cash_receipt_over_limit', {
				limitINR,
				takenINR: problem.takenPaise / 100,
				test: problem.test,
			}),
		);
	}
}
