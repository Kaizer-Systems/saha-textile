import { NgTemplateOutlet } from '@angular/common';
import { Component, TemplateRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Option } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { PAYROLL_KEYS, PayrollGateway } from '@core/accounts/payroll.gateway';
import {
	COMMISSION_KEY,
	CommissionGateway,
	commissionProblemText,
	injectCommissionWhereQuery,
} from '@core/commission/commission.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { askConfirm } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { FormFields } from '@shared/ui/form-fields/form-fields';

import type { AdminCommissionWhere, CommissionExceptionWrite } from '@saha-textile/contracts';

/** A shop's row as edited on the page. */
interface ShopDraft {
	locationId: string;
	name: string;
	enabled: boolean;
	ruleSetId: string | null;
	since: string | null;
}

/** The exception pop-up as edited. */
interface ExceptionDraft {
	id: string | null;
	kind: 'employee' | 'designation';
	employeeId: string;
	designation: string;
	/** '' is every shop. */
	locationId: string;
	/** A rule set's id, or `none` for No commission. */
	choice: string;
	note: string;
}

type ExceptionRow = AdminCommissionWhere['exceptions'][number];
const NO_COMMISSION = 'none';

/**
 * Settings › Commission rules › Where commission rules apply (Salesman and commission brief, pictures b2 and f1; owner
 * 23 Dec 2026). On top, the Sales commission switch for the whole business (R3-1): off, nothing new is worked out, the
 * shops and exceptions stay as they were and are greyed out, and every counter sale still asks for its salesman. Then
 * each shop with a counter: its own switch (commission per location) and its rule set; exceptions for one person or a
 * designation; and which rule wins. Reading needs a payroll permission; every change needs Pay payroll (payroll.post,
 * S13), so without it the page is read only.
 */
