import { Component, computed, effect, inject, signal, viewChildren } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { gstStateName } from '@saha-textile/core-domain/company';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { selfInvoiceTax } from '@saha-textile/core-domain/self-invoice';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, Select2OptionDirective, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom, map, type Observable } from 'rxjs';

import { SELF_INVOICE_KEYS, SelfInvoicesGateway } from '@core/accounts/self-invoices.gateway';
import { SELF_INVOICE, purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { apiIssueParams, apiIssues, shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { askAgain, openedByQuery } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import { monthLabel } from '@features/payroll/payroll-format';
import { parseRupees } from '@features/purchasing/shared/payment-popup';
import { askReason } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';
import { injectLocationReach } from '@shared/util/location-reach';

import { rupees } from './ledger-helpers';

import type { SelfInvoice, SelfInvoiceWrite } from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

const daysFrom = (from: string, to: string) =>
	Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * D2 "Record a reverse-charge supply", as drawn: the 30-day banner (Rule 47A), suppliers without a GSTIN and, for the
 * services we pay the GST on whoever supplies them (NB-09), those with one; "What" from the reverse-charge list for the
 * day received, the tax we pay worked out as typed, and what Issue changes.
 *
 * "Received at" (Users and Roles round 3; audit A-02): the location that received the service, one the person works
 * at. Its GST registration is the one the self-invoice is made under, so the place of supply and the tax shown follow
 * it. The server never picks one (`location_needed`), so the form asks whenever the person works at two or more
 * locations and the header pill is not on one of them; someone who works at one location is simply there.
 */
@Component({
	selector: 'app-self-invoice-form',
	imports: [
		ActsAtDirective,
		DateBox,
		NumberDirective,
		PageWrapper,
		ReadFailed,
		RecordMissing,
		Select2,
		Select2OptionDirective,
		TranslocoModule,
		FormsModule,
	],
	templateUrl: './self-invoice-form.html',
})
export class SelfInvoiceFormPage {
	private readonly gateway = inject(SelfInvoicesGateway);
	private readonly router = inject(Router);
	private readonly notifier = inject(NotificationService);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
	get today(): string {
		return todayInIndia();
	}
	readonly reach = injectLocationReach();
	/** What staff picked, or a draft's own location; null until then, when the form starts where the person is. */
	private readonly pickedLocation = signal<string | null>(null);
	/** Received at: the location picked, else the pill's when the person works there, else their only location. */
	readonly locationId = computed(() => this.pickedLocation() ?? this.reach.startAt() ?? '');
	/** The locations the person works at, and a draft's own location when it is one they can only look at. */
	readonly locationOptions = computed<Select2Data>(() => {
		const rows = this.reach.worksAt().map((l) => ({ value: l.id, label: `${l.name} (${l.shortCode})` }));
		const at = this.locationId();
		if (at && !rows.some((row) => row.value === at)) rows.push({ value: at, label: this.reach.nameOf(at) || at });
		return rows;
	});
	readonly supplierId = signal('');
	readonly ruleKey = signal('');
	readonly forMonth = signal('');
	readonly receivedOn = signal('');
	readonly taxable = signal('');
	readonly busy = signal(false);
	readonly version = signal<number | null>(null);
	private readonly dayBoxes = viewChildren(DateBox);
	/** A draft's own days, which stay whatever the limits say now. */
	readonly savedDays = signal<Pick<SelfInvoice, 'forMonth' | 'receivedOn'> | null>(null);
	/** It is for a month up to the one the supply was received in. */
	readonly supplied = computed((): DateThing[] => [{ event: 'supplied', on: this.receivedOn() }]);
	readonly inr = (value: number) => rupees(Math.round(value * 100));

	readonly draft = injectQuery(() => ({
		queryKey: SELF_INVOICE_KEYS.one(this.id()),
		queryFn: () => firstValueFrom(this.gateway.get(this.id())),
		enabled: !!this.id(),
		retry: askAgain,
	}));
	/** The draft in the address: what is typed before it is read would be saved, or issued, in its place. */
	readonly opened = openedByQuery(() => !!this.id(), this.draft);
	readonly options = injectQuery(() => ({
		queryKey: SELF_INVOICE_KEYS.form(this.receivedOn(), this.locationId()),
		queryFn: () => firstValueFrom(this.gateway.form(this.receivedOn(), this.locationId())),
		// Without a location the server has no State to work the tax in, and answers `location_needed`.
		enabled: !!this.receivedOn() && !!this.locationId(),
	}));

	constructor() {
		effect(() => {
			const draft = this.draft.data();
			if (draft && this.version() === null) this.fill(draft);
		});
	}

	/** A draft opened again: its own values on the form. */
	fill(draft: SelfInvoice): void {
		this.pickedLocation.set(draft.locationId);
		this.supplierId.set(draft.supplierId);
		this.ruleKey.set(draft.rule.key);
		this.forMonth.set(draft.forMonth);
		this.receivedOn.set(draft.receivedOn);
		this.taxable.set(String(draft.taxableINR));
		this.version.set(draft.version);
		this.savedDays.set(draft);
	}

	readonly supplier = computed(() => this.options.data()?.suppliers.find((s) => s.id === this.supplierId()) ?? null);
	/** NB-09: what a supplier registered for GST can supply here: the services we pay the GST on whoever supplies them. */
	readonly choices = computed(() =>
		(this.options.data()?.choices ?? []).filter(
			(c) => !this.supplier()?.registered || (c.supplier === 'any' && c.registeredPaper !== 'supplier_bill'),
		),
	);
	readonly choice = computed(() => this.choices().find((c) => c.key === this.ruleKey()) ?? null);
	readonly placeOfSupply = computed(() => this.options.data()?.placeOfSupply ?? '');
	readonly placeName = computed(() => {
		const code = this.placeOfSupply();
		return code ? `${gstStateName(code) ?? code} (${code})` : '—';
	});
	readonly interState = computed(() => !!this.supplier() && this.supplier()?.stateCode !== this.placeOfSupply());
	readonly taxableValue = computed(() => parseRupees(this.taxable()));
	readonly tax = computed(() =>
		selfInvoiceTax(this.taxableValue() ?? 0, this.choice()?.ratePercent ?? 0, this.interState()),
	);
	readonly halfRate = computed(() => (this.choice()?.ratePercent ?? 0) / 2);
	/**
	 * Rule 47A's clock: the last day the API reads from RS-GST for the day received (no copy of the days here, owner
	 * lock), and the days left (negative once late); no last day while no limit is in force.
	 */
	readonly clock = computed(() => {
		const by = this.options.data()?.dueBy ?? null;
		return { by, left: by ? daysFrom(this.today, by) : 0 };
	});
	readonly canPost = computed(() => this.auth.permissions().includes('accounts.post'));
	readonly ready = computed(
		() =>
			this.canPost() &&
			!this.opened.waiting() &&
			!this.busy() &&
			!!this.locationId() &&
			!!this.supplier() &&
			!!this.choice() &&
			(this.taxableValue() ?? 0) > 0 &&
			!!this.forMonth() &&
			!!this.receivedOn() &&
			!this.dayBoxes().some((box) => box.invalid()),
	);

	/** A service the supplier chosen can't supply here is picked again. */
	chooseSupplier(id: string): void {
		this.supplierId.set(id);
		if (!this.choice()) this.ruleKey.set('');
	}

	pickLocation(event: Select2UpdateEvent): void {
		this.pickedLocation.set(typeof event.value === 'string' && event.value ? event.value : null);
	}

	day(iso: string): string {
		return shortDate(iso);
	}

	private write(): SelfInvoiceWrite {
		return {
			supplierId: this.supplierId(),
			ruleKey: this.ruleKey(),
			forMonth: this.forMonth(),
			receivedOn: this.receivedOn(),
			taxableINR: this.taxableValue() ?? 0,
			locationId: this.locationId(),
			version: this.version(),
		};
	}

	private async persist(): Promise<SelfInvoice> {
		const id = this.id();
		const saved = await firstValueFrom(
			id ? this.gateway.save(id, this.write()) : this.gateway.create(this.write()),
		);
		this.version.set(saved.version);
		return saved;
	}

	private async run(work: () => Promise<void>): Promise<void> {
		this.busy.set(true);
		try {
			await work();
		} catch (error) {
			this.notifier.showError(this.problem(error));
		} finally {
			this.busy.set(false);
		}
	}

	/** A refusal in words. */
	private problem(error: unknown): string {
		return purchaseRefusal(error, this.transloco, SELF_INVOICE);
	}

	/**
	 * Issues it. When another self-invoice of the same supplier, rule and month is already issued, the pop-up names it and
	 * asks why this is a supply of its own; the reason goes with the issue. Null when it was closed: nothing is issued.
	 */
	private async issueOrSayWhy(
		supply: { supplier: string; what: string; month: string },
		issue: (sameMonthReason?: string) => Observable<SelfInvoice>,
	): Promise<SelfInvoice | null> {
		try {
			return await firstValueFrom(issue());
		} catch (error) {
			if (apiIssues(error)[0]?.code !== 'self_invoice_same_month') throw error;
			return (await askReason(this.modals, {
				title: 'si_same_title',
				body: 'si_same_body',
				params: {
					...supply,
					number: apiIssueParams(error)['number'],
					month: monthLabel(supply.month, this.transloco.getActiveLang()),
				},
				label: 'reason',
				help: 'si_same_help',
				confirm: 'si_same_confirm',
				act: (reason) =>
					firstValueFrom(issue(reason)).catch((again: unknown) => {
						throw { error: { message: this.problem(again) } };
					}),
			})) as SelfInvoice | null;
		}
	}

	private async issueDraft(): Promise<SelfInvoice | null> {
		const { id, version, supplierName, rule, forMonth } = await this.persist();
		return this.issueOrSayWhy({ supplier: supplierName, what: rule.name, month: forMonth }, (reason) =>
			this.gateway.issue(id, version, reason),
		);
	}

	private issueNew(): Promise<SelfInvoice | null> {
		const write = this.write();
		const supply = {
			supplier: this.supplier()?.name ?? '',
			what: this.choice()?.name ?? '',
			month: write.forMonth,
		};
		return this.issueOrSayWhy(supply, (sameMonthReason) =>
			this.gateway.createIssued(sameMonthReason ? { ...write, sameMonthReason } : write),
		);
	}

	save(): Promise<void> {
		return this.run(async () => {
			const saved = await this.persist();
			this.notifier.showSuccess(this.transloco.translate('si_saved'));
			if (!this.id()) await this.router.navigate(['/accounts/self-invoices', saved.id, 'edit']);
		});
	}

	/** A draft opened again is saved, then issued. A new one is made and issued in one step: refused, it leaves no draft. */
	issue(): Promise<void> {
		return this.run(async () => {
			const issued = this.id() ? await this.issueDraft() : await this.issueNew();
			if (!issued) return;
			this.notifier.showSuccess(this.transloco.translate('si_issued', { number: issued.number }));
			await this.router.navigate(['/accounts/self-invoices', issued.id]);
		});
	}
}
