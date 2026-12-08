import { AsyncPipe } from '@angular/common';
import { Component, computed, input, signal } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';

import { TranslocoModule } from '@jsverse/transloco';
import { Observable } from 'rxjs';

import { Params } from '@data-access/interfaces/core.interface';
import { injectWalletTransactionsQuery } from '@data-access/queries/wallet.queries';
import { ShopDatePipe } from '@shared/pipes/shop-date.pipe';
import { NoData } from '@shared/ui/no-data/no-data';
import { Pagination } from '@shared/ui/pagination/pagination';

import type { ShopWalletView } from '@data-access/services/wallet.service';

/** A row's status pill, drawn with the theme's own status-* colours. */
export type WalletRowStatus = 'added' | 'used' | 'taken_back' | 'on_hold';

/** One row of the Transactions table (W7, W23): money in or out, or money a dispute holds. */
export interface WalletRow {
	no: number;
	at: string;
	amount: string;
	remarkKey: string;
	order: string;
	status: WalletRowStatus;
	/** A rupee refund put in the wallet because the shopper asked (owner, 7 Dec 2026), said under the remark. */
	atRequest: boolean;
}

/** The status pill's theme class and its words. */
export const STATUS_CLASS: Record<WalletRowStatus, string> = {
	added: 'status-credit',
	used: 'status-debit',
	taken_back: 'status-debit',
	on_hold: 'status-pending',
};

/** The wallet holds rupees, whatever currency the shop is showing: ₹9,400, or ₹9,400.50 with paise. */
export function rupees(value: number): string {
	const amount = Math.round(Math.abs(value) * 100) / 100;
	const paise = Number.isInteger(amount) ? 0 : 2;
	return `₹${amount.toLocaleString('en-IN', { minimumFractionDigits: paise, maximumFractionDigits: paise })}`;
}

/** A row's amount as the picture writes it: +₹9,400 in, −₹5,000 out (a true minus sign). */
export function signedRupees(value: number): string {
	return `${value < 0 ? '−' : '+'}${rupees(value)}`;
}

type Entry = ShopWalletView['entries'][number];

/** What the shopper reads in the Remark column: the entry's kind, and for a refund why it came. */
export function remarkKey(entry: Entry): string {
	if (entry.kind === 'refund') return entry.reason ? `wallet_remark_refund_${entry.reason}` : 'wallet_remark_refund';
	return `wallet_remark_${entry.kind}`;
}

/** Money in reads Added, a spend Used, money the wallet gave back up Taken back. */
export function entryStatus(entry: Entry): WalletRowStatus {
	if (entry.kind === 'refund' || entry.kind === 'spend_returned') return 'added';
	if (entry.kind === 'spent') return 'used';
	return 'taken_back';
}

/**
 * The page's rows: each open dispute's hold first (on the first page only), then the entries, newest first, numbered
 * across pages.
 */
export function walletRows(view: ShopWalletView, page: number, pageSize: number): WalletRow[] {
	const holds: WalletRow[] =
		page === 1
			? view.holds.map((hold) => ({
					no: 0,
					at: hold.since,
					amount: rupees(hold.amountINR),
					remarkKey: 'wallet_remark_on_hold',
					order: hold.orderNumber,
					status: 'on_hold' as const,
					atRequest: false,
				}))
			: [];
	const entries: WalletRow[] = view.entries.map((entry) => ({
		no: 0,
		at: entry.at,
		amount: signedRupees(entry.amountINR),
		remarkKey: remarkKey(entry),
		order: entry.orderNumber,
		status: entryStatus(entry),
		atRequest: entry.atRequest,
	}));
	const first = (page - 1) * pageSize;
	return [...holds, ...entries].map((row, i) => ({ ...row, no: first + i + 1 }));
}

/**
 * Shop › My account › Wallet (wallet brief W7, W23): the balance, one plain line on where the money comes from or what a
 * PayPal dispute holds, and every entry with its date, amount, what it was and whether it came in or went out.
 */
@Component({
	selector: 'app-wallet',
	templateUrl: './wallet.html',
	styleUrls: ['./wallet.scss'],
	imports: [Pagination, NoData, AsyncPipe, ShopDatePipe, TranslocoModule],
})
export class Wallet {
	/** Inside Gift cards and wallet's Wallet tab: that page names itself, so this one drops its own heading. */
	readonly embedded = input(false);

	public filter = signal<Params>({
		page: 1, // Current page number
		paginate: 10, // Display per page,
	});

	private readonly walletQuery = injectWalletTransactionsQuery(() => this.filter());
	/** The raw view (undefined until loaded), kept as a stream for the page's existing list harness. */
	wallet$: Observable<ShopWalletView | undefined> = toObservable(computed(() => this.walletQuery.data()));

	readonly view = computed(() => this.walletQuery.data());
	readonly balance = computed(() => rupees(this.view()?.balanceINR ?? 0));
	readonly rows = computed(() => {
		const view = this.view();
		const f = this.filter();
		return view ? walletRows(view, Number(f['page']), Number(f['paginate'])) : [];
	});
	/** One line per open dispute; when the server names none, the held total in a single line. */
	readonly holdLines = computed(() => {
		const view = this.view();
		if (!view) return [];
		const holds = view.holds;
		if (holds.length) return holds.map((h) => ({ amount: rupees(h.amountINR), order: h.orderNumber }));
		return view.heldINR > 0 ? [{ amount: rupees(view.heldINR), order: '' }] : [];
	});
	readonly hasAnything = computed(() => (this.view()?.balanceINR ?? 0) > 0 || this.rows().length > 0);
	readonly statusClass = STATUS_CLASS;

	setPaginate(page: number) {
		this.filter.update((f) => ({ ...f, page }));
	}
}
