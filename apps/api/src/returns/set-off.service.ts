import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { SetOffRow, SetOffView } from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	allocateReceipt,
	type CompanyRepository,
	type OrderPaymentRepository,
	refundsToWallet,
	type TaxInvoiceRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { type Actor, AdminOrdersService } from '../admin-orders/admin-orders.service';
import {
	ADMIN_ORDER_REPOSITORY,
	COMPANY_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';

const refuse = (code: string) => new ConflictException(accountsRefusal(code));

/**
 * Wallet brief W24 (approved 30 Nov): a refund set off against what the business account still owes. The rows are its
 * orders on account that have an issued tax invoice and something left to pay, the oldest invoice first (an order not
 * invoiced yet has posted nothing to Sundry debtors, so nothing can be set off against it). A PayPal refund may be set
 * off only once Settings › Features turns PayPal set-off on (CA A2.9).
 */
@Injectable()
export class SetOffService {
	constructor(
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'findById' | 'listOpenOnAccount'>,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'listForOrder'>,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly payments: Pick<OrderPaymentRepository, 'listByOrder'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getFeatures'>,
		@Inject(AdminOrdersService) private readonly adminOrders: Pick<AdminOrdersService, 'settleFromReceipt'>,
	) {}

	/** The business account's unpaid tax invoices, the oldest invoice first. */
	async openInvoices(businessId: string): Promise<SetOffRow[]> {
		const rows: SetOffRow[] = [];
		for (const open of await this.orders.listOpenOnAccount(businessId)) {
			const invoice = (await this.invoices.listForOrder(open.orderId)).find((row) => row.status === 'issued');
			if (invoice)
				rows.push({
					orderId: open.orderId,
					orderNumber: open.orderNumber,
					invoiceNumber: invoice.number,
					invoiceDate: invoice.date,
					dueOn: open.dueOn,
					dueINR: open.dueINR,
				});
		}
		return rows.sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate));
	}

	/** What a refund of this order's money could be set off against, and whether set-off may be chosen. */
	async view(orderId: string): Promise<SetOffView> {
		const order = await this.orders.findById(orderId);
		const businessId = order?.buyer?.businessId ?? null;
		const rows = businessId ? await this.openInvoices(businessId) : [];
		const paypal = (await this.payments.listByOrder(orderId)).some(
			(payment) => payment.state !== 'failed' && payment.state !== 'void' && refundsToWallet(payment),
		);
		const allowed = !paypal || (await this.company.getFeatures())?.on.paypal_set_off === true;
		return {
			buyerName: order?.buyer?.name ?? '',
			rows,
			owedINR: Math.round(rows.reduce((sum, row) => sum + row.dueINR * 100, 0)) / 100,
			paypal,
			blocked: allowed ? null : 'paypal_set_off_off',
		};
	}

	/**
	 * Sets `amountINR` off against the unpaid invoices, read again at save, oldest first, inside the caller's transaction: each
	 * share is a `setOff` payment on its order with `reference` (the credit note's or cancelled order's number). Refused
	 * when set-off isn't open for this money or nothing is owed. Returns what was set off; the rest is the caller's.
	 */
	async apply(
		orderId: string,
		amountINR: number,
		reference: string,
		actor: Actor,
		context: TransactionContext,
		now = new Date(),
	): Promise<number> {
		// Read at save, so a payment or invoice since the popup opened is counted (the re-check).
		const view = await this.view(orderId);
		if (view.blocked) throw refuse('set_off_paypal_off');
		const rows = view.rows;
		if (!rows.length) throw refuse('set_off_nothing_owed');
		const { allocations, unallocatedINR } = allocateReceipt(
			rows.map((row) => ({ orderId: row.orderId, dueINR: row.dueINR, placedAt: row.invoiceDate })),
			amountINR,
		);
		for (const share of allocations)
			await this.adminOrders.settleFromReceipt(
				share.orderId,
				{
					amountINR: share.amountINR,
					receiptNumber: null,
					reference,
					receivedOn: now.toISOString().slice(0, 10),
					method: 'setOff',
				},
				actor,
				context,
				now,
			);
		return Math.round((amountINR - unallocatedINR) * 100) / 100;
	}
}
