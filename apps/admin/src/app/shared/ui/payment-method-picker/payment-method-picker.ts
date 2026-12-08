import { Component, computed, DOCUMENT, effect, inject, input, model, output, signal, untracked } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';

import { PAYMENT_KIND_ICON, PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';

import type { PaymentInstrumentChoice, PaymentMethodChoice, PaymentScreen } from '@saha-textile/contracts';

/** Where each person's last machine or QR code per place and method is kept, on this device (revision 11, Q-d). */
export const PAYMENT_INSTRUMENT_KEY = 'saha-textile-payment-instrument';

/** What a payment screen gets from the picker: the method row, its instrument, and whether it can be saved. */
export interface PaymentPick {
	method: PaymentMethodChoice | null;
	methodId: string | null;
	/** The instrument picked, or the one standing for it (the only one, the last used here, the store's default). */
	instrumentId: string | null;
	/** Not greyed, and its instrument known when it has a list. */
	ready: boolean;
}

/**
 * Brief 26 revision 9 (F4), wallet brief version 3 (Q17 A) and revision 11 (L2, Q-b, Q-d), promoted for every payment
 * screen (DEC-UI-REUSE): the methods taken where the payment was taken, as cards with each kind's icon, then the
 * machine, QR code, bank or courier from an inline list ("Paid to", "Machine", "Into", "Courier"). With one usable it
 * is shown, not asked; the store's default (or this person's last choice there) comes preselected. A screen that draws
 * its own cards (Create order) sets `cards` off and drives `methodId`. The markup is Record payment's as built.
 */
@Component({
	selector: 'app-payment-method-picker',
	imports: [TranslocoModule],
	templateUrl: './payment-method-picker.html',
	host: { class: 'col-12' },
})
export class PaymentMethodPickerComponent {
	private readonly gateway = inject(PaymentMethodsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly page = inject(DOCUMENT);

	readonly screen = input.required<PaymentScreen>();
	/** The kinds this screen takes ("cash" is taken at the counter or by a business receipt). */
	readonly kinds = input.required<readonly string[]>();
	/** Where the payment was taken (`app-payment-place`); undefined: not known yet, nothing is listed. */
	readonly place = input<string | null | undefined>(undefined);
	/** Draw the method cards; off where the screen draws its own. */
	readonly cards = input(true);
	readonly idPrefix = input('pay');

	readonly methodId = model('');
	readonly instrumentId = model('');
	/** The methods listed here: null when they couldn't be read (the screen keeps its fixed list). */
	readonly listed = output<PaymentMethodChoice[] | null>();
	readonly pickChange = output<PaymentPick>();

	readonly choices = signal<PaymentMethodChoice[] | null>(null);
	readonly icons = PAYMENT_KIND_ICON;
	readonly picked = computed(() => this.choices()?.find((m) => m.id === this.methodId()) ?? null);
	/** The instrument the list shows chosen: picked, else the one standing for it. */
	readonly shown = computed(() => {
		const method = this.picked();
		return method ? this.standsFor(method) : null;
	});
	readonly pick = computed<PaymentPick>(() => {
		const method = this.picked();
		const instrumentId = this.shown();
		return {
			method,
			methodId: method?.id ?? null,
			instrumentId: method?.instruments.length ? instrumentId : null,
			ready: !!method && !method.off && (!method.instruments.length || instrumentId !== null),
		};
	});

	/** The language the admin is shown in, for a method's printed name. */
	get locale(): string {
		return this.transloco.getActiveLang();
	}

	constructor() {
		effect(() => {
			const place = this.place();
			const screen = this.screen();
			const kinds = this.kinds();
			if (place === undefined) return;
			untracked(() => void this.load(screen, place, kinds));
		});
		effect(() => {
			const pick = this.pick();
			untracked(() => this.pickChange.emit(pick));
		});
	}

	/** Q-b: the list where the payment was taken; a method no longer offered there gives way to the first usable one. */
	private async load(screen: PaymentScreen, place: string | null, kinds: readonly string[]): Promise<void> {
		const listed = await firstValueFrom(this.gateway.choices({ screen, locationId: place ?? undefined })).then(
			(choices) => choices.methods.filter((m) => kinds.includes(m.kind)),
			() => null,
		);
		this.choices.set(listed);
		this.listed.emit(listed);
		if (!this.cards() || listed?.some((m) => m.id === this.methodId())) return;
		const first = listed?.find((m) => !m.off);
		this.choose(first?.id ?? '');
	}

	/** A method chosen from the cards: its list starts from the one standing for it again. */
	choose(id: string): void {
		this.methodId.set(id);
		this.instrumentId.set('');
	}

	/** An instrument chosen from the list, kept on this device for the next payment here (Q-d). */
	chooseInstrument(method: PaymentMethodChoice, id: string): void {
		this.instrumentId.set(id);
		const kept = this.kept();
		kept[this.keyOf(method)] = id;
		try {
			this.page.defaultView?.localStorage.setItem(PAYMENT_INSTRUMENT_KEY, JSON.stringify(kept));
		} catch {
			// A private window starts from the store's default next time.
		}
	}

	/** A card's line: why it is greyed, else how its kind is taken; a cheque is a bank transfer that gives its number. */
	helpKey(method: PaymentMethodChoice): string {
		if (method.off) return `pm_off_${method.off}`;
		return method.systemKey === 'cheque' ? 'pm_card_help_cheque' : `pm_card_help_${method.kind}`;
	}

	/** The one usable instrument, shown rather than asked. */
	onlyOne(method: PaymentMethodChoice): string | null {
		const usable = method.instruments.filter((row) => !row.off);
		return method.instruments.length === 1 && usable.length === 1
			? (usable[0] as PaymentInstrumentChoice).path.join(' › ')
			: null;
	}

	/** Q-d: picked; else this person's last here; else the store's default; else the only usable one. */
	private standsFor(method: PaymentMethodChoice): string | null {
		const usable = method.instruments.filter((row) => !row.off);
		const chosen = this.instrumentId();
		if (chosen) return chosen;
		const last = this.kept()[this.keyOf(method)];
		if (last && usable.some((row) => row.id === last)) return last;
		const preset = usable.find((row) => row.isDefault);
		if (preset) return preset.id;
		return usable.length === 1 ? (usable[0] as PaymentInstrumentChoice).id : null;
	}

	private keyOf(method: PaymentMethodChoice): string {
		return `${this.place() ?? 'online'}:${method.id}`;
	}

	private kept(): Record<string, string> {
		try {
			const raw = this.page.defaultView?.localStorage.getItem(PAYMENT_INSTRUMENT_KEY);
			const value: unknown = raw ? JSON.parse(raw) : {};
			return value && typeof value === 'object' ? (value as Record<string, string>) : {};
		} catch {
			return {};
		}
	}
}
