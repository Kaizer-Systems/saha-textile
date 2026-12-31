import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { BANK_KEYS, BanksGateway } from '@core/accounts/banks.gateway';
import { refusalCode } from '@core/accounts/books-refusal';
import { shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { accountsHint, accountsRange } from '@features/accounts/accounts-period';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ACCOUNTS_PRESETS, PeriodPicker, type PeriodChoice } from '@shared/ui/period-picker/period-picker';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { DraftEditPopup } from './draft-edit-popup';
import { GATEWAY_NAMES } from './gateway-names';
import { LinkPopup } from './link-popup';
import { reconcileProblem } from './reconcile-problem';

import type { ReconcileRow, ReconcileTab } from '@saha-textile/contracts';

export const RECONCILE_TABS: readonly ReconcileTab[] = ['suggested', 'unmatched', 'accepted'];
export type Sureness = 'sure' | 'unsure' | 'draft' | 'none';
export const SURE_PILL: Record<Sureness, string> = {
	sure: 'status-success',
	unsure: 'status-pending',
	draft: 'status-pending',
	none: 'status-danger',
};

/**
 * How sure a line's match is, as BA7's last column says it: an entry the app would make is a draft (refunds brief D1)
 * until a person confirms it, and then sure.
 */
export function sureness(row: Pick<ReconcileRow, 'match' | 'status'>): Sureness {
	if (!row.match) return 'none';
	if (row.match.entry) return row.status === 'accepted' ? 'sure' : 'draft';
	return row.match.sure ? 'sure' : 'unsure';
}

/** Bank charges with their GST taken out of the amount, as the entry will post them. */
export function chargeSplit(amountPaise: number, gstPercent: number | null): { taxable: number; tax: number } {
	const taxable = Math.round((amountPaise * 100) / (100 + (gstPercent ?? 0)));
	return { taxable, tax: amountPaise - taxable };
}

/** A suggested line carrying a draft entry, shown with its lines, Edit before confirming and Confirm (D1). */
export function hasDraft(row: Pick<ReconcileRow, 'status' | 'draft'>): boolean {
	return row.status === 'suggested' && !!row.draft;
}

/**
 * Reconcile (accounts brief BA7): the account's statement lines for a period, each with the match the app suggests by
 * its rules, as a draft. Accept or turn down each, accept all sure ones at once, link a line elsewhere (BA8), make an
 * entry for a line the books lack, or break an accepted match. An entry the app would make (refunds brief D1–D4) shows
 * its lines under its row and posts only when a person confirms it, as drafted or edited; ticked drafts confirm
 * together (D2). A line whose entry was reversed is back in Not matched with a note (copy-check fix 7). Phones get
 * each row as a bordered card.
 */