@Component({
	selector: 'app-where-commission-applies',
	templateUrl: './where-commission-applies.html',
	imports: [PageWrapper, FormFields, FormsModule, NgTemplateOutlet, RouterLink, Select2, TranslocoModule],
})
export class WhereCommissionApplies {
	private readonly gateway = inject(CommissionGateway);
	private readonly payroll = inject(PayrollGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly modals = inject(NgbModal);
	private readonly auth = inject(AuthStore);

	readonly where = injectCommissionWhereQuery();
	readonly canChange = computed(() => this.auth.permissions().includes('payroll.post'));
	/** A person's exception picks from the employees list, which the Accounts permission reads. */
	readonly canPickPerson = computed(() => this.auth.permissions().includes('accounts.index'));
	readonly employees = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.employees,
		queryFn: () => firstValueFrom(this.payroll.employees()),
		enabled: this.canChange() && this.canPickPerson(),
	}));

	readonly on = computed(() => this.where.data()?.settings.enabled ?? false);
	readonly shops = signal<ShopDraft[]>([]);
	readonly saving = signal(false);
	readonly draft = signal<ExceptionDraft | null>(null);
	private readonly popup = viewChild<TemplateRef<unknown>>('exceptionPopup');
	private openPopup: NgbModalRef | null = null;

	/** Rule sets a shop or an exception can use: those made active, with the version in force ("… · V1"). */
	readonly ruleSetOptions = computed<Select2Option[]>(() => [
		{ value: '', label: this.transloco.translate('ship_choose_rule_set') },
		...this.activeRuleSets().map((r) => ({ value: r.id, label: this.ruleSetLabel(r.name, r.activeVersion) })),
	]);
	readonly choiceOptions = computed<Select2Option[]>(() => [
		...this.activeRuleSets().map((r) => ({ value: r.id, label: this.ruleSetLabel(r.name, r.activeVersion) })),
		{ value: NO_COMMISSION, label: this.transloco.translate('scm_no_commission') },
	]);
	readonly shopOptions = computed<Select2Option[]>(() => [
		{ value: '', label: this.transloco.translate('scm_every_shop') },
		...(this.where.data()?.shops ?? []).map((s) => ({ value: s.locationId, label: s.name })),
	]);
	readonly designationOptions = computed<Select2Option[]>(() =>
		(this.where.data()?.designations ?? []).map((d) => ({ value: d, label: d })),
	);
	readonly personOptions = computed<Select2Option[]>(() =>
		(this.employees.data() ?? [])
			.filter((e) => !e.leftOn)
			.map((e) => ({ value: e.id, label: [e.name, e.code].filter((part) => !!part).join(' · ') })),
	);

	/** Something on the shops table differs from what is saved. */
	readonly changed = computed(() => {
		const saved = this.where.data()?.shops ?? [];
		return this.shops().some((shop) => {
			const before = saved.find((s) => s.locationId === shop.locationId);
			return !before || before.enabled !== shop.enabled || before.ruleSetId !== shop.ruleSetId;
		});
	});
	/** A shop with commission on needs its rule set. */
	readonly missing = computed(() => this.shops().some((shop) => shop.enabled && !shop.ruleSetId));
	readonly draftValid = computed(() => {
		const draft = this.draft();
		if (!draft || !draft.choice) return false;
		return draft.kind === 'employee' ? !!draft.employeeId : !!draft.designation;
	});

	constructor() {
		effect(() => {
			const data = this.where.data();
			if (data)
				this.shops.set(
					data.shops.map(({ locationId, name, enabled, ruleSetId, since }) => ({
						locationId,
						name,
						enabled,
						ruleSetId,
						since,
					})),
				);
		});
	}

	private activeRuleSets() {
		return (this.where.data()?.ruleSets ?? []).filter((r) => r.activeVersion !== null);
	}

	ruleSetLabel(name: string | null, version: number | null): string {
		if (!name) return '—';
		return version === null ? name : `${name} · V${version}`;
	}

	day(value: string | null | undefined): string {
		return shortDate(value);
	}

	/** "Anindita Roy · E003 · Hindustan Park shop", or "Designation: Store manager · every shop". */
	appliesTo(row: ExceptionRow): string {
		const target = row.exception.target;
		const who =
			target.kind === 'employee'
				? [row.employeeName ?? target.employeeId, row.employeeCode].filter((part) => !!part).join(' · ')
				: this.transloco.translate('scm_exception_designation', { designation: target.designation });
		return `${who} · ${row.locationName ?? this.transloco.translate('scm_every_shop_lower')}`;
	}

	choiceLabel(row: ExceptionRow): string {
		return row.exception.choice.kind === 'none'
			? this.transloco.translate('scm_no_commission')
			: this.ruleSetLabel(row.ruleSetName, row.activeVersion);
	}

	/** The business switch: asked first, then saved at once (its own route, with who and when kept). */
	async toggle(input: HTMLInputElement): Promise<void> {
		const data = this.where.data();
		const enabled = input.checked;
		// The switch shows what is saved until the answer is yes and the save went through.
		input.checked = !enabled;
		if (!data || this.saving()) return;
		const yes = await askConfirm(this.modals, {
			icon: 'ri-percent-line',
			title: enabled ? 'scm_switch_on_title' : 'scm_switch_off_title',
			body: enabled ? 'scm_switch_on_body' : 'scm_switch_off_body',
			yes: enabled ? 'scm_switch_on_yes' : 'scm_switch_off_yes',
		});
		if (!yes) return;
		this.saving.set(true);
		this.gateway.setSwitch({ enabled, revision: data.settings.revision }).subscribe({
			next: () => this.saved(enabled ? 'scm_switched_on' : 'scm_switched_off'),
			error: (error: unknown) => this.failed(error),
		});
	}

	patchShop(locationId: string, change: Partial<Pick<ShopDraft, 'enabled' | 'ruleSetId'>>): void {
		this.shops.update((shops) => shops.map((s) => (s.locationId === locationId ? { ...s, ...change } : s)));
	}

	saveShops(): void {
		const data = this.where.data();
		if (!data || this.saving() || this.missing()) return;
		this.saving.set(true);
		this.gateway
			.saveShops({
				shops: this.shops().map(({ locationId, enabled, ruleSetId }) => ({ locationId, enabled, ruleSetId })),
				revision: data.settings.revision,
			})
			.subscribe({
				next: () => this.saved('scm_shops_saved'),
				error: (error: unknown) => this.failed(error),
			});
	}

	add(): void {
		this.edit(null);
	}

	edit(row: ExceptionRow | null): void {
		const exception = row?.exception ?? null;
		this.draft.set(
			exception
				? {
						id: exception.id,
						kind: exception.target.kind,
						employeeId: exception.target.kind === 'employee' ? exception.target.employeeId : '',
						designation: exception.target.kind === 'designation' ? exception.target.designation : '',
						locationId: exception.locationId ?? '',
						choice: exception.choice.kind === 'ruleSet' ? exception.choice.ruleSetId : NO_COMMISSION,
						note: exception.note,
					}
				: {
						id: null,
						kind: this.canPickPerson() ? 'employee' : 'designation',
						employeeId: '',
						designation: '',
						locationId: '',
						choice: '',
						note: '',
					},
		);
		const popup = this.popup();
		if (popup)
			this.openPopup = this.modals.open(popup, {
				centered: true,
				size: 'lg',
				windowClass: 'theme-modal',
				ariaLabelledBy: 'scm_exception_title',
			});
	}

	patch(change: Partial<ExceptionDraft>): void {
		this.draft.update((draft) => (draft ? { ...draft, ...change } : draft));
	}

	/** The person an exception being changed names, when the employees list can't be read. */
	personName(draft: ExceptionDraft): string {
		const row = this.where.data()?.exceptions.find((e) => e.exception.id === draft.id);
		return [row?.employeeName ?? draft.employeeId, row?.employeeCode].filter((part) => !!part).join(' · ');
	}

	saveException(): void {
		const draft = this.draft();
		if (!draft || !this.draftValid() || this.saving()) return;
		const body: CommissionExceptionWrite = {
			target:
				draft.kind === 'employee'
					? { kind: 'employee', employeeId: draft.employeeId }
					: { kind: 'designation', designation: draft.designation },
			locationId: draft.locationId || null,
			choice: draft.choice === NO_COMMISSION ? { kind: 'none' } : { kind: 'ruleSet', ruleSetId: draft.choice },
			note: draft.note.trim(),
		};
		this.saving.set(true);
		this.gateway.saveException(draft.id, body).subscribe({
			next: () => {
				this.openPopup?.close();
				this.saved('ship_exception_saved');
			},
			error: (error: unknown) => this.failed(error),
		});
	}

	async remove(row: ExceptionRow): Promise<void> {
		const yes = await askConfirm(this.modals, {
			icon: 'ri-delete-bin-line',
			title: 'ship_exception_delete_title',
			body: 'scm_exception_delete_body',
			params: { who: this.appliesTo(row) },
			yes: 'delete',
		});
		if (!yes) return;
		this.gateway.removeException(row.exception.id).subscribe({
			next: () => this.saved('ship_exception_deleted'),
			error: (error: unknown) => this.failed(error),
		});
	}

	private saved(key: string): void {
		this.saving.set(false);
		this.notifier.showSuccess(this.transloco.translate(key));
		void this.queryClient.invalidateQueries({ queryKey: COMMISSION_KEY });
	}

	private failed(error: unknown): void {
		this.saving.set(false);
		this.notifier.showError(commissionProblemText(error, this.transloco));
		// A refused save may mean the page is behind: read it again.
		void this.queryClient.invalidateQueries({ queryKey: COMMISSION_KEY });
	}
}
