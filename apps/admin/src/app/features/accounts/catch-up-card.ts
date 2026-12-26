import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { BooksCatchUpGateway, CATCH_UP_KEY } from '@core/accounts/books-catch-up.gateway';
import { booksRefusalKey, refusalCode, refusalWords } from '@core/accounts/books-refusal';
import { shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';

import type { BooksCatchUpResult, CatchUpKind } from '@saha-textile/contracts';

export const CATCH_UP_KINDS: readonly CatchUpKind[] = [
	'receipts',
	'purchaseEntries',
	'supplierPayments',
	'purchaseReturns',
	'returnRefunds',
	'businessReceipts',
	'takenBackReceipts',
	'bouncedReceipts',
];

/** The card's own refusals, each with its words. */
const CATCH_UP_WORDS: Readonly<Record<string, string>> = {
	catch_up_super_admin_only: 'cu_super_admin_only',
	books_not_set_up: 'cu_books_not_set_up',
};

/** Why a document was skipped, when the card and not the books says it. */
const SKIPPED_WORDS: Readonly<Record<string, string>> = {
	receipt_method_unknown: 'cu_method_unknown',
	bounce_charge_ledger_unknown: 'cu_charge_ledger_unknown',
};

/**
 * Accounts › Periods and locks › "Saved before the books took them" (Postings and Convert brief AP3, AP-D3): how many
 * documents of each kind have no voucher yet, and Post them, each on its own date, once. Ones the books can't take
 * (a locked month, a missing bank account) are listed with why; nothing is unlocked. It also counts the payments taken
 * back after their invoice whose debt still sits on Customer advances, and owes each again on Customers, and what a
 * business's receipt that bounced before the books took it leaves to book. Super admin only: anyone else is told so in
 * place.
 */
@Component({
	selector: 'app-catch-up-card',
	imports: [TranslocoModule],
	templateUrl: './catch-up-card.html',
})
export class CatchUpCard {
	private readonly gateway = inject(BooksCatchUpGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	readonly kinds = CATCH_UP_KINDS;
	readonly busy = signal(false);
	readonly result = signal<BooksCatchUpResult | null>(null);
	readonly waiting = injectQuery(() => ({
		queryKey: CATCH_UP_KEY,
		queryFn: () => firstValueFrom(this.gateway.summary()),
		retry: false,
	}));

	private readonly t = (key: string, params: Record<string, string> = {}) => this.transloco.translate(key, params);

	/** Why the card can't show the counts: only the super admin may, or the read failed. */
	readonly refused = computed(() => {
		const error = this.waiting.error();
		if (!error) return null;
		return this.t(CATCH_UP_WORDS[refusalCode(error)] ?? 'cu_failed');
	});
	readonly total = computed(() =>
		this.kinds.reduce((sum, kind) => sum + (this.waiting.data()?.waiting[kind] ?? 0), 0),
	);
	/** "Receipts 14 · Purchase entries 6 · …", leaving out kinds with none. */
	readonly line = computed(() =>
		this.kinds
			.map((kind) => ({ kind, count: this.waiting.data()?.waiting[kind] ?? 0 }))
			.filter((row) => row.count > 0)
			.map((row) => `${this.t(`cu_kind_${row.kind}`)} ${row.count}`)
			.join(' · '),
	);
	readonly day = shortDate;

	/** A skipped document's reason in words: the books' own, else that it could not be posted. */
	reason(code: string): string {
		const own = SKIPPED_WORDS[code];
		if (own) return this.t(own);
		const books = booksRefusalKey(code);
		return this.t(books?.key ?? 'accounts_post_failed', books?.params);
	}

	async post(): Promise<void> {
		this.busy.set(true);
		try {
			const done = await firstValueFrom(this.gateway.run());
			this.result.set(done);
			const posted = this.kinds.reduce((sum, kind) => sum + done.posted[kind], 0);
			await this.queryClient.invalidateQueries({ queryKey: ['accounts'] });
			this.notifier.showSuccess(this.t('cu_done', { count: String(posted) }));
		} catch (error) {
			const { key, params } = refusalWords(error, 'cu_', this.t, { named: CATCH_UP_WORDS });
			this.notifier.showError(this.t(key, params));
		} finally {
			this.busy.set(false);
		}
	}
}