@Component({
	selector: 'app-reconcile-page',
	imports: [PageWrapper, TranslocoModule, RouterLink, PeriodPicker, NgTemplateOutlet, ReadFailed],
	templateUrl: './reconcile-page.html',
})
export class ReconcilePage {
	private readonly gateway = inject(BanksGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly auth = inject(AuthStore);

	readonly tabs = RECONCILE_TABS;
	readonly presets = ACCOUNTS_PRESETS;
	readonly hint = accountsHint;
	readonly pill = SURE_PILL;
	readonly rupees = rupees;

	readonly id = toSignal(this.route.paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
	readonly tab = signal<ReconcileTab>('suggested');
	readonly range = signal(accountsRange({ period: 'this_month' }));
	readonly busy = signal(false);
	/** D2: drafts ticked to confirm together, by line. */
	readonly ticked = signal<ReadonlySet<string>>(new Set());

	/** Deciding a match (accounts.edit); D3: confirming a draft is for anyone who may post vouchers. */
	readonly mayEdit = computed(() => this.auth.permissions().includes('accounts.edit'));
	readonly mayPost = computed(() => this.auth.permissions().includes('accounts.post'));

	readonly account = injectQuery(() => ({
		queryKey: BANK_KEYS.one(this.id()),
		queryFn: () => firstValueFrom(this.gateway.one(this.id())),
		enabled: !!this.id(),
	}));
	readonly view = injectQuery(() => {
		const query = { ...this.range(), tab: this.tab() };
		return {
			queryKey: BANK_KEYS.reconcile(this.id(), query),
			queryFn: () => firstValueFrom(this.gateway.reconcile(this.id(), query)),
			enabled: !!this.id(),
		};
	});
	readonly rows = computed(() => this.view.data()?.items ?? []);
	/** L2: a draft's locations show only when the company has more than one. */
	readonly showLocation = computed(() => this.view.data()?.showLocation ?? true);
	readonly drafts = computed(() => this.rows().filter(hasDraft));
	/** The tick column shows when the person may confirm and some line here carries a draft. */
	readonly ticks = computed(() => this.mayPost() && this.drafts().length > 0);
	readonly tickedHere = computed(() => this.drafts().filter((row) => this.ticked().has(row.id)));
	readonly allTicked = computed(() => this.ticks() && this.tickedHere().length === this.drafts().length);

	setPeriod(choice: PeriodChoice): void {
		this.range.set(accountsRange(choice));
	}

	sure(row: ReconcileRow): Sureness {
		return sureness(row);
	}

	draft(row: ReconcileRow): boolean {
		return hasDraft(row);
	}

	amount(row: Pick<ReconcileRow, 'inPaise' | 'outPaise'>): string {
		return row.inPaise ? rupees(row.inPaise) : `−${rupees(row.outPaise)}`;
	}

	day(date: string): string {
		return shortDate(date);
	}

	/** What the line is matched to, or suggested for: the entries by number and narration. */
	matchText(row: ReconcileRow): string {
		return row.entries.map((e) => `${e.number} · ${e.narration}`).join('; ') || '—';
	}

	/** D1 (pictures c1, c2): the entry a draft makes, in words, after "new entry:". */
	newText(row: ReconcileRow): string {
		const match = row.match as NonNullable<ReconcileRow['match']>;
		const amount = row.draft?.amountPaise ?? (row.inPaise || row.outPaise);
		if (match.entry === 'bank_charge') {
			const { tax } = chargeSplit(amount, match.gstPercent);
			// A split line (D4) names the entries it pays first, and its GST in the draft's own note.
			return row.entries.length || !tax
				? this.transloco.translate('bank_new_bank_charge_plain', { amount: rupees(amount) })
				: this.transloco.translate('bank_new_bank_charge', { amount: rupees(amount), tax: rupees(tax) });
		}
		if (match.entry === 'interest')
			return this.transloco.translate('bank_new_interest', { amount: rupees(amount) });
		if (match.entry === 'upi_settlement')
			return this.transloco.translate('bank_new_upi_settlement', { amount: rupees(amount) });
		// Brief 26 revision 8 (E5): money paid to a gateway, to cover its balance below zero.
		return this.transloco.translate('bank_new_gateway_topup', {
			amount: rupees(amount),
			gateway: GATEWAY_NAMES[match.gateway ?? ''] ?? '',
		});
	}

	whyText(row: ReconcileRow): string {
		const why = row.match?.why;
		if (!why) return this.transloco.translate('bank_why_none');
		if (why.startsWith('rule:'))
			return this.transloco.translate(row.inPaise ? 'bank_why_rule_in' : 'bank_why_rule', {
				words: why.slice(5),
			});
		if (why.startsWith('split:')) {
			// D4: "split:<how the entry was found>:<the charge's words>". Once confirmed, the entry made comes first.
			const [, found, words] = why.split(':');
			const money = (e: ReconcileRow['entries'][number]) => e.inPaise + e.outPaise;
			const [made, ...paid] = row.entries;
			const pays = row.draft ? row.entries : paid;
			const rest = row.draft ? row.draft.amountPaise : made ? money(made) : 0;
			return this.transloco.translate(found === 'amount_party' ? 'bank_why_split_party' : 'bank_why_split_ref', {
				entry: rupees(pays.reduce((sum, e) => sum + money(e), 0)),
				rest: rupees(rest),
				words,
			});
		}
		return this.transloco.translate(`bank_why_${why}`);
	}

	/** Under a draft (picture c1): what the line is matched to once it is confirmed, and where its GST rate comes from. */
	draftNote(row: ReconcileRow): string {
		const draft = row.draft as NonNullable<ReconcileRow['draft']>;
		const amount = rupees(draft.amountPaise);
		const then = row.entries.length
			? this.transloco.translate('bank_draft_then_split', {
					entries: row.entries.map((e) => `${e.number} (${rupees(e.inPaise + e.outPaise)})`).join(', '),
					amount,
					total: rupees(row.inPaise || row.outPaise),
				})
			: this.transloco.translate('bank_draft_then', { amount });
		const taxed =
			row.match?.entry === 'bank_charge' && chargeSplit(draft.amountPaise, row.match.gstPercent).tax > 0;
		return taxed
			? `${then} ${this.transloco.translate('bank_draft_gst_rate', { date: shortDate(row.date) })}`
			: then;
	}

	/** A draft's debit total, which its credit total always matches. */
	total(row: ReconcileRow): string {
		return this.money(
			(row.draft as NonNullable<ReconcileRow['draft']>).lines.reduce((sum, l) => sum + l.debitPaise, 0),
		);
	}

	/** A line's money as the draft table writes it: the figure only, blank when none. */
	money(paise: number): string {
		return paise ? rupees(paise).slice(1) : '';
	}

	noteText(row: ReconcileRow): string | null {
		return row.note
			? this.transloco.translate('bank_note_entry_reversed', {
					number: row.note.number,
					date: shortDate(row.note.at),
				})
			: null;
	}

	accept(row: ReconcileRow): Promise<boolean> {
		return this.run(() => firstValueFrom(this.gateway.accept(this.id(), row.id, this.range())), 'bank_done_accept');
	}

	/** D1 Confirm: the draft as shown, posted, and the line matched. */
	confirm(row: ReconcileRow): Promise<boolean> {
		return this.run(
			() =>
				firstValueFrom(
					this.gateway.confirmDraft(this.id(), row.id, { ...this.range(), lines: null, narration: null }),
				),
			'bank_draft_confirmed',
		);
	}

	/** D1 "Edit before confirming": the New voucher lines, filled in from the draft (picture c3). */
	async editDraft(row: ReconcileRow): Promise<void> {
		const popup = this.modals.open(DraftEditPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'bank_draft_edit_title',
		});
		(popup.componentInstance as DraftEditPopup).start({
			bankAccountId: this.id(),
			line: row,
			period: this.range(),
			showLocation: this.showLocation(),
		});
		const confirmed = await popup.result.catch(() => false);
		if (confirmed) {
			this.notifier.showSuccess(this.transloco.translate('bank_draft_confirmed'));
			await this.queries.invalidateQueries({ queryKey: BANK_KEYS.all });
		}
	}

	tick(row: ReconcileRow): void {
		this.ticked.update((ticked) => {
			const next = new Set(ticked);
			if (next.has(row.id)) next.delete(row.id);
			else next.add(row.id);
			return next;
		});
	}

	tickAll(): void {
		this.ticked.set(this.allTicked() ? new Set() : new Set(this.drafts().map((row) => row.id)));
	}

	/** D2: the drafts ticked, each confirmed as drafted. */
	async confirmTicked(): Promise<void> {
		const lineIds = this.tickedHere().map((row) => row.id);
		if (!lineIds.length) return;
		let count = 0;
		const ok = await this.run(async () => {
			count = (await firstValueFrom(this.gateway.confirmDrafts(this.id(), { ...this.range(), lineIds })))
				.confirmed;
		}, null);
		if (ok) {
			this.ticked.set(new Set());
			this.notifier.showSuccess(this.transloco.translate('bank_drafts_confirmed_n', { count }));
		}
	}

	reject(row: ReconcileRow): Promise<boolean> {
		return this.run(() => firstValueFrom(this.gateway.reject(this.id(), row.id, this.range())), 'bank_done_reject');
	}

	unmatch(row: ReconcileRow): Promise<boolean> {
		return this.run(() => firstValueFrom(this.gateway.unmatch(this.id(), row.id)), 'bank_done_unmatch');
	}

	async acceptSure(): Promise<void> {
		let count = 0;
		const ok = await this.run(async () => {
			count = (await firstValueFrom(this.gateway.acceptSure(this.id(), this.range()))).accepted;
		}, null);
		if (ok) this.notifier.showSuccess(this.transloco.translate('bank_accepted_n', { count }));
	}

	/** BA8: a suggestion is turned down first, then the line is linked to the entries picked. */
	async relink(row: ReconcileRow): Promise<void> {
		let removed: string | null = null;
		if (row.match) {
			removed = this.matchText(row);
			const ok = await this.run(() => firstValueFrom(this.gateway.reject(this.id(), row.id, this.range())), null);
			if (!ok) return;
		}
		const popup = this.modals.open(LinkPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'bank_link_title',
		});
		(popup.componentInstance as LinkPopup).start({ bankAccountId: this.id(), line: row, removed });
		const linked = await popup.result.catch(() => false);
		if (linked) await this.queries.invalidateQueries({ queryKey: BANK_KEYS.all });
	}

	/** BA7 "+": a receipt or payment on the account, filled in from the line, to finish and post in Vouchers. */
	makeEntry(row: ReconcileRow): void {
		const account = this.account.data();
		void this.router.navigate(['/accounts/vouchers/new'], {
			queryParams: {
				bankLedger: account?.ledgerId ?? '',
				location: account?.locationId ?? '',
				way: row.inPaise ? 'in' : 'out',
				amount: (row.inPaise || row.outPaise) / 100,
				date: row.date,
				narration: row.description,
			},
		});
	}

	/** Runs one decision; true when it went through. */
	private async run(work: () => Promise<unknown>, done: string | null): Promise<boolean> {
		this.busy.set(true);
		try {
			await work();
			if (done) this.notifier.showSuccess(this.transloco.translate(done));
			await this.queries.invalidateQueries({ queryKey: BANK_KEYS.all });
			return true;
		} catch (error) {
			const problem = reconcileProblem(refusalCode(error));
			this.notifier.showError(this.transloco.translate(problem.key, problem.params));
			return false;
		} finally {
			this.busy.set(false);
		}
	}
}
