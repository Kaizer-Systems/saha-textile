import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	LedgerEntry,
	type AccountMoney,
	type AccountMoneyWrite,
	type BusinessOpenOrder,
	type PartyOpening,
} from '@saha-textile/contracts';
import {
	accountTurn,
	allocateReceipt,
	checkReceiptSplit,
	istDay,
	openingLeft,
	roundMoney,
	unspentOnAccount,
	type AdminOrderRepository,
	type AuditLogRepository,
	type CashRepository,
	type LedgerRepository,
	type OrderPaymentRepository,
	type TaxInvoiceRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import {
	ADMIN_ORDER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	CASH_REPOSITORY,
	LEDGER_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { BusinessesService } from '../orders-setup/businesses.service';
import { auditOrdersChange } from '../orders-setup/orders-audit';
import { OpeningBills } from './opening-bills';
import { AdminOrdersService, type Actor } from '../admin-orders/admin-orders.service';
import { type OrderShare, shareHeld, takeShareBack } from '../admin-orders/order-shares';

const refuse = (code: string, params?: Record<string, string | number>) =>
	new BadRequestException(accountsRefusal(code, params));
const stopped = (code: string, params?: Record<string, string | number>) =>
	new ConflictException(accountsRefusal(code, params));

/** A customer's opening bill among the papers a receipt, a set-off or account money settles. */
const paperOf = (opening: PartyOpening): BusinessOpenOrder => ({
	orderId: opening.id,
	orderNumber: opening.number,
	placedAt: new Date(`${opening.date}T00:00:00+05:30`).toISOString(),
	dueOn: opening.dueOn,
	dueINR: openingLeft(opening),
	opening: true,
});

/**
 * What a business still owes, paper by paper, and its own money lying on its account: an opening advance, or what a
 * receipt left over. The account's balance counts that money already, but the orders go on asking for theirs until it is
 * put on them. Putting it there moves nothing in the books or on the account: each order takes a payment of its own (as
 * a set-off's, never counted as money in), and a row on the account keeps the record, with its undo.
 */
@Injectable()
export class AccountMoneyService {
	constructor(
		private readonly businesses: BusinessesService,
		private readonly orders: AdminOrdersService,
		private readonly openings: OpeningBills,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly open: Pick<AdminOrderRepository, 'listOpenOnAccount'>,
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<OrderPaymentRepository, 'findById' | 'voidPayment'>,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'reopenCredit'>,
		@Inject(LEDGER_REPOSITORY)
		private readonly accounts: Pick<
			LedgerRepository,
			'append' | 'balance' | 'forDocument' | 'findReversalOf' | 'list'
		>,
		@Inject(CASH_REPOSITORY) private readonly turns: Pick<CashRepository, 'takeTurns'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
	) {}

	/**
	 * Takes the account's turn: the first thing of every transaction that reads what lies on the account or what is
	 * still to pay and writes by it, so nothing changes between that reading and the writing.
	 */
	takeTurn(businessId: string, context: TransactionContext): Promise<void> {
		return this.turns.takeTurns([accountTurn(businessId)], null, context);
	}

	/** Everything still to pay, the oldest first: opening bills, then orders on account. Joins a transaction. */
	async papers(businessId: string): Promise<BusinessOpenOrder[]> {
		const openings = (await this.openings.unpaid(businessId, 'receivable')).map(paperOf);
		const orders = await this.open.listOpenOnAccount(businessId);
		return [
			...openings,
			...orders.map(({ orderId, orderNumber, placedAt, dueOn, dueINR }) => ({
				orderId,
				orderNumber,
				placedAt,
				dueOn,
				dueINR,
			})),
		];
	}

	/** The money on no paper yet, with the papers it can go on. */
	async of(businessId: string): Promise<AccountMoney> {
		await this.businesses.get(businessId);
		const papers = await this.papers(businessId);
		return { unspentINR: unspentOnAccount(papers, await this.accounts.balance(businessId, 'receivable')), papers };
	}

	/**
	 * Whether money about to leave the account (a receipt's left-over part when the receipt is taken back, an opening
	 * advance undone) was put on orders since, which would then be paid with nothing. What is left when it was, or null.
	 * Asked inside the transaction that takes the money off, after the account's turn.
	 */
	async usedOf(businessId: string, amountINR: number): Promise<number | null> {
		if (amountINR <= 0) return null;
		const { unspentINR } = await this.of(businessId);
		if (unspentINR >= amountINR) return null;
		const { rows } = await this.accounts.list(businessId, 'receivable', {
			page: 1,
			pageSize: Number.MAX_SAFE_INTEGER,
		});
		const undone = new Set(rows.flatMap((row) => (row.reversalOf ? [row.reversalOf] : [])));
		return rows.some((row) => row.kind === 'accountMoneyUsed' && !undone.has(row.id)) ? unspentINR : null;
	}

	/** Puts it on the papers picked, or the oldest first. The same press sent again answers the first one. */
	async use(businessId: string, write: AccountMoneyWrite, actor: Actor, now = new Date()): Promise<LedgerEntry> {
		const documentId = `use_${write.requestKey}`;
		const on = istDay(now);
		const { row, made } = await this.transactions.withTransaction(async (context) => {
			await this.takeTurn(businessId, context);
			const [earlier] = await this.accounts.forDocument(documentId, context);
			if (earlier) return { row: earlier, made: false };
			const { unspentINR, papers } = await this.of(businessId);
			if (write.amountINR > unspentINR) throw refuse('account_money_short', { leftINR: unspentINR });
			const allocations = write.allocations.length
				? write.allocations
				: allocateReceipt(papers, write.amountINR).allocations;
			const refusal = checkReceiptSplit(papers, allocations, write.amountINR);
			const put = roundMoney(allocations.reduce((sum, share) => sum + share.amountINR, 0));
			if (refusal || put !== write.amountINR) throw refuse('account_money_split');
			const used: NonNullable<LedgerEntry['used']> = { on, orders: [], openings: [] };
			for (const { orderId, amountINR } of allocations) {
				const paper = papers.find((each) => each.orderId === orderId) as BusinessOpenOrder;
				if (paper.opening) {
					const share = { setOffId: documentId, number: paper.orderNumber, date: on, amountINR };
					await this.openings.settle(orderId, share, now.toISOString(), context);
					used.openings.push({ id: orderId, number: paper.orderNumber, amountINR });
					continue;
				}
				const paymentId = `pay_${randomUUID()}`;
				await this.orders.settleFromReceipt(
					orderId,
					{
						id: paymentId,
						amountINR,
						// Never a receipt: the money came in earlier, and is counted there.
						receiptNumber: null,
						reference: 'Account money',
						receivedOn: on,
						method: 'setOff',
					},
					actor,
					context,
					now,
				);
				used.orders.push({ orderId, orderNumber: paper.orderNumber, paymentId, amountINR });
			}
			const kept = await this.accounts.append(
				LedgerEntry.parse({
					id: `led_${documentId}`,
					businessId,
					side: 'receivable',
					kind: 'accountMoneyUsed',
					amountINR: 0,
					documentType: 'accountMoney',
					documentId,
					note: [...used.openings.map((each) => each.number), ...used.orders.map((each) => each.orderNumber)]
						.join(', ')
						.slice(0, 500),
					// Copied values: the papers' numbers, kept as issued on purpose.
					used,
					at: now.toISOString(),
					by: actor.id ?? 'system',
				}),
				context,
			);
			return { row: kept, made: true };
		});
		if (made)
			await auditOrdersChange(this.audit, actor.id, 'business.account_money', 'business', businessId, {
				amountINR: write.amountINR,
				papers: row.note,
			});
		return row;
	}

	/** Takes it off those papers again: each is owed as before, and the money lies on the account. */
	async undo(
		businessId: string,
		documentId: string,
		reason: string,
		actor: Actor,
		now = new Date(),
	): Promise<LedgerEntry> {
		const on = istDay(now);
		const row = await this.transactions.withTransaction(async (context) => {
			await this.takeTurn(businessId, context);
			const found = (await this.accounts.forDocument(documentId, context)).find(
				(each) => each.businessId === businessId && each.kind === 'accountMoneyUsed',
			);
			if (!found?.used) throw new NotFoundException(accountsRefusal('account_money_not_found'));
			const earlier = await this.accounts.findReversalOf(businessId, found.id, context);
			if (earlier) return earlier;
			const { orders, openings } = found.used;
			await this.takeBack(orders, { on, reason }, actor, context, now);
			const undone = { on, reason, at: now.toISOString(), by: actor.id, number: null };
			for (const { id } of openings) await this.openings.unsettle(id, documentId, undone, undone.at, context);
			return this.accounts.append(
				LedgerEntry.parse({
					id: `${found.id}_undone`,
					businessId,
					side: 'receivable',
					kind: 'reversal',
					amountINR: 0,
					documentType: found.documentType,
					documentId,
					note: reason,
					reversalOf: found.id,
					at: now.toISOString(),
					by: actor.id ?? 'system',
				}),
				context,
			);
		});
		await auditOrdersChange(this.audit, actor.id, 'business.account_money_undone', 'business', businessId, {
			documentId,
			reason,
		});
		return row;
	}

	private async takeBack(
		shares: readonly OrderShare[],
		undo: { on: string; reason: string },
		actor: Actor,
		context: TransactionContext,
		now: Date,
	): Promise<void> {
		const from = { payments: this.payments, orders: this.orders, invoices: this.invoices };
		const held = await shareHeld(from, shares);
		if (held) throw stopped(`account_money_${held.why}`, { order: held.orderNumber });
		for (const share of shares)
			if (!(await takeShareBack(from, share, { ...undo, voucherId: null }, actor, context, now)))
				throw stopped('account_money_payment_not_received', { order: share.orderNumber });
	}
}
