import { Component, computed, inject, signal, viewChildren } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { dayAfter, monthEnd, monthPlus } from '@saha-textile/core-domain/days';
import { firstValueFrom } from 'rxjs';

import { yearStartMonth } from '@core/accounts/company-year';
import { GovCorrectionsGateway, govCorrectionProblemKey } from '@core/accounts/gov-corrections.gateway';
import { LocationsGateway, worksAtRows, type LocationRow } from '@core/locations/locations.gateway';
import { apiProblem } from '@core/purchasing/purchasing-format';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import { toPaise } from '../ledger-helpers';
import { FORMS_BY_TAX, ORDER_FORMS } from './gov-correction-words';

import type {
	GovCorrection,
	GovCorrectionForm as FormKind,
	GovCorrectionPeriod,
	GovCorrectionReturn,
	GovCorrectionRow,
	GovCorrectionTax,
	GovCorrectionWrite,
} from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

type Status = NonNullable<GovCorrectionWrite['status']>;
const rupeesOf = (paise: number) => (paise ? String(paise / 100) : '');
const two = (month: number) => String(month).padStart(2, '0');

/**
 * Add a correction, or change one (E7): the tax and the form or order, who found it, the period it belongs to and the
 * return, the order's date and reference, what was wrong, the demand split into tax, interest, late fee and penalty,
 * the location its entries post at (hidden when there is one), and where it stands, with the appeal when under appeal.
 */
