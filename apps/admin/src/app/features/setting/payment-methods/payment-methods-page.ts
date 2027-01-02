import { Component, computed, effect, inject, signal, viewChildren } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { BANK_KEYS, BanksGateway } from '@core/accounts/banks.gateway';
import { PAYMENT_KIND_ICON, PAYMENT_METHOD_KEYS, PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { apiIssues } from '@core/purchasing/purchasing-format';
import { PURCHASING_KEYS, PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { AdvancedDropdown } from '@shared/ui/advanced-dropdown/advanced-dropdown';
import { DateBox } from '@shared/ui/date-box/date-box';
import { LanguageSwitch } from '@shared/ui/language-switch/language-switch';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { revealOpened } from '@shared/utils/reveal-opened';

import type {
	DateFieldId,
	GatewayCharge,
	PaymentChargeWay,
	PaymentMethodKind,
	PaymentMethodRowView,
	PaymentMethodWrite,
	PaymentTakenAt,
	SupplierListResponse,
} from '@saha-textile/contracts';

/** The kinds staff can give a new method (R9-D1); gateways live on their own tab. */
export const NEW_METHOD_KINDS: readonly PaymentMethodKind[] = ['cash', 'bankTransfer', 'upi', 'card', 'cashOnDelivery'];
const NEEDS_BANK: readonly PaymentMethodKind[] = ['upi', 'card', 'cashOnDelivery'];

/** F2 "Charges we expect": the ways of paying each kind is charged by. */
export const WAYS_BY_KIND: Readonly<Partial<Record<PaymentMethodKind, readonly PaymentChargeWay[]>>> = {
	card: ['debitCard', 'creditCard', 'upi', 'internationalCard'],
	upi: ['upi'],
	cashOnDelivery: ['collection'],
};
/** No charge agreed; its GST rate is the law's for a payment fee on the day, read by the API (owner lock). */
const NO_CHARGE: GatewayCharge = { percent: 0, flatINR: 0, gstPercent: null };

export interface MethodForm {
	/** Add only: this opening of the form on the page, which stays open over the next one. */
	opening: number;
	id: string | null;
	version: number;
	parentId: string | null;
	kind: PaymentMethodKind;
	nameEn: string;
	nameBn: string;
	on: boolean;
	takenAt: PaymentTakenAt;
	ownPlaces: boolean;
	online: boolean;
	locationIds: string[];
	provider: string;
	merchantId: string;
	terminalId: string;
	upiId: string;
	ownCharges: boolean;
	charges: Partial<Record<PaymentChargeWay, GatewayCharge>>;
	/** Add only: the bank it pays into from the start; the day is empty until its box fills in the API's today. */
	bankId: string;
	bankFrom: string;
	used: boolean;
	system: boolean;
	/** Revision 11 (K5): preselected at its stores. */
	isDefault: boolean;
	/** Revision 11 (K6): the day a used row's new place applies from. */
	movesOn: string;
}

const blank = (parent: PaymentMethodRowView | null, opening: number): MethodForm => ({
	opening,
	id: null,
	version: 0,
	parentId: parent?.id ?? null,
	kind: parent?.kind ?? 'card',
	nameEn: '',
	nameBn: '',
	on: true,
	takenAt: { counter: true, recordPayment: true, businessReceipt: true },
	// Revision 11 (L1): a row inside a method names its own place; a method may be all locations.
	ownPlaces: true,
	online: false,
	locationIds: [],
	provider: '',
	merchantId: '',
	terminalId: '',
	upiId: '',
	ownCharges: false,
	charges: {},
	bankId: '',
	bankFrom: '',
	used: false,
	system: false,
	isDefault: false,
	movesOn: '',
});

/**
 * Settings › Payment methods (brief 26 revision 9, F1–F2, approved 30 Nov): every way a customer pays, set up as rows
 * (methods of a fixed kind holding machines, QR codes or couriers as deep as needed), built from the chart of
 * accounts' tree and side card with revision 8's Pays into, Money waits in and Charges we expect rows.
 */
/** H9: the suppliers a provider's fee invoices can come from: every one, a page of the API's largest at a time. */
const FEE_SUPPLIERS = { filter: 'all', page: 1, pageSize: 100 } as const;

@Component({
	selector: 'app-payment-methods-page',
	imports: [
		PageWrapper,
		TranslocoModule,
		FormsModule,
		RouterLink,
		AdvancedDropdown,
		LanguageSwitch,
		DateBox,
		ReadFailed,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './payment-methods-page.html',
})
export class PaymentMethodsPage {
	private readonly gateway = inject(PaymentMethodsGateway);
	private readonly banksGateway = inject(BanksGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly route = inject(ActivatedRoute);

	readonly icons = PAYMENT_KIND_ICON;
	readonly kinds = NEW_METHOD_KINDS;
	readonly locales = ['en', 'bn'] as const;
	readonly canEdit = computed(() => this.auth.permissions().includes('setting.edit'));
	readonly view = injectQuery(() => ({
		queryKey: PAYMENT_METHOD_KEYS.all,
		queryFn: () => firstValueFrom(this.gateway.view()),
	}));
	readonly banks = injectQuery(() => ({
		queryKey: BANK_KEYS.choices,
		queryFn: () => firstValueFrom(this.banksGateway.choices()),
	}));
	readonly locations = injectQuery(() => ({
		queryKey: ['locations', 'list'],
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	readonly bankAccounts = computed(() => (this.banks.data()?.items ?? []).filter((bank) => bank.active));
	/** L3: the places this person may name (their own stores for a store manager), else every open location. */
	readonly placeOptions = computed(
		() =>
			this.view.data()?.places ??
			(this.locations.data() ?? [])
				.filter((l) => l.active)
				.map((l) => ({ id: l.id, name: l.name, store: l.store })),
	);
	/** L3: a store manager sees only their stores' rows and can't add a method or mark a row Online. */
	readonly scoped = computed(() => !!this.view.data()?.scoped);
	/** K1: the location filter above the tree, for people with several places. */
	readonly placeFilter = signal('');

	/** Rows with something inside start open, as drawn; a click closes one. */
	readonly closed = signal<ReadonlySet<string>>(new Set());
	readonly form = signal<MethodForm | null>(null);
	private openings = 0;
	readonly locale = signal<string>('en');
	/** Edit only: a new bank chosen for the row, from a day. */
	readonly newBank = signal<{ bankId: string; from: string } | null>(null);
	readonly busy = signal(false);
	private readonly dayBoxes = viewChildren(DateBox);

	/** F6: Setup to finish opens the page with a row's card open (`?open=<row>`), once the rows are in. */
	private readonly opening = this.route.snapshot.queryParamMap.get('open');
	private opened = false;
	private readonly openFromLink = effect(() => {
		const row = (this.view.data()?.rows ?? []).find((candidate) => candidate.id === this.opening);
		if (row && !this.opened) {
			this.opened = true;
			this.edit(row);
		}
	});

	/**
	 * The tree as a list, children under their row, hiding the inside of a closed row. K1's filter keeps the methods
	 * and the rows used at the place picked (or everywhere).
	 */
	readonly rows = computed(() => {
		const rows = this.view.data()?.rows ?? [];
		const place = this.placeOptions().find((option) => option.id === this.placeFilter())?.name;
		const hidden = new Set<string>();
		const out: PaymentMethodRowView[] = [];
		for (const row of rows) {
			if (row.parentId && (hidden.has(row.parentId) || this.closed().has(row.parentId))) {
				hidden.add(row.id);
				continue;
			}
			if (place && row.depth && row.places.length && !row.places.includes(place)) continue;
			out.push(row);
		}
		return out;
	});
	/** L3: rows this person may change (a store manager: rows at their stores, never a method). */
	readonly mayEdit = (row: PaymentMethodRowView) => this.canEdit() && row.mayEdit !== false;
	/** L3: rows inside which this person may add (a store manager: any method, or a row at their stores). */
	readonly mayAddInside = (row: PaymentMethodRowView) =>
		this.canEdit() && row.holdsRows && (!this.scoped() || !row.depth || row.mayEdit !== false);
	/** H9: rows whose provider keeps its charges: card machines, couriers and gateways (owners and admins). */
	readonly feeRow = (row: PaymentMethodRowView) =>
		this.canEdit() &&
		!this.scoped() &&
		(row.kind === 'gateway' || ((row.kind === 'card' || row.kind === 'cashOnDelivery') && row.depth > 0));
	/** H9: the fee settings being changed. */
	readonly fees = signal<{ row: PaymentMethodRowView; supplierId: string; ledgerId: string } | null>(null);
	/** H9: the suppliers to pick from, read when the fee card opens (the API lists at most 100 at a time). */
	private readonly purchasing = inject(PurchasingGateway);
	private readonly suppliersQuery = injectQuery(() => ({
		queryKey: [...PURCHASING_KEYS.suppliers, 'list', FEE_SUPPLIERS],
		queryFn: async () => {
			const first = await firstValueFrom(this.purchasing.suppliers(FEE_SUPPLIERS));
			const rest: Promise<SupplierListResponse>[] = [];
			for (let page = 2; page <= Math.ceil(first.total / FEE_SUPPLIERS.pageSize); page++)
				rest.push(firstValueFrom(this.purchasing.suppliers({ ...FEE_SUPPLIERS, page })));
			return { ...first, items: [...first.items, ...(await Promise.all(rest)).flatMap((r) => r.items)] };
		},
		enabled: !!this.fees(),
	}));
	readonly feeSuppliers = computed(() => this.suppliersQuery.data()?.items ?? []);
	readonly feeSupplierState = computed(
		() => this.feeSuppliers().find((s) => s.id === this.fees()?.supplierId)?.stateName ?? '',
	);
	private readonly billsGateway = inject(ExpenseBillsGateway);
	readonly expenseForm = injectQuery(() => ({
		queryKey: ['expense-bills', 'form'],
		queryFn: () => firstValueFrom(this.billsGateway.form()),
		enabled: !!this.fees(),
	}));
	readonly expenseLedgers = computed(() => this.expenseForm.data()?.ledgers ?? []);

	openFees(row: PaymentMethodRowView): void {
		this.form.set(null);
		this.fees.set({ row, supplierId: row.feeInvoicesFrom ?? '', ledgerId: row.chargesLedgerId ?? '' });
		// The side card opens at the top of the right column, or below the table on a narrow screen (ib-off).
		revealOpened(document, 'pm_fees_card');
	}

	patchFees(change: Partial<{ supplierId: string; ledgerId: string }>): void {
		const fees = this.fees();
		if (fees) this.fees.set({ ...fees, ...change });
	}

	async saveFees(): Promise<void> {
		const fees = this.fees();
		if (!fees) return;
		await this.run(async () => {
			await firstValueFrom(
				this.gateway.setFees(fees.row.id, {
					feeInvoicesFrom: fees.supplierId || null,
					chargesLedgerId: fees.ledgerId || null,
					version: fees.row.version,
				}),
			);
			this.fees.set(null);
		});
	}

	/** Q-a: a card machine (a row with a terminal ID) is one device at one store. */
	readonly oneStore = (form: MethodForm) => form.kind === 'card' && !!form.parentId && !!form.terminalId.trim();
	/** K6: a used row whose place changed asks the day it moves; payments before keep the old place. */
	readonly moving = computed(() => {
		const form = this.form();
		const row = this.current();
		if (!form?.id || !row?.used || !row.parentId) return false;
		const before = row.usedAt;
		const after = form.ownPlaces ? { online: form.online, locationIds: form.locationIds } : null;
		return JSON.stringify(before) !== JSON.stringify(after);
	});
	/** A day that can't be saved yet: none is picked, or it is one its box refuses. */
	private waits(day: string, field: DateFieldId): boolean {
		return !day || this.dayBoxes().some((box) => box.invalid() && box.field() === field);
	}
	/** A new row's bank, or the move of a used one, waits for its day. */
	readonly dayWaits = computed(() => {
		const form = this.form();
		if (!form) return false;
		if (!form.id) return !!form.bankId && this.waits(form.bankFrom, 'paymentMethod.bankFrom');
		return this.moving() && this.waits(form.movesOn, 'paymentMethod.movesOn');
	});
	/** Another bank for a saved row waits for the account or its day. */
	readonly bankWaits = computed(() => {
		const choice = this.newBank();
		return !choice?.bankId || this.waits(choice.from, 'paymentMethod.bankFrom');
	});
	readonly hasRows = (id: string) => (this.view.data()?.rows ?? []).some((row) => row.parentId === id);
	/** F1/F6: "needs a bank" on a row that takes payments itself; a row holding others leaves it to them. */
	readonly waitsForBank = (row: PaymentMethodRowView) => row.off === 'no_bank' && !this.hasRows(row.id);

	/** Bootstrap's own left padding steps for each level, as the chart of accounts uses. */
	indent(depth: number): string {
		return ['ps-2', 'ps-4', 'ps-5', 'ps-5 ms-3', 'ps-5 ms-5'][Math.min(depth, 4)] ?? 'ps-2';
	}

	toggle(id: string): void {
		const next = new Set(this.closed());
		if (next.has(id)) next.delete(id);
		else next.add(id);
		this.closed.set(next);
	}

	/** F1 "Used at", revision 11's Location column, in words: its stores and Online, or All locations. */
	usedAt(row: PaymentMethodRowView): string {
		const t = (key: string) => this.transloco.translate(key);
		// Set on no level up its chain: everywhere. The view can't say so by itself: "online orders only" looks the same.
		if (!this.usedAtSet(row)) return t('pm_all_locations');
		const parts = [...row.places];
		if (row.online) parts.push(t('pm_online'));
		return parts.join(', ') || t('pm_all_locations');
	}

	/** Whether the row, or a level above it, says where it is used. */
	private usedAtSet(row: PaymentMethodRowView): boolean {
		const rows = this.view.data()?.rows ?? [];
		for (let at: PaymentMethodRowView | undefined = row; at; at = rows.find((r) => r.id === at?.parentId)) {
			if (at.usedAt) return true;
		}
		return false;
	}

	/** F1 "Pays into": its own bank, "from <level>", not chosen, or nothing for cash and transfers. */
	paysIntoCell(row: PaymentMethodRowView): { text: string; muted: boolean } {
		const t = (key: string, params?: Record<string, string>) => this.transloco.translate(key, params);
		if (row.kind === 'cash') return { text: t('pm_no_bank_needed'), muted: true };
		if (row.kind === 'bankTransfer') return { text: t('pm_its_banks'), muted: true };
		if (!row.bank) return { text: t('pm_not_chosen'), muted: true };
		if (row.bank.own) return { text: row.bank.shortName, muted: false };
		return { text: t('pm_from_level', { name: row.bank.holderName }), muted: true };
	}

	/** F1 "Money waits in": the store's cash sheet, the clearing of the level holding the bank, or nothing. */
	waitsInCell(row: PaymentMethodRowView): { text: string; muted: boolean } {
		if (row.kind === 'cash') return { text: this.transloco.translate('pm_cash_sheet'), muted: false };
		if (!row.waitsIn) return { text: '—', muted: true };
		if (row.bank && !row.bank.own)
			return { text: this.transloco.translate('pm_from_level', { name: row.bank.holderName }), muted: true };
		return { text: row.waitsIn, muted: false };
	}

	/** The bank accounts a straight-into-our-bank method takes money into (R9-D6), listed under it. */
	bankRows(row: PaymentMethodRowView) {
		return row.kind === 'bankTransfer' && row.depth === 0 ? this.bankAccounts() : [];
	}

	needsBank(kind: PaymentMethodKind): boolean {
		return NEEDS_BANK.includes(kind);
	}

	ways(kind: PaymentMethodKind): readonly PaymentChargeWay[] {
		return WAYS_BY_KIND[kind] ?? [];
	}

	/** The rows a row can sit inside: rows of its kind that hold rows, never itself or anything inside it. */
	parents(form: MethodForm) {
		const rows = this.view.data()?.rows ?? [];
		const inside = new Set<string>(form.id ? [form.id] : []);
		for (const row of rows) if (row.parentId && inside.has(row.parentId)) inside.add(row.id);
		return rows.filter((row) => row.kind === form.kind && row.holdsRows && !inside.has(row.id));
	}

	/** The row being edited, as the server worked it out. */
	readonly current = computed(() => {
		const id = this.form()?.id;
		return id ? ((this.view.data()?.rows ?? []).find((row) => row.id === id) ?? null) : null;
	});

	addMethod(): void {
		this.fees.set(null);
		this.newBank.set(null);
		this.locale.set('en');
		this.form.set(blank(null, (this.openings += 1)));
		revealOpened(document, 'pm_form_name');
	}

	addInside(row: PaymentMethodRowView): void {
		this.fees.set(null);
		this.newBank.set(null);
		this.locale.set('en');
		this.form.set(blank(row, (this.openings += 1)));
		revealOpened(document, 'pm_form_name');
	}

	/** A bank of its own, from today unless another day is picked (a change asks the day it applies from). */
	chooseOwnBank(): void {
		this.newBank.set({ bankId: '', from: '' });
	}

	edit(row: PaymentMethodRowView): void {
		this.fees.set(null);
		this.newBank.set(null);
		this.locale.set('en');
		this.form.set({
			opening: 0,
			id: row.id,
			version: row.version,
			parentId: row.parentId,
			kind: row.kind,
			nameEn: row.name.en,
			nameBn: row.name.bn,
			on: row.on,
			takenAt: row.takenAt ?? { counter: false, recordPayment: false, businessReceipt: false },
			ownPlaces: !!row.usedAt || !!row.parentId,
			online: row.usedAt?.online ?? false,
			locationIds: [...(row.usedAt?.locationIds ?? [])],
			provider: row.provider ?? '',
			merchantId: row.merchantId ?? '',
			terminalId: row.terminalId ?? '',
			upiId: row.upiId ?? '',
			ownCharges: !!row.charges,
			charges: { ...(row.charges ?? {}) },
			bankId: '',
			bankFrom: '',
			used: row.used,
			system: !!row.systemKey,
			isDefault: !!row.defaultAt?.length,
			movesOn: '',
		});
		revealOpened(document, 'pm_form_name');
	}

	patch(change: Partial<MethodForm>): void {
		const form = this.form();
		if (form) this.form.set({ ...form, ...change });
	}

	setName(value: string): void {
		this.patch(this.locale() === 'bn' ? { nameBn: value } : { nameEn: value });
	}

	setTaken(key: keyof PaymentTakenAt, value: boolean): void {
		const form = this.form();
		if (form) this.patch({ takenAt: { ...form.takenAt, [key]: value } });
	}

	pickPlaces(ids: unknown[]): void {
		this.patch({ locationIds: ids.map(String) });
	}

	/** Q-a: a card machine's one store. */
	pickStore(id: string): void {
		this.patch({ locationIds: id ? [id] : [], online: false });
	}

	chargeOf(way: PaymentChargeWay): GatewayCharge {
		return this.form()?.charges[way] ?? NO_CHARGE;
	}

	/** A charge typed in. An emptied box is no charge; an emptied GST box is the law's rate again, never 0%. */
	setCharge(way: PaymentChargeWay, field: keyof GatewayCharge, typed: number | null): void {
		const form = this.form();
		if (!form) return;
		const value = field === 'gstPercent' ? typed : Number(typed);
		this.patch({ charges: { ...form.charges, [way]: { ...this.chargeOf(way), [field]: value } } });
	}

	/** What Save sends, from the form. */
	write(form: MethodForm): PaymentMethodWrite {
		const text = (value: string) => value.trim() || null;
		return {
			parentId: form.parentId,
			kind: form.kind,
			name: { en: form.nameEn.trim(), bn: form.parentId ? '' : form.nameBn.trim() },
			on: form.on,
			takenAt: form.parentId ? null : form.takenAt,
			usedAt: form.ownPlaces ? { online: form.online, locationIds: form.locationIds } : null,
			provider: form.kind === 'card' ? text(form.provider) : null,
			merchantId: form.kind === 'card' ? text(form.merchantId) : null,
			terminalId: form.kind === 'card' ? text(form.terminalId) : null,
			upiId: form.kind === 'upi' ? text(form.upiId) : null,
			charges: form.ownCharges ? form.charges : null,
			firstBank: !form.id && form.bankId ? { bankAccountId: form.bankId, from: form.bankFrom } : null,
			...(form.parentId ? { isDefault: form.isDefault && form.locationIds.length > 0 } : {}),
		};
	}

	async save(): Promise<void> {
		const form = this.form();
		if (!form || !this.canEdit() || this.dayWaits()) return;
		await this.run(async () => {
			if (form.id) {
				const movesOn = this.moving() ? { movesOn: form.movesOn } : {};
				await firstValueFrom(
					this.gateway.edit(form.id, { ...this.write(form), version: form.version, ...movesOn }),
				);
			} else await firstValueFrom(this.gateway.add(this.write(form), String(form.opening)));
			this.form.set(null);
		});
	}

	/** F2 Pays into › Choose its own, from a day (revision 8's rule: payments before it keep theirs). */
	async saveBank(): Promise<void> {
		const form = this.form();
		const choice = this.newBank();
		if (!form?.id || !choice || this.bankWaits()) return;
		await this.run(async () => {
			const view = await firstValueFrom(
				this.gateway.setBank(form.id as string, {
					bankAccountId: choice.bankId,
					from: choice.from,
					version: form.version,
				}),
			);
			this.newBank.set(null);
			this.afterBank(view.rows, form.id as string);
		});
	}

	/** F2 Pays into › back to the level above. */
	async clearBank(): Promise<void> {
		const form = this.form();
		if (!form?.id) return;
		await this.run(async () => {
			const view = await firstValueFrom(this.gateway.clearBank(form.id as string, form.version));
			this.afterBank(view.rows, form.id as string);
		});
	}

	async remove(row: PaymentMethodRowView): Promise<void> {
		await this.run(async () => {
			await firstValueFrom(this.gateway.remove(row.id));
			if (this.form()?.id === row.id) this.form.set(null);
		});
	}

	/** The form keeps going on the new version after a bank change. */
	private afterBank(rows: readonly PaymentMethodRowView[], id: string): void {
		const next = rows.find((row) => row.id === id);
		const form = this.form();
		if (next && form) this.form.set({ ...form, version: next.version });
	}

	private async run(work: () => Promise<void>): Promise<void> {
		this.busy.set(true);
		try {
			await work();
			await this.queryClient.invalidateQueries({ queryKey: PAYMENT_METHOD_KEYS.all });
			this.notifier.showSuccess(this.transloco.translate('pm_saved'));
		} catch (error) {
			const say = (name: string, params = {}) => this.transloco.translate(name, params);
			const key = `pm_refused_${apiIssues(error)[0]?.code ?? ''}`;
			const words = dateRefusal(error, say) ?? say(key);
			this.notifier.showError(words === key ? say('pm_save_failed') : words);
		} finally {
			this.busy.set(false);
		}
	}
}
