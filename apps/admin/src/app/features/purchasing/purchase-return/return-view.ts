import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { canWriteOffKeptOut, keptOutAtCheck, settlementOpen } from '@saha-textile/core-domain/purchasing';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { purchaseRefusal } from '@core/purchasing/purchase-refusal';
import {
	RupeesPipe,
	ShortDatePipe,
	ShortDateTimePipe,
	StockQuantityPipe,
	saveBlob,
} from '@core/purchasing/purchasing-format';
import { PURCHASING_KEYS, PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { nobodyHasIt } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import { inSentence } from '@features/accounts/voucher-view';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { ReturnSend } from './return-send';
import { ReturnUndoPopup } from './return-undo-popup';
import { ReturnWriteOffPopup } from './return-write-off-popup';
import { SettlePopup } from './settle-popup';
import { injectPurchasePlaces } from '../shared/purchase-places';
import { returnNumberWords, returnStatus, returnWhy } from '../shared/purchasing-labels';

import type { PurchaseReturn } from '@saha-textile/contracts';

/** The return's steps on the order page's tracking panel (r04). */
export const RETURN_STEPS: ReadonlyArray<{ svg: string; label: string }> = [
	{ svg: 'pending', label: 'pr_status_draft' },
	{ svg: 'shipped', label: 'pr_step_sent' },
	{ svg: 'delivered', label: 'pr_status_settled' },
];

/** B7-ED5: a cancelled return stays on the step it reached, Sent; one written off without being sent never left Draft. */
export const returnStep = (doc: Pick<PurchaseReturn, 'status' | 'writeOff' | 'cancellation'>): number =>
	doc.status === 'draft' || (doc.writeOff && !doc.cancellation) ? 0 : doc.status === 'settled' ? 2 : 1;

/** A purchase return or claim (r04): sent, then settled, with its debit note and challan. */
@Component({
	selector: 'app-return-view',
	templateUrl: './return-view.html',
	imports: [
		WholeNumbersPipe,
		ActsAtDirective,
		HasPermissionDirective,
		PageWrapper,
		RouterModule,
		RupeesPipe,
		ShortDatePipe,
		ShortDateTimePipe,
		StockQuantityPipe,
		TranslocoModule,
		ReadFailed,
	],
})
export class ReturnView {
	readonly nobodyHasIt = nobodyHasIt;
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly gateway = inject(PurchasingGateway);
	private readonly modals = inject(NgbModal);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);

	readonly id = signal(this.route.snapshot.paramMap.get('id') ?? '');
	readonly tab = signal<'lines' | 'activity'>('lines');
	readonly steps = RETURN_STEPS;
	/** §1: Sent from, by name. */
	readonly places = injectPurchasePlaces();
	readonly query = injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.returns, 'one', this.id()],
		queryFn: () => firstValueFrom(this.gateway.returnDoc(this.id())),
		enabled: !!this.id(),
	}));
	readonly activity = injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.returns, 'activity', this.id()],
		queryFn: () => firstValueFrom(this.gateway.returnActivity(this.id())),
		enabled: !!this.id() && this.tab() === 'activity',
	}));
	readonly doc = computed(() => this.query.data() ?? null);
	readonly step = computed(() => {
		const doc = this.doc();
		return doc ? returnStep(doc) : 0;
	});
	readonly open = computed(() => {
		const doc = this.doc();
		// B7-ED5: a cancelled debit note leaves nothing open.
		return doc && doc.status !== 'cancelled' ? settlementOpen(doc.totalINR, doc.settledINR) : 0;
	});
	/** B7-ED5: the reason inside the cancelled line's sentence, its first letter small as the sentence goes on. */
	readonly inSentence = inSentence;

	t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
	returnStatus = returnStatus;
	returnNumberWords = returnNumberWords;
	keptOutAtCheck = keptOutAtCheck;
	canWriteOffKeptOut = canWriteOffKeptOut;
	returnWhy = returnWhy;

	private refresh(): void {
		void this.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.returns });
		void this.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.suppliers });
		void this.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.entries });
	}

	edit(): void {
		void this.router.navigate(['/purchase-returns', this.id(), 'edit']);
	}

	async send(): Promise<void> {
		const doc = this.doc();
		if (!doc) return;
		const popup = this.modals.open(ReturnSend, {
			centered: true,
			windowClass: 'theme-modal',
			ariaLabelledBy: 'return_send_title',
		});
		(popup.componentInstance as ReturnSend).start(doc);
		const sent = (await popup.result.catch(() => null)) as PurchaseReturn | null;
		if (!sent) return;
		this.notifier.showSuccess(this.t('pr_sent', { number: sent.number ?? '' }));
		this.refresh();
	}

	async settle(): Promise<void> {
		const doc = this.doc();
		if (!doc) return;
		const popup = this.modals.open(SettlePopup, {
			centered: true,
			windowClass: 'theme-modal',
			ariaLabelledBy: 'settle_popup_title',
		});
		(popup.componentInstance as SettlePopup).start(doc);
		if (await popup.result.catch(() => null)) {
			this.notifier.showSuccess(this.t('pr_settled_saved'));
			this.refresh();
		}
	}

	/** B7-ED5: the pieces a cancelled return put back in stock (a length of fabric counts as one); 0 when none moved. */
	stockBack(doc: PurchaseReturn): number {
		if (doc.kind !== 'return_goods' || doc.origin === 'goods_check') return 0;
		return doc.lines.reduce((sum, line) => sum + (line.soldBy === 'metre' ? 1 : line.quantity), 0);
	}

	/** B7-ED5: Cancel this return, while it is sent and nothing is settled. */
	async undo(): Promise<void> {
		const doc = this.doc();
		if (!doc) return;
		const popup = this.modals.open(ReturnUndoPopup, { centered: true, size: 'lg' });
		await (popup.componentInstance as ReturnUndoPopup).start(doc);
		const saved = (await popup.result.catch(() => null)) as PurchaseReturn | null;
		if (!saved) return;
		this.notifier.showSuccess(
			this.t(saved.cancellation?.how === 'came_back' ? 'pr_done_came_back' : 'pr_done_cancelled', {
				number: saved.number ?? '',
			}),
		);
		this.refresh();
	}

	/** "The supplier will not take them back" on a return the goods check made, or the undo of that. */
	async writeOff(): Promise<void> {
		const doc = this.doc();
		if (!doc) return;
		const popup = this.modals.open(ReturnWriteOffPopup, { centered: true, size: 'lg' });
		await (popup.componentInstance as ReturnWriteOffPopup).start(doc);
		const saved = (await popup.result.catch(() => null)) as PurchaseReturn | null;
		if (!saved) return;
		this.notifier.showSuccess(this.t(saved.writeOff ? 'pr_done_written_off' : 'pr_done_write_off_undone'));
		this.refresh();
	}

	async remove(): Promise<void> {
		const doc = this.doc();
		if (!doc) return;
		try {
			await firstValueFrom(this.gateway.deleteReturn(doc.id));
			this.notifier.showSuccess(this.t('pr_draft_deleted'));
			this.refresh();
			void this.router.navigate(['/purchase-returns']);
		} catch (error) {
			this.notifier.showError(purchaseRefusal(error, this.transloco));
		}
	}

	async pdf(kind: 'debit-note' | 'challan'): Promise<void> {
		const doc = this.doc();
		if (!doc) return;
		try {
			const number = (kind === 'challan' ? doc.challanNumber : doc.number) ?? doc.id;
			saveBlob(`${number.replace(/\//g, '-')}.pdf`, await firstValueFrom(this.gateway.returnPdf(doc.id, kind)));
		} catch (error) {
			this.notifier.showError(purchaseRefusal(error, this.transloco));
		}
	}
}