@Component({
	selector: 'app-gov-correction-form',
	imports: [DateBox, NumberDirective, TranslocoModule, FormsModule],
	templateUrl: './gov-correction-form.html',
})
export class GovCorrectionFormPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(GovCorrectionsGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly transloco = inject(TranslocoService);

	readonly taxes: readonly GovCorrectionTax[] = ['gst', 'income_tax', 'tds'];
	readonly returns: readonly GovCorrectionReturn[] = [
		'GSTR-1',
		'GSTR-3B',
		'GSTR-9',
		'TDS return',
		'Income-tax return',
	];
	readonly statuses: readonly Status[] = ['open', 'correction_filed', 'under_appeal', 'closed'];
	private readonly dayBoxes = viewChildren(DateBox);

	readonly editing = signal<GovCorrection | null>(null);
	readonly locations = signal<LocationRow[]>([]);
	readonly tax = signal<GovCorrectionTax>('gst');
	readonly form = signal<FormKind>('drc03');
	readonly foundBy = signal<'us' | 'department'>('us');
	readonly periodKind = signal<GovCorrectionPeriod['kind']>('month');
	readonly year = signal('');
	readonly quarter = signal(1);
	readonly month = signal('');
	readonly returnType = signal<GovCorrectionReturn | ''>('');
	readonly orderDate = signal('');
	readonly orderReference = signal('');
	readonly whatWasWrong = signal('');
	readonly taxAmount = signal('');
	readonly interest = signal('');
	readonly lateFee = signal('');
	readonly penalty = signal('');
	readonly locationId = signal('');
	readonly status = signal<Status>('open');
	readonly appealOn = signal('');
	readonly appealNote = signal('');
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);

	readonly forms = computed(() => FORMS_BY_TAX[this.tax()]);
	readonly isOrder = computed(() => ORDER_FORMS.includes(this.form()));
	readonly choosesLocation = computed(() => this.locations().length > 1);
	readonly period = computed((): GovCorrectionPeriod => {
		const kind = this.periodKind();
		if (kind === 'month') return { kind, month: this.month() };
		if (kind === 'quarter') return { kind, year: this.year().trim(), quarter: this.quarter() };
		return { kind, year: this.year().trim() };
	});
	readonly demandPaise = computed(
		() => toPaise(this.taxAmount()) + toPaise(this.interest()) + toPaise(this.lateFee()) + toPaise(this.penalty()),
	);
	/** The month as saved, which stays whatever the limits say now. */
	readonly savedMonth = computed(() => {
		const period = this.editing()?.period;
		return period?.kind === 'month' ? period.month : null;
	});
	/** An order comes after the period it is about, the year's boundaries by the company's own year. */
	readonly periodOver = computed((): DateThing[] => {
		const period = this.period();
		if (!this.periodOk()) return [{ event: 'period_over', on: null }];
		const first = period.kind === 'month' ? period.month : `${period.year.slice(0, 4)}-${two(yearStartMonth())}`;
		const months = period.kind === 'year' ? 12 : period.kind === 'quarter' ? 3 * period.quarter : 1;
		return [{ event: 'period_over', on: dayAfter(monthEnd(monthPlus(first, months - 1))) }];
	});
	/** An appeal comes after the order it is against. */
	readonly ordered = computed((): DateThing[] => [{ event: 'assessed', on: this.orderDate() || null }]);
	private readonly periodOk = computed(() => {
		const period = this.period();
		return period.kind === 'month' ? /^\d{4}-\d{2}$/.test(period.month) : /^\d{4}(-\d{2})?$/.test(period.year);
	});
	readonly canSave = computed(() => {
		return (
			!this.busy() &&
			this.periodOk() &&
			!this.dayBoxes().some((box) => box.invalid()) &&
			!!this.whatWasWrong().trim() &&
			this.demandPaise() > 0 &&
			!!this.locationId() &&
			(!this.isOrder() || !!this.orderDate()) &&
			(this.status() !== 'under_appeal' || !!this.appealOn())
		);
	});

	/** Opens empty (Add a correction) or with a correction to change; the locations the person may see are read here. */
	async start(correction: GovCorrection | null = null): Promise<void> {
		this.editing.set(correction);
		// A correction is made at a location the person works at.
		const locations = worksAtRows(await firstValueFrom(this.locationsGateway.list()));
		this.locations.set(locations);
		this.locationId.set(correction?.locationId ?? locations[0]?.id ?? '');
		if (!correction) return;
		this.tax.set(correction.tax);
		this.form.set(correction.form);
		this.foundBy.set(correction.foundBy);
		const period = correction.period;
		this.periodKind.set(period.kind);
		if (period.kind === 'month') this.month.set(period.month);
		else this.year.set(period.year);
		if (period.kind === 'quarter') this.quarter.set(period.quarter);
		this.returnType.set(correction.returnType ?? '');
		this.orderDate.set(correction.order?.date ?? '');
		this.orderReference.set(correction.order?.reference ?? '');
		this.whatWasWrong.set(correction.whatWasWrong);
		this.taxAmount.set(rupeesOf(correction.demand.taxPaise));
		this.interest.set(rupeesOf(correction.demand.interestPaise));
		this.lateFee.set(rupeesOf(correction.demand.lateFeePaise));
		this.penalty.set(rupeesOf(correction.demand.penaltyPaise));
		this.status.set(correction.status === 'paid' ? 'open' : correction.status);
		this.appealOn.set(correction.appeal?.filedOn ?? '');
		this.appealNote.set(correction.appeal?.note ?? '');
	}

	/** A tax keeps the form when it may use it, otherwise its first. */
	setTax(tax: GovCorrectionTax): void {
		this.tax.set(tax);
		if (!FORMS_BY_TAX[tax].includes(this.form())) this.form.set(FORMS_BY_TAX[tax][0] as FormKind);
	}

	write(): GovCorrectionWrite {
		const order = this.isOrder() ? { date: this.orderDate(), reference: this.orderReference().trim() } : null;
		return {
			tax: this.tax(),
			form: this.form(),
			period: this.period(),
			returnType: this.returnType() || null,
			foundBy: this.foundBy(),
			order,
			whatWasWrong: this.whatWasWrong().trim(),
			demand: {
				taxPaise: toPaise(this.taxAmount()),
				interestPaise: toPaise(this.interest()),
				lateFeePaise: toPaise(this.lateFee()),
				penaltyPaise: toPaise(this.penalty()),
			},
			status: this.status(),
			appeal:
				this.status() === 'under_appeal' ? { filedOn: this.appealOn(), note: this.appealNote().trim() } : null,
			locationId: this.locationId(),
			version: this.editing()?.version ?? null,
		};
	}

	async save(): Promise<void> {
		if (!this.canSave()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			const editing = this.editing();
			const saved: GovCorrectionRow = await firstValueFrom(
				editing ? this.gateway.edit(editing.id, this.write()) : this.gateway.record(this.write()),
			);
			this.modal.close(saved);
		} catch (error) {
			const message = apiProblem(error, this.transloco.translate('ord_action_failed'));
			const key = govCorrectionProblemKey(message);
			this.error.set(key ? this.transloco.translate(key) : message);
		} finally {
			this.busy.set(false);
		}
	}
}
