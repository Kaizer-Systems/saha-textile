import { Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, type Observable } from 'rxjs';

import { DELIVERY_BILL_KEYS, DeliveryBillsGateway } from '@core/accounts/delivery-bills.gateway';
import { apiProblem, rupees } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { BillParcelsPickPopup } from './bill-parcels-pick';
import { BillParcelsUploadPopup } from './bill-parcels-upload';
import { monthName } from '../accounts-overview';
import { counted, dayMonth, deliveryProblemKey } from './delivery-words';

import type { BillParcelRepeat, BillParcelRow, BillParcelsView, ParcelRowReason } from '@saha-textile/contracts';

export const PARCEL_ROW_REASONS: readonly ParcelRowReason[] = [
	'return_to_us',
	'return_pickup',
	'weight_difference',
	'cash_collection',
	'other',
];

/**
 * Split-charge brief DB1–DB2 (approved 30 Nov): "Parcels on this bill" under a delivery partner's posted bill. The
 * partner's list matched to our parcels by tracking number, parcels picked by hand, or the bill kept as one sum; rows
 * that match no parcel get a reason (Q4 A). A parcel charged for twice, on this list or on another bill, is named and
 * asks what the second charge is for. It only links: the bill's books stay as posted.
 */
@Component({
	selector: 'app-bill-parcels',
	imports: [TranslocoModule, FormsModule, RouterLink],
	templateUrl: './bill-parcels.html',
})
export class BillParcels {
	private readonly gateway = inject(DeliveryBillsGateway);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly billId = input.required<string>();
	readonly reasons = PARCEL_ROW_REASONS;
	readonly money = rupees;
	readonly day = dayMonth;
	readonly busy = signal(false);
	/** A note typed for "Other", kept until it is saved. */
	readonly notes = signal<Readonly<Record<string, string>>>({});
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	/** Linking parcels is part of entering the bill (Users and Roles round 2), so it asks what the API asks. */
	readonly canEdit = computed(() => this.auth.permissions().includes('expense_bill.create'));
	readonly query = injectQuery(() => ({
		queryKey: DELIVERY_BILL_KEYS.parcels(this.billId()),
		queryFn: () => firstValueFrom(this.gateway.parcels(this.billId())),
	}));
	/** DB3: only a bill from a partner that delivers our parcels gets the card. */
	readonly view = computed<BillParcelsView | null>(() => {
		const view = this.query.data();
		return view?.bill.deliversParcels ? view : null;
	});
	readonly oneSum = computed(() => this.view()?.match?.mode === 'one_sum');
	readonly rows = computed<readonly BillParcelRow[]>(() => {
		const match = this.view()?.match;
		return match?.mode === 'itemised' ? match.rows : [];
	});
	readonly month = computed(() => {
		const view = this.view();
		return view ? monthName(view.bill.billDate.slice(0, 7), this.lang()) : '';
	});

	private t(key: string, params: Record<string, unknown> = {}): string {
		return this.transloco.translate(key, params);
	}

	/** Above the table: whose list it is and that it only links; or what can be done before any list. */
	readonly lead = computed(() => {
		const view = this.view();
		const source = view?.match?.source;
		if (!view || !source) return this.t('bp_none');
		return this.t('bp_source', {
			partner: view.bill.supplierName,
			month: this.month(),
			file: source.fileName,
			count: source.rowCount,
		});
	});

	/** Under the table: how many rows matched or have a reason, and whether they add up to the bill. */
	readonly summary = computed(() => {
		const view = this.view();
		if (!view) return null;
		const { totals, bill } = view;
		const tax = bill.igstINR > 0 && bill.igstINR === bill.gstINR ? 'IGST' : 'GST';
		const diff = Math.abs(totals.differenceINR);
		return {
			rows: this.t(counted('bp_rows_on_bill', totals.rows), { count: totals.rows }),
			counts:
				this.t('bp_rows_matched', { matched: totals.matched, reason: totals.withReason }) +
				(totals.repeated ? this.t('bp_rows_repeated', { count: totals.repeated }) : '') +
				(totals.open ? this.t('bp_rows_open', { open: totals.open }) : ''),
			sum:
				totals.differenceINR === 0
					? this.t('bp_add_up_ok', {
							taxable: rupees(bill.taxableINR),
							tax,
							gst: rupees(bill.gstINR),
							total: rupees(bill.totalINR),
						})
					: this.t(totals.differenceINR > 0 ? 'bp_add_up_more' : 'bp_add_up_less', {
							rows: rupees(totals.rowsINR),
							diff: rupees(diff),
							taxable: rupees(bill.taxableINR),
						}),
			added: totals.differenceINR === 0,
		};
	});

	/** DB2's note: the bill counts for its month in full under its partner. */
	readonly oneSumNote = computed(() => {
		const view = this.view();
		return view
			? this.t('bp_one_sum_note', {
					taxable: rupees(view.bill.taxableINR),
					gst: rupees(view.bill.gstINR),
					month: this.month(),
					partner: view.bill.supplierName,
				})
			: '';
	});

	/** The rows whose parcel is charged for again with no reason yet, by their place in the list. */
	private readonly repeats = computed<ReadonlyMap<number, BillParcelRepeat>>(
		() => new Map((this.view()?.repeats ?? []).map((repeat) => [repeat.row, repeat])),
	);

