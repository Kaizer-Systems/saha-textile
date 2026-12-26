import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { DELIVERY_BILL_KEYS, DeliveryBillsGateway } from '@core/accounts/delivery-bills.gateway';
import { rupees } from '@core/purchasing/purchasing-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { PeriodPicker, type PeriodChoice, type PeriodPreset } from '@shared/ui/period-picker/period-picker';
import { revealOpened } from '@shared/utils/reveal-opened';

import { accountsHint, accountsRange } from '../accounts-period';
import { monthName } from '../accounts-overview';
import { counted, dayMonth } from './delivery-words';

import type { ShippingMonthBill, ShippingMonthParcel } from '@saha-textile/contracts';

/**
 * Split-charge brief MS1 (approved 30 Nov, Q5 A): Accounts › "Shipping: charged and paid". For the month picked, the
 * delivery charged on our tax invoices (split charges too) and its output GST against delivery partners' bills and
 * their input GST, by partner and by parcel, with the parcels no bill covers yet. Reads the books; posts nothing.
 */
@Component({
	selector: 'app-shipping-month-page',
	imports: [PageWrapper, TranslocoModule, RouterLink, PeriodPicker, ExportMenu],
	templateUrl: './shipping-month-page.html',
})
export class ShippingMonthPage {
	private readonly gateway = inject(DeliveryBillsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	readonly months: readonly PeriodPreset[] = ['this_month', 'last_month'];
	readonly hint = accountsHint;
	readonly money = rupees;
	readonly day = dayMonth;
	readonly counted = counted;
	readonly month = signal(accountsRange({ period: 'this_month' }).from.slice(0, 7));
	/** The parcels no bill covers yet, opened from the warning. */
	readonly showUnbilled = signal(false);

	/** "Show them" at the end of the page opens the list below it: it comes into view (ib-off). */
	toggleUnbilled(): void {
		this.showUnbilled.set(!this.showUnbilled());
		revealOpened(document, 'ms_unbilled_list', { focus: false });
	}

	readonly query = injectQuery(() => ({
		queryKey: DELIVERY_BILL_KEYS.month(this.month()),
		queryFn: () => firstValueFrom(this.gateway.month(this.month())),
	}));

	readonly monthLabel = computed(() => `${monthName(this.month(), this.lang())} ${this.month().slice(0, 4)}`);

	private t(key: string, params: Record<string, unknown> = {}): string {
		return this.transloco.translate(key, params);
	}

	/** The four tiles: charged, paid, what shipping cost us, and the GST on each side. */
	readonly tiles = computed(() => {
		const view = this.query.data();
		if (!view) return null;
		const gstIn = view.paid.gstINR;
		const gstOut = view.charged.gstINR;
		return {
			charged: rupees(view.charged.taxableINR),
			chargedLine: this.t('ms_tile_charged_line', { gst: rupees(gstOut) }),
			paid: rupees(view.paid.taxableINR),
			paidLine: this.t('ms_tile_paid_line', { gst: rupees(gstIn) }),
			net: rupees(Math.abs(view.netINR)),
			netLine: this.t(view.netINR >= 0 ? 'ms_tile_net_line' : 'ms_tile_net_line_ahead'),
			gst: rupees(Math.abs(Math.round((gstIn - gstOut) * 100) / 100)),
			gstLine: this.t(gstIn >= gstOut ? 'ms_tile_gst_more_in' : 'ms_tile_gst_more_out', {
				in: rupees(gstIn),
				out: rupees(gstOut),
			}),
		};
	});

	/** "Parcels on bills": matched rows of all rows; a one-sum bill and one not matched yet show none. */
	parcelsOn(bill: ShippingMonthBill): string {
		return bill.mode === 'itemised' ? this.t('ms_rows_of', { matched: bill.matched, rows: bill.rows }) : '—';
	}

	howMatched(bill: ShippingMonthBill): string {
		if (bill.mode !== 'itemised') return this.t(`ms_how_${bill.mode}`);
		const how = bill.withReason
			? this.t(counted('ms_how_itemised_reason', bill.withReason), { count: bill.withReason })
			: this.t('ms_how_itemised');
		return bill.repeated ? how + this.t('bp_rows_repeated', { count: bill.repeated }) : how;
	}

	/** What the customer was charged: "₹150 (split)" for a split's extra charge, "(split, due)" until it is billed. */
	charged(parcel: ShippingMonthParcel): string {
		if (parcel.chargedINR === null) return '—';
		const amount = rupees(parcel.chargedINR);
		return parcel.split ? this.t(`ms_split_${parcel.split}`, { amount }) : amount;
	}

	onBill(parcel: ShippingMonthParcel): string {
		if (parcel.oneSum) return this.t('ms_one_sum_cell');
		return parcel.onBillINR === null ? '—' : rupees(parcel.onBillINR);
	}

	/** Charged less what the bill says; only when both are known. */
	difference(parcel: ShippingMonthParcel): string {
		if (parcel.chargedINR === null || parcel.onBillINR === null) return '—';
		return this.signed(Math.round((parcel.chargedINR - parcel.onBillINR) * 100) / 100);
	}

	/** An amount that can be below zero, with a true minus sign: a credit note on an earlier bill can leave one. */
	signed(amountINR: number): string {
		return amountINR < 0 ? `−${rupees(-amountINR)}` : rupees(amountINR);
	}

	/** Sent in the month and on no bill, not even one kept as one sum. */
	readonly unbilled = computed(() =>
		(this.query.data()?.parcels ?? []).filter(
			(parcel) => parcel.sentOn !== null && parcel.onBillINR === null && !parcel.oneSum,
		),
	);

	setMonth(choice: PeriodChoice): void {
		this.month.set(accountsRange(choice).from.slice(0, 7));
		this.showUnbilled.set(false);
	}

	/** Export: the by-parcel table, as the other accounts pages export theirs. */
	readonly exportSource = async (): Promise<ExportSource> => {
		const view = await firstValueFrom(this.gateway.month(this.month()));
		return {
			fileName: `shipping-${view.month}`,
			title: this.t('ms_title'),
			header: [
				this.t('ms_col_parcel'),
				this.t('ms_col_sent'),
				this.t('ms_col_partner'),
				this.t('ms_col_charged'),
				this.t('ms_col_on_bill'),
				this.t('ms_col_difference'),
			],
			rows: view.parcels.map((parcel) => [
				parcel.parcelNumber,
				parcel.sentOn ?? this.t('ms_not_sent'),
				parcel.partner ?? '—',
				this.charged(parcel),
				this.onBill(parcel),
				this.difference(parcel),
			]),
			filters: [{ label: this.t('ms_month'), value: this.monthLabel() }],
			area: 'accounts',
		};
	};
}
