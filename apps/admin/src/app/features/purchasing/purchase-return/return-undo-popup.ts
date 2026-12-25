import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { dateWords } from '@core/i18n/date-language';
import { StockQuantityPipe, apiIssues, rupees, shortDate } from '@core/purchasing/purchasing-format';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { rupees as books } from '@features/accounts/ledger-helpers';
import { PeriodPicker, type PeriodChoice } from '@shared/ui/period-picker/period-picker';

import { injectPurchasePlaces } from '../shared/purchase-places';

import type { PurchaseReturn, PurchaseReturnUndoChecks } from '@saha-textile/contracts';

/** Today in India, `YYYY-MM-DD`. */
const istToday = (): string => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** Refusals the pop-up words itself; any other shows the server's own words. */
const UNDO_CODES = new Set([
	'purchase_return_undo_not_sent',
	'purchase_return_undo_settled',
	'purchase_return_undo_books_locked',
	'purchase_return_undo_layer_gone',
	'purchase_return_undo_date_range',
	'purchase_return_undo_date_needed',
]);

/**
 * B7-ED5 (brief "Refunds, fees and draft entries", round 7, approved as drawn 22 Dec 2026): Cancel this return, for a
 * sent return with nothing settled. Built from the credit note's Cancel pop-up: what was sent, the checks for the day,
 * what happened ("The goods never left", or "Goods sent back by the supplier" with the day they arrived, where and how),
 * why, and what it changes. The confirm stays off while a check fails; the server refuses the same.
 */
@Component({
	selector: 'app-return-undo-popup',
	imports: [TranslocoModule, FormsModule, PeriodPicker, StockQuantityPipe],
	templateUrl: './return-undo-popup.html',
})
export class ReturnUndoPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(PurchasingGateway);
	private readonly transloco = inject(TranslocoService);
	readonly places = injectPurchasePlaces();

	readonly doc = signal<PurchaseReturn | null>(null);
	readonly how = signal<'never_left' | 'came_back'>('never_left');
	readonly arrivedOn = signal(istToday());
	readonly arrivedAt = signal<string | null>(null);
	readonly courier = signal('');
	readonly reason = signal('');
	readonly checks = signal<PurchaseReturnUndoChecks | null>(null);
	readonly busy = signal(false);
	readonly problem = signal<string | null>(null);
	readonly dayShown = (day: string): string => shortDate(day);
	readonly rupees = rupees;

	/** The day the books date the undo: today when the goods never left, else the day they arrived back. */
	readonly day = computed(() => (this.how() === 'never_left' ? istToday() : this.arrivedOn()));
	/** Whether sending moved stock (a claim, or pieces kept out at the goods check, moved none). */
	readonly moved = computed(() => {
		const doc = this.doc();
		return !!doc && doc.kind === 'return_goods' && doc.origin !== 'goods_check';
	});
	/** The one line a return has, when it has only one: the Stock row names it with its cost. */
	readonly onlyLine = computed(() => {
		const lines = this.doc()?.lines ?? [];
		return lines.length === 1 ? lines[0] : null;
	});
	readonly pieces = computed(() =>
		(this.doc()?.lines ?? []).reduce((sum, l) => sum + (l.soldBy === 'metre' ? 1 : l.quantity), 0),
	);
	/** The place they come back to: where they arrived, or where they were sent from. */
	readonly placeName = computed(() =>
		this.places.nameOf(this.how() === 'came_back' ? this.arrivedAt() : (this.doc()?.locationId ?? null)),
	);
	/** "challan DC/26-27/000001, DTDC D7712450981", as the return's page tells how it went. */
	readonly sentWith = computed(() => {
		const doc = this.doc();
		if (!doc) return '';
		const parts = [this.transloco.translate('challan_no', { number: doc.challanNumber })];
		const courier = [doc.courier, doc.docket].filter(Boolean).join(' ');
		return (courier ? [...parts, courier] : parts).join(', ');
	});
	/** The entry the books reverse it with, as the ledger names its lines. */
	readonly bookLines = computed(() => {
		const doc = this.doc();
		const c = this.checks();
		if (!doc || !c) return '';
		const paise = (inr: number) => Math.round(inr * 100);
		const stock = c.itcClaimable ? doc.taxableINR : doc.totalINR;
		const lines = [`Stock in hand Dr ${books(paise(stock))}`];
		if (c.itcClaimable && doc.igstINR) lines.push(`Input IGST Dr ${books(paise(doc.igstINR))}`);
		if (c.itcClaimable && doc.cgstINR) lines.push(`Input CGST Dr ${books(paise(doc.cgstINR))}`);
		if (c.itcClaimable && doc.sgstINR) lines.push(`Input SGST Dr ${books(paise(doc.sgstINR))}`);
		lines.push(`Suppliers Cr ${books(paise(doc.totalINR))}`);
		return lines.join(' · ');
	});
	/** "₹90 IGST", or "₹45 CGST and ₹45 SGST": the input tax claimed again; empty when none was claimed. */
	readonly taxBack = computed(() => {
		const doc = this.doc();
		if (!doc || !this.checks()?.itcClaimable) return '';
		if (doc.igstINR) return `${rupees(doc.igstINR)} IGST`;
		if (!doc.cgstINR && !doc.sgstINR) return '';
		return this.transloco.translate('pr_undo_tax_halves', {
			cgst: `${rupees(doc.cgstINR)} CGST`,
			sgst: `${rupees(doc.sgstINR)} SGST`,
		});
	});
	/** "December 2026": the month the input tax is claimed again in. */
	readonly monthShown = computed(() =>
		dateWords(
			new Date(`${this.day()}T12:00:00+05:30`).toLocaleDateString('en-GB', {
				timeZone: 'Asia/Kolkata',
				month: 'long',
				year: 'numeric',
			}),
		),
	);
	readonly ready = computed(
		() =>
			!this.busy() &&
			!!this.checks()?.allowed &&
			this.reason().trim().length >= 3 &&
			(this.how() === 'never_left' || !this.moved() || !!this.arrivedAt()),
	);

	start(doc: PurchaseReturn): Promise<void> {
		this.doc.set(doc);
		this.arrivedAt.set(doc.locationId ?? null);
		return this.check();
	}

	async check(): Promise<void> {
		const doc = this.doc();
		if (!doc) return;
		this.checks.set(await firstValueFrom(this.gateway.returnUndoChecks(doc.id, this.day())));
	}

	pick(how: 'never_left' | 'came_back'): Promise<void> {
		this.how.set(how);
		return this.check();
	}

	pickDay(choice: PeriodChoice): Promise<void> {
		if (choice.from) this.arrivedOn.set(choice.from);
		return this.check();
	}

	async confirm(): Promise<void> {
		const doc = this.doc();
		if (!doc || !this.ready()) return;
		this.busy.set(true);
		this.problem.set(null);
		const back = this.how() === 'came_back';
		try {
			const saved = await firstValueFrom(
				this.gateway.undoReturn(doc.id, {
					how: this.how(),
					on: back ? this.arrivedOn() : null,
					locationId: back ? this.arrivedAt() : null,
					courier: back ? this.courier().trim() : '',
					reason: this.reason().trim(),
					version: doc.version,
				}),
			);
			this.modal.close(saved);
		} catch (error) {
			const [issue] = apiIssues(error);
			this.problem.set(
				issue && UNDO_CODES.has(issue.code)
					? this.transloco.translate(`pr_problem_${issue.code}`)
					: (issue?.message ?? this.transloco.translate('purchasing_action_failed')),
			);
		} finally {
			this.busy.set(false);
		}
	}
}
