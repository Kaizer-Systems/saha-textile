import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { savedMonth } from '@features/payroll/payroll-format';
import { askReason } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { VOUCHER_TABS } from './accounts-list-page';
import { BeforeBooksTab } from './before-books-tab';
import { rupees } from './ledger-helpers';
import { OldDaysTab } from './old-days-tab';

import type { OldDayKind, OldDayRow } from '@saha-textile/contracts';

export const OLD_DAY_CHIPS = ['open', 'signed', 'all'] as const;

/** The page a paper with a day of its own opens on; every other row is a voucher and opens on its own. */
const PAGES: Partial<Record<OldDayKind, (id: string) => string[]>> = {
	purchase: (id) => ['/purchase-entries', id],
	expense: (id) => ['/expense-bills', id],
	tdsChallan: () => ['/accounts/tds'],
	gstFiling: () => ['/accounts/gst/returns'],
};

/** The kinds other accounts pages have words for already. */
const KIND_WORDS: Partial<Record<OldDayKind, string>> = {
	payment: 'accounts_kind_payment',
	contra: 'accounts_kind_contra',
	opening: 'accounts_kind_opening',
	document: 'accounts_kind_document',
	expense: 'accounts_doc_expenseBill',
};

/**
 * Accounts › Vouchers › Days to put right: what was saved before the date rules on a day they refuse. Each is undone and
 * entered again on its own page; one in a month whose GST return is filed is signed off with a reason by whoever may
 * lock a month.
 */
@Component({
	selector: 'app-old-days-page',
	imports: [BeforeBooksTab, OldDaysTab, PageWrapper, ReadFailed, RouterLink, TranslocoModule],
	templateUrl: './old-days-page.html',
})
export class OldDaysPage {
	private readonly gateway = inject(LedgerGateway);
	private readonly auth = inject(AuthStore);
	private readonly modals = inject(NgbModal);
	private readonly queries = inject(QueryClient);
	private readonly transloco = inject(TranslocoService);

	readonly canPost = computed(() => this.auth.permissions().includes('accounts.post'));
	readonly canSign = computed(() => this.auth.permissions().includes('accounts.lock'));
	readonly voucherTabs = VOUCHER_TABS;
	readonly chips = OLD_DAY_CHIPS;
	readonly chip = signal<(typeof OLD_DAY_CHIPS)[number]>('open');
	readonly rupees = rupees;
	readonly shortDate = shortDate;
	readonly list = injectQuery(() => ({
		queryKey: LEDGER_KEYS.oldDays,
		queryFn: () => firstValueFrom(this.gateway.oldDays()),
	}));
	private readonly rows = computed(() => this.list.data() ?? []);
	/** How many days each chip holds; none until they are read. */
	readonly counts = computed(() => {
		if (!this.list.data()) return null;
		const signed = this.rows().filter((row) => row.signed).length;
		return { open: this.rows().length - signed, signed, all: this.rows().length };
	});
	readonly shown = computed(() =>
		this.rows().filter((row) => this.chip() === 'all' || !!row.signed === (this.chip() === 'signed')),
	);

	/** The day as it was saved, a day that isn't real too; "Month 13 of 2026" for a month there isn't. */
	dayText(row: OldDayRow): string {
		return row.why === 'no_such_month' ? savedMonth(row.day, this.transloco) : shortDate(row.day);
	}

	/** What the row's sentences name: the first day of the books, and the month whose return is filed. */
	words(row: OldDayRow): { start: string; month: string } {
		return {
			start: shortDate(row.booksStartOn),
			month: row.month ? savedMonth(row.month, this.transloco) : '',
		};
	}

	kindKey(kind: OldDayKind): string {
		return KIND_WORDS[kind] ?? `old_days_kind_${kind}`;
	}

	link(row: OldDayRow): string[] {
		return PAGES[row.kind]?.(row.recordId) ?? ['/accounts/vouchers', row.recordId];
	}

	async signOff(row: OldDayRow): Promise<void> {
		const words = this.words(row);
		await askReason(this.modals, {
			title: 'old_day_sign_title',
			// A day there isn't is said by its number; anything else wrong, by the list's own sentence.
			body: row.why.endsWith('no_such_day') ? 'old_day_sign_body' : 'old_day_sign_body_other',
			params: {
				...words,
				number: row.number,
				day: this.dayText(row),
				wrong: this.transloco.translate(`old_days_why_${row.why}`, words),
			},
			label: 'reason',
			help: 'old_day_sign_help',
			confirm: 'old_day_sign_off',
			act: async (reason) =>
				this.queries.setQueryData(
					LEDGER_KEYS.oldDays,
					await firstValueFrom(this.gateway.signOffOldDay({ id: row.id, reason })),
				),
		});
	}
}
