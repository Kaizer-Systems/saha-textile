import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { dayAfter, monthEnd } from '@saha-textile/core-domain/days';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { GST_KEYS } from '@core/accounts/gst-returns.gateway';
import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { askUndo } from '@features/accounts/document-undo';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { DateBox } from '@shared/ui/date-box/date-box';

import { gstProblemWords } from './gst-returns-page';

import type { GstReturnType, VoucherAttachment } from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

export interface MarkFiledStart {
	gstRegistrationId: string;
	gstin: string;
	returnType: GstReturnType;
	/** The month it is filed under; the annual return's is its year's last. */
	month: string;
	/** The period in words: a month, or the annual return's year. */
	monthName: string;
}

/**
 * An Administrator takes back a filing marked by mistake: asked for its reason in the shared undo pop-up, whose refusals
 * keep their own words (a later period filed is taken back first). True when it went through; the pages read again.
 */
export async function askTakeBackFiling(
	tools: { modals: NgbModal; transloco: TranslocoService; ledger: LedgerGateway; queries: QueryClient },
	filing: Pick<MarkFiledStart, 'gstRegistrationId' | 'gstin' | 'month' | 'monthName'> & { returnType: GstReturnType },
): Promise<boolean> {
	const { gstRegistrationId, returnType, month, gstin, monthName } = filing;
	const done = await askUndo(tools.modals, tools.transloco, {
		title: 'gst_filing_take_back_title',
		body: 'gst_filing_take_back_body',
		params: { type: returnType, month: monthName, gstin },
		help: 'gst_filing_take_back_help',
		act: (reason) => firstValueFrom(tools.ledger.takeBackFiling({ gstRegistrationId, returnType, month, reason })),
	});
	if (!done) return false;
	await tools.queries.invalidateQueries({ queryKey: LEDGER_KEYS.periods });
	await tools.queries.invalidateQueries({ queryKey: GST_KEYS.all });
	return true;
}

/**
 * G8 Mark filed and lock, as a pop-up any return page opens: the ARN and day from the portal and its acknowledgement;
 * what it changes is listed (the month's books lock for the GSTIN, the filed figures are kept, the edit log). The annual
 * GSTR-9 locks nothing; its filing day can end the year's credit (SB-16). Closes with true once saved.
 */
@Component({
	selector: 'app-mark-filed-popup',
	imports: [DateBox, TranslocoModule, FormsModule],
	templateUrl: './mark-filed-popup.html',
})
export class MarkFiledPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly modals = inject(NgbModal);
	private readonly ledger = inject(LedgerGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);

	readonly about = signal<MarkFiledStart | null>(null);
	readonly arn = signal('');
	readonly filedOn = signal('');
	/** The return is filed from the day after its month on. */
	readonly periodOver = computed((): DateThing[] => {
		const month = this.about()?.month;
		return [{ event: 'period_over', on: month ? dayAfter(monthEnd(month)) : null }];
	});
	readonly acknowledgement = signal<VoucherAttachment | null>(null);
	readonly busy = signal(false);

	start(about: MarkFiledStart): void {
		this.about.set(about);
	}

	/** GSTR-1 locks the month's sales; GSTR-3B its sales and purchases. */
	lockBody(): string {
		return this.about()?.returnType === 'GSTR-1' ? 'gstr1_change_lock_body' : 'accounts_gst_change_lock_body';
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
		if (!about) return;
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.ledger.markFiled({
					gstRegistrationId: about.gstRegistrationId,
					returnType: about.returnType,
					month: about.month,
					arn: this.arn(),
					filedOn: this.filedOn(),
					acknowledgement: this.acknowledgement(),
				}),
			);
			await this.queries.invalidateQueries({ queryKey: LEDGER_KEYS.periods });
			await this.queries.invalidateQueries({ queryKey: GST_KEYS.all });
			// Closed with its answer first: a success message dismisses every open pop-up.
			this.modal.close(true);
			this.notifier.showSuccess(this.transloco.translate('accounts_gst_filed_saved'));
		} catch (error) {
			this.notifier.showError(gstProblemWords(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
