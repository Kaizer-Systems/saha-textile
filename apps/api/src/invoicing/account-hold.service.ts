import { Inject, Injectable } from '@nestjs/common';
import { LedgerEntry, type Order, type TaxInvoice } from '@saha-textile/contracts';
import {
	addDays,
	type BusinessRepository,
	fromPaise,
	holdLeftPaise,
	holdReleasePaise,
	invoiceOnAccount,
	type LedgerRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { BUSINESS_REPOSITORY, LEDGER_REPOSITORY } from '../infra/tokens';

/** The business an order on account is charged to; null for every other order. */
export const onAccountBusiness = (order: Pick<Order, 'buyer' | 'placedWith'>): string | null =>
	order.placedWith === 'onAccount' && order.buyer?.kind === 'business' ? (order.buyer.businessId ?? null) : null;

/**
 * An order on account in its business's own account (OS-09, audit verdict 23 Dec 2026; lead's decision): the business
 * is charged from its tax invoices, and the order's own row is only a hold against the credit limit, let go of as
 * invoices are made, pieces are left out or the order is cancelled (core rule `account-hold`). Rows are only ever
 * appended, in the caller's transaction.
 *
 * Right with two copies and a retry: each row's id is made from its document (the invoice, or the order for the last
 * of the hold), so a second run of the same step finds the id taken and the database refuses it; what is still held
 * is read inside the transaction, never before it.
 */
@Injectable()
export class AccountHoldService {
	constructor(
		@Inject(LEDGER_REPOSITORY) private readonly ledgers: Pick<LedgerRepository, 'append' | 'forDocument'>,
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: Pick<BusinessRepository, 'findById'>,
	) {}

	private row(
		order: Pick<Order, 'id' | 'orderNumber'>,
		businessId: string,
		fields: Pick<LedgerEntry, 'id' | 'kind' | 'amountINR' | 'note'> &
			Partial<Pick<LedgerEntry, 'documentType' | 'documentId' | 'documentNumber' | 'dueOn'>>,
		actorId: string | null,
		at: string,
	): LedgerEntry {
		return LedgerEntry.parse({
			businessId,
			side: 'receivable',
			documentType: 'order',
			documentId: order.id,
			documentNumber: order.orderNumber,
			dueOn: null,
			reversalOf: null,
			agreement: null,
			at,
			by: actorId ?? 'unknown',
			...fields,
		});
	}

	/**
	 * A tax invoice of an order on account: the hold is let go of by the invoice's total (all of it once every piece of
	 * the order is decided), and the account is charged the invoice, due from the invoice's own day plus the business's
	 * credit days. Copied values: the rows keep the invoice's number, total and due day as issued on purpose (a row is a
	 * record of that day); they are written in the invoice's own transaction. The due day is read from the invoice
	 * (`credit.dueOn`), so the account row and the invoice can never state two days.
	 */
	async invoiced(
		order: Order,
		invoice: Pick<TaxInvoice, 'id' | 'number' | 'date' | 'totalINR' | 'credit'>,
		allDecided: boolean,
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		const businessId = onAccountBusiness(order);
		if (!businessId) return;
		const held = holdLeftPaise(await this.ledgers.forDocument(order.id, context), order.id);
		const { releaseINR, chargeINR } = invoiceOnAccount({
			holdLeftPaise: held,
			invoiceTotalINR: invoice.totalINR,
			allDecided,
		});
		if (releaseINR > 0)
			await this.ledgers.append(
				this.row(
					order,
					businessId,
					{
						id: `led_hold_${invoice.id}`,
						kind: 'orderHoldRelease',
						amountINR: -releaseINR,
						note: `Tax invoice ${invoice.number}`,
					},
					actorId,
					at,
				),
				context,
			);
		// The due day is the invoice's own (kept on it when it was made); an invoice from before it was kept is worked
		// out here as before.
		const creditDays = invoice.credit
			? invoice.credit.days
			: ((await this.businesses.findById(businessId))?.roles.customer?.creditDays ?? 0);
		await this.ledgers.append(
			this.row(
				order,
				businessId,
				{
					id: `led_inv_${invoice.id}`,
					kind: 'invoice',
					amountINR: chargeINR,
					documentType: 'taxInvoice',
					documentId: invoice.id,
					documentNumber: invoice.number,
					dueOn: invoice.credit?.dueOn ?? addDays(invoice.date, creditDays),
					note: `Order ${order.orderNumber}`,
				},
				actorId,
				at,
			),
			context,
		);
	}

	/**
	 * Whatever the order still holds is let go of: every piece is decided with nothing more to invoice (pieces left out,
	 * a note closed, waiting pieces cancelled), or the order is cancelled. Nothing is written when nothing is held.
	 */
	async letGo(
		order: Order,
		why: 'pieces_left_out' | 'pieces_cancelled' | 'order_cancelled',
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		const businessId = onAccountBusiness(order);
		if (!businessId) return;
		const held = holdLeftPaise(await this.ledgers.forDocument(order.id, context), order.id);
		const release = holdReleasePaise({ holdLeftPaise: held, allDecided: true });
		if (release <= 0) return;
		await this.ledgers.append(
			this.row(
				order,
				businessId,
				{
					id: `led_hold_rest_${order.id}`,
					kind: 'orderHoldRelease',
					amountINR: -fromPaise(release),
					note:
						why === 'order_cancelled'
							? 'Order cancelled'
							: why === 'pieces_cancelled'
								? 'Pieces cancelled'
								: 'Pieces left out',
				},
				actorId,
				at,
			),
			context,
		);
	}
}
