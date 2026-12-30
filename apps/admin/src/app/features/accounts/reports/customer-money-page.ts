import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { downloadCsv, shortDate } from '@core/purchasing/purchasing-format';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ExportMenu, captured, type CsvWriter, type ExportSource } from '@shared/ui/export-menu/export-menu';

import type { CustomerMoneyReport, CustomerMoneyRow } from '@saha-textile/contracts';

/** The amounts each row shows, in the table's order. */
const AMOUNTS = ['paidNotInvoiced', 'held', 'wallet', 'total'] as const;

/**
 * "Customer money we hold" (Order to Invoice brief, picture 20), in Accounts › Reports: each customer's money that is
 * theirs, whatever its state, on today's date, with the books' two ledgers beside it. A copy of the Customer outstanding
 * page (ageing-page), changed to this table; search narrows the customers.
 */
@Component({
	selector: 'app-customer-money-page',
	imports: [PageWrapper, TranslocoModule, FormsModule, ExportMenu, RouterModule],
	templateUrl: './customer-money-page.html',
})
export class CustomerMoneyPage {
	private readonly gateway = inject(ReportsGateway);
	private readonly transloco = inject(TranslocoService);

	readonly money = (paise: number) => (paise ? rupees(paise) : '—');
	readonly q = signal('');
	readonly report = injectQuery(() => ({
		queryKey: REPORT_KEYS.customerMoney,
		queryFn: () => firstValueFrom(this.gateway.customerMoney()),
	}));
	readonly rows = computed(() => {
		const words = this.q().trim().toLowerCase();
		return (this.report.data()?.rows ?? []).filter((r) => !words || r.name.toLowerCase().includes(words));
	});
	/**
	 * The line under the table: the same money as the books when the two ledgers match the totals, else what the books
	 * show (money the report can't tie to an order, such as opening balances or entries made by hand).
	 */
	readonly booksLine = computed(() => {
		const r = this.report.data();
		if (!r) return null;
		if (!r.books) return { key: 'cm_books_none', params: {} };
		// The ledgers by the company's own names for them, and whether they tie, as the server sends both.
		const ledgers = r.books.ledgers;
		const params = {
			advancesName: ledgers?.advances.name ?? '',
			advancesGroup: ledgers?.advances.group ?? '',
			advances: rupees(r.books.advances),
			paid: rupees(r.totals.paidNotInvoiced),
			held: rupees(r.totals.held),
			walletPart: ledgers?.wallet
				? this.transloco.translate('cm_books_wallet', {
						name: ledgers.wallet.name,
						group: ledgers.wallet.group,
						amount: rupees(r.books.wallet),
					})
				: this.transloco.translate('cm_books_wallet_none'),
		};
		return { key: r.books.tied ? 'cm_books_tied' : 'cm_books_differ', params };
	});

	day(date: string): string {
		return shortDate(date);
	}

	/** "22 Dec" for a day in the report's own year (picture 20), and "22 Dec 2025" for an earlier one. */
	since(date: string, asAt: string): string {
		const words = shortDate(date);
		const year = ` ${asAt.slice(0, 4)}`;
		return words.endsWith(year) ? words.slice(0, -year.length) : words;
	}

	/** Whose page a name opens: the customer's, the business account's, or a guest's order. */
	link(row: Pick<CustomerMoneyRow, 'kind' | 'partyId'>): string[] {
		if (row.kind === 'business') return ['/businesses', row.partyId];
		if (row.kind === 'guest') return ['/order/details', row.partyId];
		return ['/customer/edit', row.partyId];
	}

	/** EX1: this report for the Export menu, written by the same code as its CSV. */
	exportSource(r: CustomerMoneyReport): () => ExportSource | null {
		return () =>
			captured(this.transloco.translate('report_customer_money'), 'accounts', (save) => this.download(r, save));
	}

	download(r: CustomerMoneyReport, save: CsvWriter = downloadCsv): void {
		const t = (key: string) => this.transloco.translate(key);
		save(
			`customer-money_${r.asAt}.csv`,
			[t('cm_customer'), t('cm_paid_not_invoiced'), t('cm_held'), t('cm_wallet'), t('total')],
			[...r.rows, { name: t('total'), ...r.totals }].map((row) => [
				row.name,
				...AMOUNTS.map((k) => row[k] / 100),
			]),
			{ total: { sums: AMOUNTS.map((_, i) => i + 1) } },
		);
	}
}
