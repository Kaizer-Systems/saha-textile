import { Component, computed, effect, inject, input, linkedSignal, signal, viewChildren } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbNavModule } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { lostCodeOf } from '@saha-textile/http-transport';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { BANK_KEYS, BanksGateway } from '@core/accounts/banks.gateway';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { FxGateway, LAUNCH_SYMBOLS, PAYMENT_ROUTING_KEY, injectPaymentRoutingQuery } from '@core/fx/fx.gateway';
import { staleSave, staleSaveText } from '@core/shipping/shipping.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { DateBox } from '@shared/ui/date-box/date-box';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { injectLocationReach } from '@shared/util/location-reach';
import { saidRefusal } from '@shared/util/said-refusals';

import type {
	GatewayBank,
	GatewayCharge,
	GatewayWayOfPaying,
	PaymentGatewayId,
	PaymentRoutingWrite,
} from '@saha-textile/contracts';

/**
 * Brief 26 revision 8 (E1): a gateway's banks after choosing one. The first is from today; a change adds the new bank
 * from its own later day, so payouts before it keep theirs; a day not after the last change corrects that change.
 */
export function nextBanks(saved: readonly GatewayBank[], bankAccountId: string, from: string): GatewayBank[] {
	const last = saved[saved.length - 1];
	if (!last) return [{ bankAccountId, from }];
	if (last.bankAccountId === bankAccountId) return [...saved];
	return from > last.from
		? [...saved, { bankAccountId, from }]
		: [...saved.slice(0, -1), { bankAccountId, from: last.from }];
}

/**
 * Settings › Payment method (shipping rules brief pay01; owner OD20): the currency decides the
 * gateway. Rupees go to the one active INR gateway; every other currency goes to PayPal. Shoppers
 * never see a gateway name. Keys stay in server settings; this page only says whether they are set.
 */
