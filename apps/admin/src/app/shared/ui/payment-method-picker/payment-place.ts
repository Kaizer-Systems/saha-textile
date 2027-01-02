import { Component, DOCUMENT, effect, inject, input, model, signal, untracked } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { LocationsGateway } from '@core/locations/locations.gateway';

/** Where each person's last "Where was this payment taken?" is kept, on this device (revision 11, K3). */
export const PAYMENT_PLACE_KEY = 'saha-textile-payment-place';
/** The select's value for "Not at a store". */
export const NOT_AT_A_STORE = 'online';

/**
 * Brief 26 revision 11 (Q-b, K3): where a payment is taken, which the payment-method list follows. A place the screen
 * already knows (the counter's store) is used as it is. Otherwise staff tied to one store, and anyone whose header chip
 * is on a store, use that store unasked; on "All locations" the pop-up first asks, with the stores and "Not at a
 * store". The existing form select; nothing of its own to style.
 */
@Component({
	selector: 'app-payment-place',
	imports: [Select2, Select2OptionDirective, TranslocoModule],
	templateUrl: './payment-place.html',
	host: { '[class.col-12]': 'asking()', '[class.d-none]': '!asking()' },
})
export class PaymentPlaceComponent {
	private readonly locations = inject(LocationsGateway);
	private readonly page = inject(DOCUMENT);

	/** A place the screen already knows: a store's id, or null for not at a store; undefined to work it out. */
	readonly fixed = input<string | null | undefined>(undefined);
	/** The start of the select's id, so two pickers on one page don't clash. */
	readonly idPrefix = input('pay');
	/** Where the payment was taken: a store's id, null for not at a store; undefined until it is known. */
	readonly place = model<string | null | undefined>(undefined);

	readonly asking = signal(false);
	readonly stores = signal<{ id: string; name: string }[]>([]);
	/** The select's value: '' while none is chosen, `online` for not at a store, or a store's id. */
	readonly choice = signal('');
	readonly notAtAStore = NOT_AT_A_STORE;

	constructor() {
		let worked = false;
		effect(() => {
			const fixed = this.fixed();
			untracked(() => {
				if (fixed !== undefined) {
					this.asking.set(false);
					this.place.set(fixed);
				} else if (!worked) {
					worked = true;
					void this.workOut();
				}
			});
		});
	}

	/** The chip on one store: that store. On All locations: ask, starting from this person's last answer here. */
	private async workOut(): Promise<void> {
		const chip = await firstValueFrom(this.locations.chip()).catch(() => null);
		if (chip && !chip.allLocations && chip.current) {
			this.place.set(chip.current.id);
			return;
		}
		const rows = await firstValueFrom(this.locations.list()).catch(() => []);
		this.stores.set(rows.filter((row) => row.active && row.store).map((row) => ({ id: row.id, name: row.name })));
		this.asking.set(true);
		const last = this.remembered();
		if (last === NOT_AT_A_STORE || this.stores().some((store) => store.id === last)) this.choose(last as string);
	}

	choose(value: string): void {
		this.choice.set(value);
		this.place.set(value === NOT_AT_A_STORE ? null : value || undefined);
		if (value) this.remember(value);
	}

	private remembered(): string | null {
		try {
			return this.page.defaultView?.localStorage.getItem(PAYMENT_PLACE_KEY) ?? null;
		} catch {
			return null;
		}
	}

	private remember(value: string): void {
		try {
			this.page.defaultView?.localStorage.setItem(PAYMENT_PLACE_KEY, value);
		} catch {
			// A private window asks again next time.
		}
	}
}
