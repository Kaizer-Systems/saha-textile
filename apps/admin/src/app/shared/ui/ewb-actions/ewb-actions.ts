import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, output, signal, type TemplateRef, viewChildren } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { GST_STATES } from '@saha-textile/core-domain/company';
import { lostCodeOf } from '@saha-textile/http-transport';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom, type Observable } from 'rxjs';

import { dateRefusal } from '@core/date-rules/date-refusal';
import { EDOC_KEYS, EDocsGateway } from '@core/edocs/edocs.gateway';
import { dateWords } from '@core/i18n/date-language';
import { istInputToUtc, utcToIstInput } from '@core/i18n/ist-time';
import { apiIssues } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import type {
	EWayBillActions,
	EWayBillActionsQuery,
	EWayBillCancelWrite,
	EWayBillExtendWrite,
	EWayBillPartBWrite,
} from '@saha-textile/contracts';

type Action = 'partB' | 'extend' | 'cancel';
type Move = 'road' | 'rail' | 'air' | 'ship';

/** A refusal whose words are not under its own code: the system's own, whose sentence follows the colon. */
const EWB_NAMED: Readonly<Record<string, string>> = { ewb_refused: 'ewb_problem_refused' };

/** "3 Dec, 11:59 pm", India time, the way the portal counts the day. */
export function ewbWhen(iso: string | null | undefined): string {
	if (!iso) return '';
	return dateWords(
		new Date(iso)
			.toLocaleString('en-IN', {
				day: 'numeric',
				month: 'short',
				hour: 'numeric',
				minute: '2-digit',
				hour12: true,
				timeZone: 'Asia/Kolkata',
			})
			.replace(/\s?(am|pm)$/i, (m) => ` ${m.trim().toLowerCase()}`),
	);
}

/** A date and time typed in India time (`2026-12-05T23:59`) as the instant the server keeps. */
export function istInstant(local: string): string | undefined {
	return istInputToUtc(local) ?? undefined;
}

/** The other way: a kept instant as the India date and time a date-and-time field shows (EW6B). */
export function istLocal(iso: string | null | undefined): string {
	return iso ? utcToIstInput(iso) : '';
}

/**
 * E-way bill actions brief (P6Yw7mXHGqsZ3xBTYyYRdm, approved 30 Nov 2026), EW1–EW4: Update vehicle, Extend and Cancel
 * for an order's or transfer's e-way bill. Each button shows only when it can be used, or greyed with why; each
 * pop-up sends to the e-way bill system when connected, or saves what was done on the portal (EB-D2). A connection
 * that doesn't answer turns the pop-up into the by-hand one with what was typed kept (AE7).
 */
