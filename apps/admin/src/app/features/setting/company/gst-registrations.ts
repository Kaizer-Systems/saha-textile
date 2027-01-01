import { Component, computed, inject, Injector, signal, viewChildren } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import {
	type GstRegistration,
	type GstRegistrationTerms,
	type GstReturnScheme,
	type GstTaxpayerKind,
} from '@saha-textile/contracts';
import { gstStateName, gstinProblem, termsOn, termsProblems, turnoverChecks } from '@saha-textile/core-domain/company';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { apiProblem } from '@core/purchasing/purchasing-format';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { SHIPPING_KEY, ShippingGateway } from '@core/shipping/shipping.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { askConfirm } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { DetailChanges } from '@shared/components/detail-change/detail-changes';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { revealOpened } from '@shared/utils/reveal-opened';

import { homeGstinAsk, movesHomeGstin } from './home-gstin-ask';

import type { DetailQuestion } from '@shared/components/detail-change/detail-question';

/** The refusals of a save with words of their own. */
const REGISTRATION_REFUSALS: readonly string[] = [
	'gst_registration_changed',
	'gst_registration_not_found',
	'gst_registration_gstin_on_papers',
	'gstin_already_registered',
	'company_edit_needed',
];

interface Draft {
	id: string | null;
	/** When the copy on the form was saved last, for a registration that exists. */
	updatedAt?: string;
	gstin: string;
	legalName: string;
	tradeName: string;
	/** Empty until its box fills in today, by the server's clock. */
	from: string;
	kind: GstTaxpayerKind;
	scheme: GstReturnScheme;
	compositionRatePercent: number | null;
	lastYearTurnoverINR: number;
	active: boolean;
	/** Decision 7: the LUT for exports, typed only while export is on. */
	lutArn: string;
	lutValidTill: string;
	/** The LUT's last day as saved: it may stay. */
	lutSaved: string | null;
}

/**
 * Settings › GST registrations (accounts brief J2, G1, G2; owner-approved 2026-11-23). One row per
 * GSTIN; Add or Edit opens a form whose terms are dated, so a change applies from its date and
 * earlier periods keep theirs. The turnover checks (e-invoice, HSN digits, GSTR-9, 9C, QRMP,
 * composition) show as the turnover is typed, from the same rules the API enforces.
 */
@Component({
	selector: 'app-gst-registrations',
	imports: [DateBox, WholeNumbersPipe, PageWrapper, TranslocoModule, FormsModule, TitleCaseDirective, ReadFailed],
	templateUrl: './gst-registrations.html',
})
export class GstRegistrationsSettings {
	private readonly gateway = inject(CompanyGateway);
	private readonly changes = inject(DetailChanges);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly modals = inject(NgbModal);
	/** The shipping settings are read only by those who may see them, so the gateway is asked for then. */
	private readonly injector = inject(Injector);

	readonly canEdit = computed(() => this.auth.permissions().includes('company.edit'));
	readonly query = injectQuery(() => ({
		queryKey: COMPANY_KEYS.registrations,
		queryFn: () => firstValueFrom(this.gateway.registrations()),
	}));
	readonly rows = computed(() =>
		(this.query.data() ?? []).map((registration) => ({
			registration,
			terms: termsOn(registration, todayInIndia()) ?? registration.terms[0] ?? null,
		})),
	);
	/**
	 * Decision 7 (locations and money brief §6): the LUT for exports shows only while Settings › Shipping › Orders abroad
	 * is set to export, read by those who may see the shipping settings.
	 */
	readonly shippingOverview = injectQuery(() => ({
		queryKey: [...SHIPPING_KEY, 'overview'],
		queryFn: () => firstValueFrom(this.injector.get(ShippingGateway).overview()),
		enabled: this.auth.permissions().includes('shipping.index'),
	}));
	readonly exportOn = computed(() => this.shippingOverview.data()?.settings?.abroadPolicy === 'standardExport');
	readonly draft = signal<Draft | null>(null);
	readonly saving = signal(false);
	readonly gstinCheck = computed(() => {
		const value = this.draft()?.gstin.replace(/\s+/g, '').toUpperCase() ?? '';
		return value.length === 15 ? gstinProblem(value) : value ? { problem: 'shape' as const } : null;
	});
	readonly stateName = computed(() => {
		const gstin = this.draft()?.gstin ?? '';
		return gstin.length >= 2 ? gstStateName(gstin.slice(0, 2)) : null;
	});
	readonly checks = computed(() => {
		const draft = this.draft();
		return draft ? turnoverChecks(draft.lastYearTurnoverINR, draft.gstin.slice(0, 2)) : null;
	});
	readonly problems = computed(() => {
		const draft = this.draft();
		return draft ? termsProblems(this.termsOf(draft), draft.gstin.slice(0, 2)) : [];
	});
	/** A LUT is its ARN (AD, then 13 letters and digits) and the last day it covers; both, or neither. */
	readonly lutProblem = computed(() => {
		const draft = this.draft();
		if (!draft || !this.exportOn() || (!draft.lutArn.trim() && !draft.lutValidTill)) return null;
		if (!/^AD[0-9A-Z]{13}$/.test(draft.lutArn.trim().toUpperCase())) return 'arn';
		return draft.lutValidTill ? null : 'till';
	});
	readonly stateLabel = gstStateName;
	private readonly dayBoxes = viewChildren(DateBox);
	/** A day that can't be saved yet: none is picked, or it is one its box refuses. */
	readonly dayWaits = computed(() => !this.draft()?.from || this.dayBoxes().some((box) => box.invalid()));

