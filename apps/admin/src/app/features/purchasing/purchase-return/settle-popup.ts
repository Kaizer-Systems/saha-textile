import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay, settlementOpen } from '@saha-textile/core-domain/purchasing';
import { firstValueFrom } from 'rxjs';

import { booksWords } from '@core/accounts/books-refusal';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { RupeesPipe, apiIssueParams, apiProblem, rupees } from '@core/purchasing/purchasing-format';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { readPayingLedgers } from '@features/accounts/cash-bank-ledgers';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import { parseRupees } from '../shared/payment-popup';

import type { Ledger, PurchaseReturn, ReturnCreditNoteUse, SettlementHow } from '@saha-textile/contracts';

export const SETTLE_HOWS: readonly SettlementHow[] = ['credit_note', 'refund', 'later_bill', 'written_off'];

/**
 * Settle a sent return (r04): their credit note, a refund, taken off a later bill, or written off
 * because they refused. Less than the debit note leaves the rest open on their statement. One credit
 * note can settle several returns: its total is typed once, and each return keeps its own share. A refund says which
 * bank it arrived in when the books have more than one.
 */
@Component({
	selector: 'app-settle-popup',
	templateUrl: './settle-popup.html',
	imports: [NumberDirective, FormsModule, RupeesPipe, TranslocoModule],
})
export class SettlePopup {
	readonly modal = inject(NgbActiveModal);
	private readonly modals = inject(NgbModal);
	private readonly gateway = inject(PurchasingGateway);
	private readonly ledgers = inject(LedgerGateway);
	private readonly auth = inject(AuthStore);
	private readonly transloco = inject(TranslocoService);

	readonly doc = signal<PurchaseReturn | null>(null);
	readonly how = signal<SettlementHow>('credit_note');
	readonly reference = signal('');
	readonly date = signal(istDay(new Date()));
	readonly amount = signal('');
	/** The credit note's own date and the total printed on it; what of it other returns already settle. */
	readonly noteDate = signal(istDay(new Date()));
	readonly noteTotal = signal('');
	readonly noteUse = signal<ReturnCreditNoteUse | null>(null);
	/** It could not be read whether another return uses the note: said, since "not used" would be a guess. */
	readonly noteUnread = signal(false);
	readonly copy = signal<FmPicked | null>(null);
	readonly banks = signal<Ledger[]>([]);
	readonly receivedIn = signal('');
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	readonly hows = SETTLE_HOWS;
	readonly today = istDay(new Date());

	readonly open = computed(() => {
		const doc = this.doc();
		return doc ? settlementOpen(doc.totalINR, doc.settledINR) : 0;
	});
	readonly amountValue = computed(() => parseRupees(this.amount()));
	readonly problem = computed(() => {
		const value = this.amountValue();
		if (!this.amount().trim()) return null;
		if (value === null || value <= 0) return 'payment_amount_invalid';
		if (value > this.open() + 0.005) return 'settle_more_than_open';
		if (this.how() === 'credit_note' && value > this.noteLeft() + 0.005) return 'settle_more_than_note';
		return null;
	});
	readonly noteTotalValue = computed(() => parseRupees(this.noteTotal()));
	/** What the credit note has left for this return: its total less what other shares took. */
	readonly noteLeft = computed(() => {
		const total = this.noteTotalValue();
		return total === null ? Infinity : Math.max(0, total - (this.noteUse()?.usedINR ?? 0));
	});
	/** The returns the note already settles, each with its share ("PR/26-27/000003 ₹4,000"). */
	readonly noteReturns = computed(() =>
		(this.noteUse()?.returns ?? []).map((row) => `${row.number} ${rupees(row.amountINR)}`).join(', '),
	);
	readonly money = rupees;
	/** What is left of the note in words; a dash until its total is typed. */
	readonly noteLeftText = computed(() => (this.noteTotalValue() === null ? '—' : rupees(this.noteLeft())));
	/** A credit note or a refund names its reference; the others need none. */
	readonly needsReference = computed(() => this.how() === 'credit_note');
	/** "Received in" shows only for a refund that could have arrived in more than one bank. */
	readonly choosesBank = computed(() => this.how() === 'refund' && this.banks().length > 1);
	readonly canSave = computed(
		() =>
			!this.busy() &&
			this.amountValue() !== null &&
			!this.problem() &&
			!!this.date() &&
			(!this.choosesBank() || !!this.receivedIn()) &&
			(!this.needsReference() ||
				(!!this.reference().trim() && !!this.noteDate() && (this.noteTotalValue() ?? 0) > 0)),
	);

	start(doc: PurchaseReturn): void {
		this.doc.set(doc);
		this.amount.set(String(settlementOpen(doc.totalINR, doc.settledINR)));
		this.noteTotal.set(this.amount());
		void this.loadBanks();
	}

	/** The banks a refund can arrive in; without them the API takes the only one, or says to choose. */
	private async loadBanks(): Promise<void> {
		this.banks.set((await readPayingLedgers(this.ledgers, this.auth.permissions())).bank);
	}

	/**
	 * The credit note's number and date are typed: what it already settles is read, so a note used for another return
	 * shows its total and what is left, and this return's share starts at no more than that.
	 */
	async readNote(): Promise<void> {
		const doc = this.doc();
		const number = this.reference().trim();
		const date = this.noteDate();
		if (!doc || !number || !date) return;
		const use = await firstValueFrom(this.gateway.returnCreditNote(doc.id, { number, date })).catch(() => null);
		// Typed on since: the answer is for another note.
		if (number !== this.reference().trim() || date !== this.noteDate()) return;
		this.noteUse.set(use);
		// The server counts every share again when this one is saved, so the person may go on.
		this.noteUnread.set(!use);
		if (!use || (use.totalINR === null && !use.usedINR)) return;
		// Used before its total was kept: it covers those shares and this one, until the total on it is typed.
		const total = use.totalINR ?? Math.round((use.usedINR + this.open()) * 100) / 100;
		this.noteTotal.set(String(total));
		this.amount.set(String(Math.min(this.open(), Math.round((total - use.usedINR) * 100) / 100)));
	}

	async pickCopy(): Promise<void> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'settle_pick_copy',
			accept: 'any',
			max: 1,
			already: 0,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (picked?.[0]) this.copy.set(picked[0]);
	}

	async save(): Promise<void> {
		const doc = this.doc();
		const amount = this.amountValue();
		if (!doc || amount === null || !this.canSave()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			const settled = await firstValueFrom(
				this.gateway.settleReturn(doc.id, {
					how: this.how(),
					reference: this.reference().trim() || null,
					date: this.date(),
					amountINR: amount,
					attachmentAssetId: this.copy()?.assetId ?? null,
					...(this.how() === 'credit_note'
						? { noteDate: this.noteDate(), noteTotalINR: this.noteTotalValue() }
						: {}),
					...(this.choosesBank() ? { receivedInLedgerId: this.receivedIn() } : {}),
				}),
			);
			this.modal.close(settled);
		} catch (error) {
			const message = apiProblem(error, this.transloco.translate('purchasing_action_failed'));
			this.error.set(
				booksWords(message, (key, params) => this.transloco.translate(key, params), apiIssueParams(error)),
			);
			// Another return may have taken a share of the note meanwhile: what is left is read again.
			if (this.how() === 'credit_note') await this.readNote();
		} finally {
			this.busy.set(false);
		}
	}
}