	repeatOf(at: number): BillParcelRepeat | null {
		return this.repeats().get(at) ?? null;
	}

	/** The card's status of a row: given a reason, its parcel already charged for, matched to a parcel, or still open. */
	status(row: BillParcelRow, at: number): 'matched' | 'reason' | 'repeated' | 'open' {
		if (row.reason) return 'reason';
		if (this.repeatOf(at)) return 'repeated';
		return row.shipmentId ? 'matched' : 'open';
	}

	/** Whether the row takes a reason: it matches no parcel, or its parcel is charged for again. */
	takesReason(row: BillParcelRow, at: number): boolean {
		return !row.shipmentId || !!row.reason || !!this.repeatOf(at);
	}

	/** What a row's typed note is kept by: a repeated parcel's rows share one tracking number, so also by its place. */
	private keyOf(row: BillParcelRow, at: number): string {
		return row.shipmentId ? `${at}:${row.trackingNumber}` : row.trackingNumber;
	}

	noteOf(row: BillParcelRow, at: number): string {
		return this.notes()[this.keyOf(row, at)] ?? row.note ?? '';
	}

	setNote(row: BillParcelRow, at: number, note: string): void {
		this.notes.update((all) => ({ ...all, [this.keyOf(row, at)]: note }));
	}

	private async run(work: (view: BillParcelsView) => Observable<BillParcelsView>): Promise<void> {
		const view = this.view();
		if (!view || this.busy()) return;
		this.busy.set(true);
		try {
			this.queryClient.setQueryData(DELIVERY_BILL_KEYS.parcels(this.billId()), await firstValueFrom(work(view)));
			this.notifier.showSuccess(this.t('bp_saved'));
		} catch (error) {
			const message = apiProblem(error, this.t('ord_action_failed'));
			const key = deliveryProblemKey(message);
			this.notifier.showError(key ? this.t(key) : message);
		} finally {
			this.busy.set(false);
		}
	}

	/** Q4 A: a reason for a row that matches no parcel, or for a second charge; "Other" waits for its note. */
	giveReason(row: BillParcelRow, at: number, reason: ParcelRowReason | ''): Promise<void> {
		if (reason === 'other' && !this.noteOf(row, at).trim()) {
			this.setNote(row, at, '');
			this.pendingOther.update((all) => ({ ...all, [this.keyOf(row, at)]: true }));
			return Promise.resolve();
		}
		return this.saveReason(row, at, reason || null);
	}

	/** Rows where "Other" was picked and its note is still being typed. */
	readonly pendingOther = signal<Readonly<Record<string, boolean>>>({});

	reasonOf(row: BillParcelRow, at: number): ParcelRowReason | '' {
		return this.pendingOther()[this.keyOf(row, at)] ? 'other' : (row.reason ?? '');
	}

	saveNote(row: BillParcelRow, at: number): Promise<void> {
		return this.noteOf(row, at).trim() ? this.saveReason(row, at, 'other') : Promise.resolve();
	}

	private saveReason(row: BillParcelRow, at: number, reason: ParcelRowReason | null): Promise<void> {
		return this.run((view) =>
			this.gateway.reason(view.bill.id, {
				trackingNumber: row.trackingNumber,
				// A parcel's row is named by its place: the other charge for it has the same tracking number.
				...(row.shipmentId ? { row: at } : {}),
				reason,
				note: reason === 'other' ? this.noteOf(row, at).trim() : null,
				version: view.match?.version ?? 0,
			}),
		).then(() =>
			this.pendingOther.update((all) => {
				const next = { ...all };
				delete next[this.keyOf(row, at)];
				return next;
			}),
		);
	}

	keepOneSum(): Promise<void> {
		return this.run((view) =>
			this.gateway.mode(view.bill.id, { mode: 'one_sum', version: view.match?.version ?? null }),
		);
	}

	matchInstead(): Promise<void> {
		return this.run((view) =>
			this.gateway.mode(view.bill.id, { mode: 'itemised', version: view.match?.version ?? null }),
		);
	}

	/** DB1: the partner's list, its columns picked (remembered per partner), matched on the server. */
	async upload(): Promise<void> {
		await this.open(BillParcelsUploadPopup);
	}

	/** DB1: parcels no bill lists yet, picked with what the bill charged for each. */
	async pick(): Promise<void> {
		await this.open(BillParcelsPickPopup);
	}

	private async open(popup: typeof BillParcelsUploadPopup | typeof BillParcelsPickPopup): Promise<void> {
		const view = this.view();
		if (!view) return;
		const modal = this.modals.open(popup, { centered: true, size: 'lg', windowClass: 'theme-modal' });
		// The pick popup loads its parcels while it is open and shows its own failure, so nothing waits on it here.
		void (modal.componentInstance as BillParcelsUploadPopup | BillParcelsPickPopup).start(view);
		const saved = (await modal.result.catch(() => null)) as BillParcelsView | null;
		if (saved) {
			this.queryClient.setQueryData(DELIVERY_BILL_KEYS.parcels(this.billId()), saved);
			this.notifier.showSuccess(this.t('bp_saved'));
		}
	}
}
