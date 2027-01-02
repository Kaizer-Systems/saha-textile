import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { refundWent } from '@core/accounts/refund-went';
import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { dateWords } from '@core/i18n/date-language';
import { orderProblem } from '@core/orders/order-refusal';
import { shortDate } from '@core/purchasing/purchasing-format';
import { DateBox } from '@shared/ui/date-box/date-box';

import { NO_LEDGERS_WORDS, type NoCash } from './cash-bank-ledgers';
import { rupees } from './ledger-helpers';

import type { CreditNoteRefundUndoChecks, CreditNoteView, Ledger } from '@saha-textile/contracts';

/**
 * B7-ED5 (brief "Refunds, fees and draft entries", round 7, approved as drawn 22 Dec 2026): Reverse this refund on a
 * credit note. Built from its Cancel pop-up: what was refunded, the checks for the day, what happened ("It never went
 * out", or "The buyer returned the money" with the day it came back, where and its UTR), why, and what it changes. An
 * answer the checks don't offer is greyed; the server refuses the same. Money that came back goes into no cash box of a
 * location the person doesn't work at, also when the refund was paid from it (R4-18).
 */
@Component({
	selector: 'app-refund-undo-popup',
	imports: [DateBox, TranslocoModule, FormsModule],
	templateUrl: './refund-undo-popup.html',
})
export class RefundUndoPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(ReturnsGateway);
	private readonly transloco = inject(TranslocoService);

	readonly note = signal<CreditNoteView | null>(null);
	/** The refund's own ledger ("from HDFC current") and the cash and bank ledgers money can come back into. */
	readonly fromName = signal('');
	/** It was paid from the cash box of a location the person doesn't work at, so that box isn't offered. */
	readonly fromElsewhere = signal(false);
	readonly ledgers = signal<readonly Ledger[]>([]);
	/** Why there is no account for the money to come back into, once they were read. */
	readonly noLedgers = signal<NoCash | null>(null);
	readonly noLedgersWords = NO_LEDGERS_WORDS;
	readonly how = signal<'never_left' | 'came_back'>('never_left');
	readonly cameOn = signal('');
	/** A day that can't be used keeps the undo from being sent. */
	private readonly dayBox = viewChild(DateBox);
	readonly into = signal<string | null>(null);
	readonly reference = signal('');
	readonly reason = signal('');
	readonly checks = signal<CreditNoteRefundUndoChecks | null>(null);
	readonly busy = signal(false);
	readonly problem = signal<string | null>(null);
	readonly dayShown = (day: string): string => shortDate(day);
	readonly inr = (value: number): string => rupees(Math.round(value * 100));

	/** What this refund gave back, which is what the undo brings back: the checks' own figure. */
	readonly movedINR = computed(() => this.checks()?.amountINR ?? this.note()?.refundedINR ?? 0);
	/** "−₹119.06 in June 2025": the note's output tax and its month, which an undo leaves as they are. */
	readonly taxShown = computed(() => {
		const n = this.note();
		return n ? this.inr(n.cgstINR + n.sgstINR + n.igstINR) : '';
	});
	readonly monthShown = computed(() => {
		const n = this.note();
		return n
			? dateWords(
					new Date(`${n.date}T12:00:00+05:30`).toLocaleDateString('en-GB', {
						timeZone: 'Asia/Kolkata',
						month: 'long',
						year: 'numeric',
					}),
				)
			: '';
	});
	/** One piece of goods: the delivery charge share line is not a piece (round 10: it made a one-piece note "pieces"). */
	readonly onePiece = computed(
		() => (this.note()?.lines ?? []).reduce((sum, l) => sum + (l.delivery ? 0 : l.quantity), 0) === 1,
	);
	/** What the undo leaves as it is: the pieces and the tax taken off; a commercial note took none off (QG). */
	readonly stockTaxKey = computed(() => {
		const key = this.onePiece() ? 'cn_undo_stock_tax_one' : 'cn_undo_stock_tax';
		return this.note()?.commercial ? `${key}_commercial` : key;
	});
	readonly entries = computed(() => this.checks()?.entries.join(', ') || '—');
	readonly intoName = computed(() => this.ledgers().find((l) => l.id === this.into())?.name ?? '');
	/** "bank transfer", "UPI", "cash"…: how it went, in the sentence's words. */
	readonly went = computed(() => refundWent(this.note()?.refund));
	readonly way = computed(() => this.transloco.translate(`cn_way_${this.went().way}`));
	readonly offered = (how: 'never_left' | 'came_back'): boolean => !!this.checks()?.offered.includes(how);
	readonly ready = computed(
		() =>
			!this.busy() &&
			this.offered(this.how()) &&
			this.reason().trim().length >= 3 &&
			(this.how() === 'never_left' || (!!this.into() && !!this.cameOn() && !this.dayBox()?.invalid())),
	);

	/**
	 * Into opens on the ledger the refund was paid from, as drawn (the bank account, or cash when it went in cash). When
	 * that ledger is not known, or is another location's cash box, it opens empty, to be picked: never quietly on the
	 * first ledger in the list.
	 */
	start(
		note: CreditNoteView,
		fromName: string,
		ledgers: readonly Ledger[],
		fromId: string | null = null,
		noLedgers: NoCash | null = null,
		fromElsewhere = false,
	): Promise<void> {
		this.note.set(note);
		this.fromName.set(fromName);
		this.ledgers.set(ledgers);
		this.noLedgers.set(noLedgers);
		this.fromElsewhere.set(fromElsewhere);
		this.into.set(ledgers.find((l) => l.id === fromId)?.id ?? null);
		return this.check();
	}

	/**
	 * The checks for the day the money came back; "it never went out" gives none, since the API dates it today. When the
	 * answer picked isn't offered, the other one is picked.
	 */
	async check(): Promise<void> {
		const note = this.note();
		if (!note) return;
		const on = (this.how() === 'came_back' && this.cameOn()) || undefined;
		const checks = await firstValueFrom(this.gateway.refundUndoChecks(note.id, on));
		this.checks.set(checks);
		if (!checks.offered.includes(this.how()) && checks.offered[0]) this.how.set(checks.offered[0]);
	}

	pick(how: 'never_left' | 'came_back'): Promise<void> {
		this.how.set(how);
		return this.check();
	}

	pickDay(day: string): Promise<void> {
		this.cameOn.set(day);
		return this.check();
	}

	async confirm(): Promise<void> {
		const note = this.note();
		if (!note || !this.ready()) return;
		this.busy.set(true);
		this.problem.set(null);
		const back = this.how() === 'came_back';
		try {
			const saved = await firstValueFrom(
				this.gateway.undoRefund(note.id, {
					how: this.how(),
					on: back ? this.cameOn() : null,
					ledgerId: back ? this.into() : null,
					reference: back ? this.reference().trim() : '',
					reason: this.reason().trim(),
				}),
			);
			this.modal.close(saved);
		} catch (error) {
			this.problem.set(orderProblem(error, this.transloco, 'cn_undo_problem_', 'cn_undo_failed'));
		} finally {
			this.busy.set(false);
		}
	}
}
