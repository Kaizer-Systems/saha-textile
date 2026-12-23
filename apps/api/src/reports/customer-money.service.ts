import { Inject, Injectable } from '@nestjs/common';
import type { CustomerMoneyOrder, CustomerMoneyReport, CustomerMoneyRow, Order } from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	type BusinessRepository,
	type CustomerRepository,
	istDay,
	resolveRole,
	type TaxInvoiceRepository,
	type WalletRepository,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import {
	ADMIN_ORDER_REPOSITORY,
	BUSINESS_REPOSITORY,
	CUSTOMER_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	WALLET_REPOSITORY,
} from '../infra/tokens';
import { LedgerService } from '../ledger/ledger.service';

const paise = (rupees: number) => Math.round(rupees * 100);

/**
 * "Customer money we hold" (Order to Invoice brief, picture 20, Accounts › Reports): money that is the customer's,
 * whatever its state, one row per customer: paid for orders not invoiced yet, held and not decided (pieces a stock-out
 * note left out), and in their wallet. Read live from the orders and wallets each time (nothing is copied), with the
 * two ledgers it sits in so the totals can be checked against the books.
 */
@Injectable()
export class CustomerMoneyService {
	constructor(
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'listHoldingCustomerMoney'>,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'listForOrder'>,
		@Inject(WALLET_REPOSITORY) private readonly wallets: Pick<WalletRepository, 'positiveBalances'>,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: Pick<CustomerRepository, 'findById'>,
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: Pick<BusinessRepository, 'findById'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'chart' | 'balances'>,
	) {}

	async report(principal: AuthenticatedPrincipal | undefined, now = new Date()): Promise<CustomerMoneyReport> {
		const asAt = istDay(now);
		const rows = new Map<string, CustomerMoneyRow>();
		const rowOf = (partyId: string, kind: CustomerMoneyRow['kind'], name: string): CustomerMoneyRow => {
			const known = rows.get(partyId);
			if (known) return known;
			const made = {
				partyId,
				kind,
				name,
				paidNotInvoiced: 0,
				paidOrders: [],
				held: 0,
				heldOrders: [],
				wallet: 0,
				total: 0,
			};
			rows.set(partyId, made);
			return made;
		};
		for (const order of (await this.orders.listHoldingCustomerMoney?.()) ?? []) {
			const buyer = order.buyer;
			// A buyer with no account (a guest) is their own row, named as on the order.
			const row = buyer?.customerId
				? rowOf(buyer.customerId, 'customer', buyer.name)
				: buyer?.businessId
					? rowOf(buyer.businessId, 'business', buyer.name)
					: rowOf(order.id, 'guest', buyer?.name ?? order.orderNumber);
			const mark = (since: string | null): CustomerMoneyOrder => ({
				orderId: order.id,
				orderNumber: order.orderNumber,
				since,
			});
			// A cancelled order's money goes back with its cancel (anything refused shows as paid, not invoiced).
			const left = order.status === 'cancelled' ? null : order.moneyLeft;
			if (left && !left.settledAt && left.amountINR > 0) {
				row.held += paise(left.amountINR);
				row.heldOrders.push(mark(left.since));
				continue;
			}
			const paid = this.paidPaise(order);
			if (paid > 0 && !(await this.invoiced(order.id))) {
				row.paidNotInvoiced += paid;
				row.paidOrders.push(mark(null));
			}
		}
		for (const wallet of (await this.wallets.positiveBalances?.()) ?? []) {
			const owner = rows.has(wallet.customerId) ? null : await this.ownerOf(wallet.customerId);
			const row = rowOf(wallet.customerId, owner?.kind ?? 'customer', owner?.name ?? '');
			row.wallet += paise(wallet.balanceINR);
		}
		const list = [...rows.values()]
			.map((row) => ({ ...row, total: row.paidNotInvoiced + row.held + row.wallet }))
			.filter((row) => row.total > 0)
			.sort((a, b) => a.name.localeCompare(b.name));
		const sum = (pick: (row: CustomerMoneyRow) => number) => list.reduce((total, row) => total + pick(row), 0);
		const totals = {
			paidNotInvoiced: sum((row) => row.paidNotInvoiced),
			held: sum((row) => row.held),
			wallet: sum((row) => row.wallet),
			total: sum((row) => row.total),
		};
		return { asAt, rows: list, totals, books: await this.books(asAt, principal, totals) };
	}

	/** What was paid on the order and not given back. */
	private paidPaise(order: Order): number {
		const balance = order.balance;
		return balance ? paise(balance.paidINR) - paise(balance.refundedINR ?? 0) : 0;
	}

	private async invoiced(orderId: string): Promise<boolean> {
		return (await this.invoices.listForOrder(orderId)).some((invoice) => invoice.status === 'issued');
	}

	/** A wallet's owner: a shop customer, else a business account; a customer named by its id when neither is found. */
	private async ownerOf(id: string): Promise<{ kind: CustomerMoneyRow['kind']; name: string }> {
		const customer = await this.customers.findById(id);
		if (customer) return { kind: 'customer', name: customer.displayName || customer.email || id };
		const business = await this.businesses.findById(id);
		return business
			? { kind: 'business', name: business.tradeName || business.legalName }
			: { kind: 'customer', name: id };
	}

	/**
	 * The two ledgers on the day, credit positive, at the places the person may see; none before the books are set up.
	 * A wallet ledger not made yet (no wallet ever used) holds nothing.
	 */
	private async books(
		day: string,
		principal: AuthenticatedPrincipal | undefined,
		totals: CustomerMoneyReport['totals'],
	): Promise<CustomerMoneyReport['books']> {
		const chart = await this.ledger.chart();
		const role = (key: string) => safe(() => resolveRole(chart.ledgers, key));
		const advances = role('customer_advances');
		if (!advances) return null;
		const balances = await this.ledger.balances(day, principal);
		// Debit minus credit in the books; these two are liabilities, so their credit is shown.
		const credit = (id: string) => 0 - (balances[id] ?? 0);
		const wallet = role('customer_wallet');
		const held = { advances: credit(advances.id), wallet: wallet ? credit(wallet.id) : 0 };
		// The ledger's own name and its group's, as the chart has them today (nothing kept: a rename shows at once).
		const named = (ledger: { name: string; groupId: string }) => ({
			name: ledger.name,
			group: chart.groups.find((group) => group.id === ledger.groupId)?.name ?? '',
		});
		return {
			...held,
			// Customer advances holds what was paid and not invoiced yet and what is held; the wallet ledger, the wallets.
			tied: held.advances === totals.paidNotInvoiced + totals.held && held.wallet === totals.wallet,
			ledgers: { advances: named(advances), wallet: wallet ? named(wallet) : null },
		};
	}
}

function safe<T>(work: () => T): T | null {
	try {
		return work();
	} catch {
		return null;
	}
}