@Component({
	selector: 'app-ewb-actions',
	imports: [
		ActsAtDirective,
		DateBox,
		NumberDirective,
		TranslocoModule,
		FormsModule,
		NgTemplateOutlet,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './ewb-actions.html',
})
export class EWayBillActionsView {
	private readonly gateway = inject(EDocsGateway);
	private readonly modals = inject(NgbModal);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);

	readonly orderId = input<string | null>(null);
	readonly transferId = input<string | null>(null);
	/** EW5: only the Extend link, for the E-way bills list's warning. */
	readonly link = input(false);
	/** EW6: the validity and Part B above the buttons, where the page doesn't show them itself (a transfer). */
	readonly facts = input(false);
	/** After a change is saved, so the page holding the bill reads its own copy again. */
	readonly changed = output<EWayBillActions>();

	readonly states = GST_STATES.filter((state) => !state.retired);
	readonly moves: readonly Move[] = ['road', 'rail', 'air', 'ship'];
	readonly partBReasons = ['breakdown', 'transhipment', 'firstTime', 'other'] as const;
	readonly extendReasons = ['naturalCalamity', 'lawAndOrder', 'transhipment', 'accident', 'other'] as const;
	readonly cancelReasons = ['duplicate', 'orderCancelled', 'dataEntryMistake', 'other'] as const;
	readonly when = ewbWhen;

	readonly query = computed<EWayBillActionsQuery | null>(() => {
		const orderId = this.orderId();
		const transferId = this.transferId();
		return orderId ? { orderId } : transferId ? { transferId } : null;
	});
	/** One cache entry per order or transfer, shared by the read and what a save answers. */
	private readonly key = computed(() => EDOC_KEYS.ewbActions(this.query() ?? {}));
	readonly view = injectQuery(() => {
		const query = this.query();
		return {
			queryKey: this.key(),
			queryFn: () => firstValueFrom(this.gateway.eWayBillActions(query as EWayBillActionsQuery)),
			enabled: !!query,
		};
	});

	/**
	 * MC-05: the State the goods left from, where Update vehicle and Extend start: the State of the GSTIN the bill was
	 * made under, which is the dispatching location's (a location falls under a registration of its own State only,
	 * s.25(2); orders bill from the invoice's location, transfers from the sending one). Empty until the bill is read.
	 */
	readonly dispatchState = computed(() => this.view.data()?.document.gstin.slice(0, 2) ?? '');

	/** What the open pop-up is doing: by hand or sent; busy; the refusal in words. */
	readonly byHand = signal(true);
	readonly busy = signal(false);
	readonly problem = signal<string | null>(null);
	/** One form for all three pop-ups; each sends only its own fields. */
	readonly form = signal(this.blank());
	/** By hand: the portal's new PDF, picked from the file manager. */
	readonly pdf = signal<{ assetId: string; name: string } | null>(null);
	private ref: NgbModalRef | null = null;
	/** The open pop-up's dates, the carrier's paper's and the new validity: one that can't be used keeps it from being sent. */
	private readonly dates = viewChildren(DateBox);
	readonly dayRefused = computed(() => this.dates().some((box) => box.invalid()));

	private blank(fromState = '') {
		return {
			mode: 'road' as Move,
			vehicleNo: '',
			transportDocNo: '',
			transportDocDate: '',
			partBReason: 'breakdown' as (typeof this.partBReasons)[number],
			fromPlace: '',
			fromStateCode: fromState,
			goods: 'moving' as 'moving' | 'inTransit',
			heldAt: 'warehouse' as 'road' | 'warehouse' | 'other',
			place: '',
			pin: '',
			stateCode: fromState,
			remainingKm: '',
			extendReason: 'accident' as (typeof this.extendReasons)[number],
			cancelReason: 'orderCancelled' as (typeof this.cancelReasons)[number],
			validUntil: '',
			remark: '',
		};
	}

	set<K extends keyof ReturnType<EWayBillActionsView['blank']>>(
		key: K,
		value: ReturnType<EWayBillActionsView['blank']>[K],
	): void {
		this.form.update((form) => ({ ...form, [key]: value }));
	}

	open(template: TemplateRef<unknown>, connected: boolean): void {
		this.form.set(this.blank(this.dispatchState()));
		this.pdf.set(null);
		this.byHand.set(!connected);
		this.problem.set(null);
		this.ref = this.modals.open(template, { size: 'lg', centered: true, windowClass: 'theme-modal' });
	}

	/** A line that tells what a save changes, in a transfer's own words on a transfer (browser check, 1 Dec). */
	words(key: string): string {
		return this.transferId() ? `${key}_transfer` : key;
	}

	/** Close the open pop-up without saving. */
	modal(): void {
		this.ref?.dismiss();
	}

	/** Opens the file manager over the pop-up for the portal's PDF, as the GST filing's acknowledgement does. */
	async attachPdf(): Promise<void> {
		const picker = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(picker.componentInstance as FmPicker).start({
			title: 'ewb_pdf_file',
			accept: 'any',
			max: 1,
			already: 0,
			profile: null,
		});
		const picked = (await picker.result.catch(() => null)) as FmPicked[] | null;
		if (picked?.[0]) this.pdf.set({ assetId: picked[0].assetId, name: picked[0].name });
	}

	/** The move's vehicle or document, as each pop-up sends it. */
	private moveFields(form: ReturnType<EWayBillActionsView['blank']>) {
		return form.mode === 'road'
			? { mode: form.mode, vehicleNo: form.vehicleNo.trim() || null }
			: {
					mode: form.mode,
					vehicleNo: null,
					transportDocNo: form.transportDocNo.trim() || null,
					transportDocDate: form.transportDocDate || null,
				};
	}

	/** What every pop-up but Cancel sends: by hand or not, the remark, the portal's validity and PDF. */
	private common() {
		const form = this.form();
		const byHand = this.byHand();
		const pdf = this.pdf();
		return {
			byHand,
			remark: form.remark.trim(),
			validUntil: istInstant(form.validUntil),
			...(byHand && pdf ? { portalPdfId: pdf.assetId } : {}),
		};
	}

	private partBWrite(): Partial<EWayBillPartBWrite> {
		const form = this.form();
		return {
			...this.moveFields(form),
			...this.common(),
			fromPlace: form.fromPlace.trim(),
			fromStateCode: form.fromStateCode,
			reason: form.partBReason,
		};
	}

	private extendWrite(): Partial<EWayBillExtendWrite> {
		const form = this.form();
		return {
			goods: form.goods,
			...(form.goods === 'moving' ? this.moveFields(form) : { heldAt: form.heldAt }),
			...this.common(),
			place: form.place.trim(),
			pin: form.pin.trim(),
			stateCode: form.stateCode,
			remainingKm: Number(form.remainingKm),
			reason: form.extendReason,
		};
	}

	private cancelWrite(): Partial<EWayBillCancelWrite> {
		const form = this.form();
		return { reason: form.cancelReason, remark: form.remark.trim(), byHand: this.byHand() };
	}

	/**
	 * Sends the pop-up; a refusal stays in it in words, an outage of the portal turns it into the by-hand pop-up. Our own
	 * API not answering is no outage of the portal: the step may have gone through.
	 */
	async submit(action: Action, documentId: string): Promise<void> {
		this.busy.set(true);
		this.problem.set(null);
		const call: Observable<EWayBillActions> =
			action === 'partB'
				? this.gateway.updatePartB(documentId, this.partBWrite())
				: action === 'extend'
					? this.gateway.extendEWayBill(documentId, this.extendWrite())
					: this.gateway.cancelEWayBill(documentId, this.cancelWrite());
		try {
			const saved = await firstValueFrom(call);
			this.queryClient.setQueryData(this.key(), saved);
			this.changed.emit(saved);
			this.ref?.close();
			this.notifier.showSuccess(this.transloco.translate(`ewb_saved_${action}`));
		} catch (error) {
			const lost = lostCodeOf(error);
			if (lost) {
				this.problem.set(this.transloco.translate(lost));
				return;
			}
			const code = apiIssues(error)[0]?.message ?? 'edoc_unavailable';
			if (code === 'edoc_unavailable') this.byHand.set(true);
			this.problem.set(
				dateRefusal(error, (key, params) => this.transloco.translate(key, params ?? {})) ??
					this.problemText(code),
			);
		} finally {
			this.busy.set(false);
		}
	}

	/** A refusal in words: a closed action names why, the system's own refusal keeps its words. */
	problemText(code: string): string {
		const [head = '', rest = ''] = code.split(/:(.*)/s);
		const named = EWB_NAMED[head];
		if (named) return this.transloco.translate(named, { message: rest });
		if (head.endsWith('_closed')) return this.transloco.translate(`ewb_why_${rest}`);
		const key = `ewb_problem_${head}`;
		const text = this.transloco.translate(key);
		// A field the server refused without a code of its own (an empty place, a number too long).
		return text === key ? this.transloco.translate('ewb_problem_check') : text;
	}
}
