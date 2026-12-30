import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { dayAfter } from '@saha-textile/core-domain/days';
import { injectQuery, keepPreviousData, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { refusalSentence } from '@core/accounts/books-refusal';
import { TDS_KEYS, TdsGateway } from '@core/accounts/tds.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { rupees } from '@features/accounts/ledger-helpers';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { DateBox } from '@shared/ui/date-box/date-box';

import type { VoucherAttachment } from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

/** The quarter to mark, its last day, how many of its returns are marked already, and the day of the last of them. */
export interface TdsFiledStart {
	quarter: string;
	to: string;
	filed: number;
	lastFiledOn: string | null;
}

/**
 * Mark filed for a quarter's TDS return, or for a correction of it, as GST's window does it: the receipt number, the day
 * and the acknowledgement from the income-tax portal, and what marking it changes. The deductions and the amount shown
 * are those entered by the day it was filed, read again when the day changes, and are sent along: one that changed
 * meanwhile is refused, never filed unread. Closes with true once saved.
 */
@Component({
	selector: 'app-tds-filed-popup',
	imports: [DateBox, TranslocoModule, FormsModule],
	templateUrl: './tds-filed-popup.html',
})
export class TdsFiledPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly modals = inject(NgbModal);
	private readonly gateway = inject(TdsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);

	readonly about = signal<TdsFiledStart | null>(null);
	readonly receipt = signal('');
	readonly filedOn = signal('');
	readonly acknowledgement = signal<VoucherAttachment | null>(null);
	readonly busy = signal(false);
	readonly inr = (value: number) => rupees(Math.round(value * 100));

	/** A return is filed from the day after its quarter on; a correction, from the day of what was filed last. */
	readonly after = computed((): DateThing[] => {
		const about = this.about();
		if (about?.lastFiledOn) return [{ event: 'return_filed', on: about.lastFiledOn }];
		return [{ event: 'period_over', on: about ? dayAfter(about.to) : null }];
	});

	/** What the return held on the day it was filed. */
	readonly held = injectQuery(() => {
		const [quarter, on] = [this.about()?.quarter ?? '', this.filedOn()];
		return {
			queryKey: TDS_KEYS.filing(quarter, on),
			queryFn: () => firstValueFrom(this.gateway.filing(quarter, on)),
			enabled: !!quarter,
			placeholderData: keepPreviousData,
		};
	});

	/** The receipt number is on the portal's acknowledgement; ten characters are the fewest one has. */
	readonly ready = computed(
		() =>
			this.receipt().trim().length >= 10 &&
			!!this.filedOn() &&
			!!this.held.data() &&
			!this.held.isFetching() &&
			!this.busy(),
	);

	start(about: TdsFiledStart): void {
		this.about.set(about);
	}

	async attachAck(): Promise<void> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'accounts_ack_file',
			accept: 'any',
			max: 1,
			already: 0,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (picked?.[0]) this.acknowledgement.set({ assetId: picked[0].assetId, name: picked[0].name });
	}

	async save(): Promise<void> {
		const about = this.about();
		const held = this.held.data();
		if (!about || !held || !this.ready()) return;
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.gateway.markFiled({
					quarter: about.quarter,
					filed: about.filed,
					receipt: this.receipt().trim(),
					filedOn: this.filedOn(),
					acknowledgement: this.acknowledgement(),
					count: held.count,
					amountINR: held.amountINR,
				}),
			);
			await this.queries.invalidateQueries({ queryKey: TDS_KEYS.all });
			// Closed with its answer first: a success message dismisses every open pop-up.
			this.modal.close(true);
			this.notifier.showSuccess(this.transloco.translate('accounts_gst_filed_saved'));
		} catch (error) {
			this.notifier.showError(refusalSentence(error, 'tds_problem_', this.transloco));
			// The figures may be what changed: they are read again before the next try.
			await this.queries.invalidateQueries({ queryKey: TDS_KEYS.all });
		} finally {
			this.busy.set(false);
		}
	}
}