@Component({
	selector: 'app-payment-routing',
	templateUrl: './payment-routing.html',
	imports: [
		DateBox,
		FormFields,
		FormsModule,
		NgbNavModule,
		ReadFailed,
		Select2,
		Select2OptionDirective,
		TranslocoModule,
	],
})
export class PaymentRouting {
	private readonly gateway = inject(FxGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly banks = inject(BanksGateway);

	readonly query = injectPaymentRoutingQuery();
	private readonly reach = injectLocationReach();
	/** The API takes a change from someone who may edit settings and works at every location: it is the whole company's. */
	readonly canEdit = computed(
		() =>
			this.auth.permissions().includes('setting.edit') &&
			!this.reach.lookOnly(this.reach.everyOpen(), 'actEvery'),
	);
	readonly draft = signal<PaymentRoutingWrite | null>(null);
	readonly saving = signal(false);
	readonly gateways: PaymentGatewayId[] = ['paypal', 'ccavenue', 'razorpay'];
	/** The gateway to open on, when a worklist row names one (revision 8, E2); CCAvenue otherwise. */
	readonly opening = input<string | null>(null);
	readonly tab = linkedSignal<PaymentGatewayId>(
		() => this.gateways.find((id) => id === this.opening()) ?? 'ccavenue',
	);
	/** Brand names, the same in every language. */
	readonly names: Record<PaymentGatewayId, string> = { paypal: 'PayPal', ccavenue: 'CCAvenue', razorpay: 'Razorpay' };
	/** "US$ · £ · € · C$ · A$ · S$ · NZ$": the launch currencies PayPal takes (FX6). */
	readonly foreignCurrencies = LAUNCH_SYMBOLS.join(' · ');
	/** Revision 8 (E1): the bank accounts a gateway may pay into, and the ways of paying it charges for. */
	readonly accounts = injectQuery(() => ({
		queryKey: BANK_KEYS.choices,
		queryFn: () => firstValueFrom(this.banks.choices()),
	}));
	/** The ways of paying a gateway charges for, in the contracts' order (types only: the browser can't load contracts). */
	readonly ways: readonly GatewayWayOfPaying[] = ['card', 'upi', 'netBanking', 'wallet'];
	/** The day a change of bank takes effect, per gateway: none until its box fills in today, by the server's clock. */
	readonly bankFrom = signal<Partial<Record<PaymentGatewayId, string>>>({});
	private readonly dayBoxes = viewChildren(DateBox);
	/** A new bank's day that can't be saved yet: none is picked, or it is one its box refuses. */
	readonly dayWaits = computed(
		() =>
			this.gateways.some((id) => this.changingBank(id) && !this.bankFrom()[id]) ||
			this.dayBoxes().some((box) => box.invalid()),
	);

	constructor() {
		effect(() => {
			const data = this.query.data();
			if (!data) return;
			const { updatedAt: _at, updatedBy: _by, ...write } = data.settings;
			void _at;
			void _by;
			this.draft.set(structuredClone(write));
		});
	}

	patch(change: Partial<PaymentRoutingWrite>) {
		this.draft.update((draft) => (draft ? { ...draft, ...change } : draft));
	}

	/** "Takes new payments": the active INR gateway for rupees, PayPal's own switch for the rest. */
	takesNewPayments(id: PaymentGatewayId): boolean {
		const draft = this.draft();
		if (!draft) return false;
		return id === 'paypal' ? draft.paypalTakesNewPayments : draft.activeInrGateway === id;
	}

	setTakesNewPayments(id: PaymentGatewayId, on: boolean) {
		const draft = this.draft();
		if (!draft) return;
		if (id === 'paypal') this.patch({ paypalTakesNewPayments: on });
		else if (on) this.patch({ activeInrGateway: id });
		else if (draft.activeInrGateway === id) this.patch({ activeInrGateway: null });
	}

	/** Revision 8 (E1): the bank a gateway pays into now, as saved and as on the page. */
	private savedBanks(id: PaymentGatewayId): GatewayBank[] {
		return this.query.data()?.settings.paysInto[id] ?? [];
	}

	bankOf(id: PaymentGatewayId): string {
		const list = this.draft()?.paysInto[id] ?? [];
		return list[list.length - 1]?.bankAccountId ?? '';
	}

	/** A bank already chosen is being changed: the page asks from which day. */
	changingBank(id: PaymentGatewayId): boolean {
		const saved = this.savedBanks(id);
		const last = saved[saved.length - 1];
		return !!last && last.bankAccountId !== this.bankOf(id);
	}

	fromOf(id: PaymentGatewayId): string {
		return this.bankFrom()[id] ?? todayInIndia();
	}

	setBank(id: PaymentGatewayId, bankAccountId: string) {
		const draft = this.draft();
		if (!draft || !bankAccountId) return;
		this.patch({
			paysInto: { ...draft.paysInto, [id]: nextBanks(this.savedBanks(id), bankAccountId, this.fromOf(id)) },
		});
	}

	setBankFrom(id: PaymentGatewayId, from: string) {
		this.bankFrom.update((all) => ({ ...all, [id]: from }));
		this.setBank(id, this.bankOf(id));
	}

	/** Revision 8 (E1, E2): a gateway can take payments only with its keys set and a bank chosen. */
	canSwitchOn(id: PaymentGatewayId): boolean {
		const data = this.query.data();
		return !!data && data.built[id] && data.keysOnServer[id] && !!this.bankOf(id);
	}

	chargeOf(id: 'ccavenue' | 'razorpay', way: GatewayWayOfPaying): GatewayCharge {
		// No GST rate of its own: the API takes the law's rate for a payment fee on the payment's day (owner lock).
		return (this.draft()?.expectedCharges[id][way] ?? {
			percent: 0,
			flatINR: 0,
			gstPercent: null,
		}) as GatewayCharge;
	}

	/** A charge typed in. An emptied box is no charge; an emptied GST box is the law's rate again, never 0% (`chargeOf`). */
	setCharge(id: 'ccavenue' | 'razorpay', way: GatewayWayOfPaying, field: keyof GatewayCharge, typed: number | null) {
		const draft = this.draft();
		if (!draft) return;
		const value = field === 'gstPercent' ? typed : Number(typed);
		const charges = { ...draft.expectedCharges[id], [way]: { ...draft.expectedCharges[id][way], [field]: value } };
		this.patch({ expectedCharges: { ...draft.expectedCharges, [id]: charges } });
	}

	setTestMode(id: PaymentGatewayId, on: boolean) {
		const draft = this.draft();
		if (draft) this.patch({ testMode: { ...draft.testMode, [id]: on } });
	}

	setPopup(name: 'paypalChooseCurrency' | 'inrCardRefused', on: boolean) {
		const draft = this.draft();
		if (draft) this.patch({ popups: { ...draft.popups, [name]: on } });
	}

	/** True when the page differs from what the server holds. */
	readonly changed = computed(() => {
		const data = this.query.data();
		const draft = this.draft();
		if (!data || !draft) return false;
		const { updatedAt: _at, updatedBy: _by, ...saved } = data.settings;
		void _at;
		void _by;
		return JSON.stringify(saved) !== JSON.stringify(draft);
	});

	/**
	 * Saved by the Settings page's own Save button (one Save for every settings tab, as the page
	 * already works), and only when something on this tab changed.
	 */
	async save() {
		const draft = this.draft();
		if (!draft || this.saving() || !this.changed()) return;
		const say = (key: string, params = {}) => this.transloco.translate(key, params);
		if (this.dayWaits()) return this.notifier.showError(say('pay_bank_day_waits'));
		this.saving.set(true);
		try {
			const saved = await firstValueFrom(this.gateway.saveRouting(draft));
			this.queryClient.setQueryData([...PAYMENT_ROUTING_KEY], saved);
			this.bankFrom.set({});
			this.notifier.showSuccess(this.transloco.translate('pay_saved'));
		} catch (error) {
			const stale = lostCodeOf(error) ? null : staleSave(error);
			this.notifier.showError(
				stale
					? staleSaveText(stale, 'fx_err', say)
					: (dateRefusal(error, say) ?? saidRefusal(error, this.transloco) ?? say('pay_save_failed')),
			);
		} finally {
			this.saving.set(false);
		}
	}
}
