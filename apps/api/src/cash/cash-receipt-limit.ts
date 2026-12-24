import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
	buyerKeys,
	cashTakenBefore,
	underCashReceiptLimit,
	type CashBuyer,
	type CashRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { CASH_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';

/**
 * A-65: the income-tax limit on cash from one person (rule data `cash_receipt_one_person`, read by the receipt's own
 * day). The law looks at a day and at one transaction, so a receipt is added to the same buyer's cash of that day at
 * every place and to the same order's cash of any day, and refused when the total would reach the limit.
 */
@Injectable()
export class CashReceiptLimit {
	constructor(
		@Inject(CASH_REPOSITORY)
		private readonly repo: Pick<CashRepository, 'takeTurns' | 'cashReceivedOn' | 'cashReceivedFor'>,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'limitOn'>,
	) {}

	/**
	 * Called in the receipt's transaction, before the receipt is saved. It takes the buyer's turn for the day (by PAN,
	 * account and mobile, whichever are known) and the order's, then adds up, so two tills taking cash from one buyer at
	 * the same moment cannot both pass. The refusal carries the limit and what the buyer has given already.
	 */
	async refuseOver(
		receipt: { day: string; orderId: string | null; buyer: CashBuyer; cashINR: number },
		context: TransactionContext,
	): Promise<void> {
		if (receipt.cashINR <= 0) return;
		const limitINR = await this.templates.limitOn('cash_receipt_one_person', receipt.day);
		if (limitINR === null) return;
		const keys = buyerKeys(receipt.buyer);
		const turns = [
			...keys.map((key) => `buyer:${receipt.day}:${key}`),
			...(receipt.orderId ? [`order:${receipt.orderId}`] : []),
		];
		if (turns.length) await this.repo.takeTurns(turns, receipt.day, context);
		const sameDay = keys.length ? await this.repo.cashReceivedOn(receipt.day, context) : [];
		const sameOrder = receipt.orderId ? await this.repo.cashReceivedFor(receipt.orderId, context) : [];
		const beforePaise = cashTakenBefore({ buyer: receipt.buyer, orderId: receipt.orderId, sameDay, sameOrder });
		if (underCashReceiptLimit(beforePaise, Math.round(receipt.cashINR * 100), Math.round(limitINR * 100))) return;
		throw new BadRequestException(
			accountsRefusal('cash_receipt_over_limit', { limitINR, takenINR: beforePaise / 100 }),
		);
	}
}