	/** The box fills in a form's first day once: a form opened in place of another keeps the day it shows, judged again. */
	private readonly firstDay = () => this.draft()?.from ?? '';

	add(): void {
		this.draft.set({
			id: null,
			gstin: '',
			legalName: '',
			tradeName: '',
			from: this.firstDay(),
			kind: 'regular',
			scheme: 'monthly',
			compositionRatePercent: null,
			lastYearTurnoverINR: 0,
			active: true,
			lutArn: '',
			lutValidTill: '',
			lutSaved: null,
		});
		this.revealForm();
	}

	edit(registration: GstRegistration): void {
		const terms = termsOn(registration, todayInIndia()) ?? registration.terms[0];
		if (!terms) return;
		this.draft.set({
			id: registration.id,
			updatedAt: registration.updatedAt,
			gstin: registration.gstin,
			legalName: registration.legalName,
			tradeName: registration.tradeName,
			from: this.firstDay(),
			kind: terms.kind,
			scheme: terms.scheme,
			compositionRatePercent: terms.compositionRatePercent,
			lastYearTurnoverINR: terms.lastYearTurnoverINR,
			active: registration.active,
			lutArn: registration.lut?.arn ?? '',
			lutValidTill: registration.lut?.validTill ?? '',
			lutSaved: registration.lut?.validTill ?? null,
		});
		this.revealForm();
	}

	/** The form opens below the table: in view with the cursor in its first field (ib-off). */
	private revealForm(): void {
		revealOpened(document, 'gst_form');
	}

	patch(change: Partial<Draft>): void {
		this.draft.update((draft) => (draft ? { ...draft, ...change } : draft));
	}

	close(): void {
		this.draft.set(null);
	}

	private termsOf(draft: Draft): GstRegistrationTerms {
		const checks = turnoverChecks(draft.lastYearTurnoverINR, draft.gstin.slice(0, 2));
		return {
			from: draft.from,
			kind: draft.kind,
			scheme: draft.kind === 'isd' ? 'monthly' : draft.scheme,
			compositionRatePercent: draft.kind === 'composition' ? draft.compositionRatePercent : null,
			lastYearTurnoverINR: draft.lastYearTurnoverINR,
			eInvoice: checks.eInvoice,
			eInvoiceThirtyDays: checks.eInvoiceThirtyDays,
			annualReturn: checks.annualReturn,
			reconciliationStatement: checks.reconciliationStatement,
			hsnDigits: checks.hsnDigits,
		};
	}

	/** Its names before and after, for the window that asks what kind of change a new one is. */
	private question(id: string, { legalName, tradeName }: { legalName: string; tradeName: string }): DetailQuestion {
		const before = this.query.data()?.find((registration) => registration.id === id);
		return {
			subject: { kind: 'registration', id },
			was: { name: before?.legalName, tradeName: before?.tradeName },
			is: { name: legalName, tradeName },
		};
	}

	/**
	 * S2 A, X04B: the home registration's GSTIN is the shop's, and its State decides the tax on every purchase. Another
	 * one asks first, with the suppliers it moves; a first one, or one that stays, doesn't.
	 */
	private async homeGstinAgreed(id: string | null, gstin: string): Promise<boolean> {
		const stock = this.injector.get(StockGateway);
		const shop = await firstValueFrom(stock.shopDetails());
		if (!movesHomeGstin(shop, id, gstin)) return true;
		const impact = await firstValueFrom(stock.shopDetailsImpact(gstin));
		return askConfirm(this.modals, homeGstinAsk(shop, impact, gstin, this.transloco));
	}

	async save(): Promise<void> {
		const draft = this.draft();
		if (!draft || !this.canEdit() || this.gstinCheck() || this.problems().length || this.lutProblem()) return;
		if (this.dayWaits()) return;
		this.saving.set(true);
		const body = {
			gstin: draft.gstin.replace(/\s+/g, '').toUpperCase(),
			legalName: draft.legalName,
			tradeName: draft.tradeName,
			terms: this.termsOf(draft),
			active: draft.active,
			// Sent only while export is on; left out, the registration keeps its LUT.
			...(this.exportOn()
				? {
						lut: draft.lutArn.trim()
							? { arn: draft.lutArn.trim().toUpperCase(), validTill: draft.lutValidTill }
							: null,
					}
				: {}),
		};
		try {
			if (!(await this.homeGstinAgreed(draft.id, body.gstin))) return;
			const done = draft.id
				? await this.changes.save(this.question(draft.id, body), (change) =>
						firstValueFrom(
							this.gateway.saveRegistration(draft.id as string, {
								...body,
								expectedUpdatedAt: draft.updatedAt,
								...(change ? { change } : {}),
							}),
						),
					)
				: await firstValueFrom(this.gateway.addRegistration(body));
			// The window was left: the form stands as it was typed.
			if (!done) return;
			this.draft.set(null);
			await this.queryClient.invalidateQueries({ queryKey: COMPANY_KEYS.registrations });
			this.notifier.showSuccess(this.transloco.translate('gst_registration_saved'));
		} catch (error) {
			const say = (key: string, params = {}) => this.transloco.translate(key, params);
			const code = apiProblem(error, '');
			this.notifier.showError(
				dateRefusal(error, say) ??
					say(REGISTRATION_REFUSALS.includes(code) ? `co_problem_${code}` : 'gst_registration_save_failed'),
			);
		} finally {
			this.saving.set(false);
		}
	}
}
