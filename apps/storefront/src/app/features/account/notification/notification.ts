import { AsyncPipe, DatePipe, isPlatformBrowser } from '@angular/common';
import { Component, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { indianDay } from '@saha-textile/core-domain/gift-cards';
import { Observable, firstValueFrom } from 'rxjs';

import { refusalCode } from '@core/auth/refusal-code';
import { consentLocale, newRequestKey } from '@core/consent/consent-words';
import { OffersGateway } from '@core/consent/offers.gateway';
import { shortDay } from '@core/gift-cards/gift-card-words';
import { INotification } from '@data-access/interfaces/notification.interface';
import { injectNotificationsQuery } from '@data-access/queries/notification.queries';
import { NoData } from '@shared/ui/no-data/no-data';

import type { AccountOffersResponse, OfferChannel, OfferSwitchView } from '@saha-textile/contracts';

/** One switch row as the page draws it. */
export interface OfferRow {
	channel: OfferChannel;
	/** The row's title: "Offers by email". */
	title: string;
	/** The switch's own label: the consent words saved with the row ("Send me offers by email"). */
	label: string;
	/** Where it goes and since when, with its values. */
	line: { key: string; params: Record<string, string> };
	on: boolean;
	/** Off with no address to send to: nothing to turn on. */
	disabled: boolean;
}

/**
 * Account › Notifications. On top, offers by email and SMS (consent brief, approved by the owner on 23 Dec 2026): one
 * row per channel with where it goes, since when and a switch that saves at once and says "Saved". Both rows show for
 * every customer, whatever the country of their mobile. Below, the in-app notification list as before.
 */
@Component({
	selector: 'app-notification',
	templateUrl: './notification.html',
	styleUrls: ['./notification.scss'],
	imports: [NoData, AsyncPipe, DatePipe, TranslocoModule],
})
export class Notification {
	private readonly gateway = inject(OffersGateway);
	private readonly transloco = inject(TranslocoService);

	// Mark-as-read on destroy was a no-op stub with no backend, so it's dropped.
	private readonly notificationsQuery = injectNotificationsQuery();
	notification$: Observable<INotification[]> = toObservable(computed(() => this.notificationsQuery.data() ?? []));

	/** The two switches, once read. */
	readonly offers = signal<AccountOffersResponse | null>(null);
	/** "Saved. …" after a change, or a refusal, in the page's own alerts. */
	readonly saved = signal<string | null>(null);
	readonly refusal = signal<string | null>(null);
	readonly busy = signal(false);

	readonly rows = computed<OfferRow[]>(() => {
		const offers = this.offers();
		return offers ? [this.row('email', offers.email), this.row('sms', offers.sms)] : [];
	});

	constructor() {
		if (isPlatformBrowser(inject(PLATFORM_ID))) void this.load();
	}

	async load(): Promise<void> {
		try {
			this.offers.set(await firstValueFrom(this.gateway.accountOffers()));
		} catch (error) {
			this.refusal.set(this.refusalWords(error));
		}
	}

	/** A switch saves at once. A refusal puts the switch back and says why. */
	async toggle(channel: OfferChannel, input: HTMLInputElement): Promise<void> {
		const on = input.checked;
		if (this.busy()) {
			input.checked = !on;
			return;
		}
		this.busy.set(true);
		this.saved.set(null);
		this.refusal.set(null);
		try {
			const offers = await firstValueFrom(
				this.gateway.setAccountOffer(
					{ channel, on, requestKey: newRequestKey() },
					consentLocale(this.transloco.getActiveLang()),
				),
			);
			this.offers.set(offers);
			this.saved.set(`ofr_saved_${channel}_${on ? 'on' : 'off'}`);
		} catch (error) {
			input.checked = !on;
			this.refusal.set(this.refusalWords(error));
		} finally {
			this.busy.set(false);
		}
	}

	private row(channel: OfferChannel, view: OfferSwitchView): OfferRow {
		const lang = this.transloco.getActiveLang();
		const date = view.since ? shortDay(indianDay(new Date(view.since)), lang, true) : '';
		const address = view.address ?? '';
		let key = view.on ? 'ofr_row_on' : view.since ? 'ofr_row_off_since' : 'ofr_row_off';
		if (!view.address) key = `ofr_row_no_${channel}`;
		return {
			channel,
			title: `ofr_by_${channel}`,
			label: `ofr_account_${channel}`,
			line: { key, params: { address, date } },
			on: view.on,
			disabled: !view.address && !view.on,
		};
	}

	private refusalWords(error: unknown): string {
		const code = refusalCode(error);
		return code === 'offers_no_address' ? 'ofr_row_no_email' : 'something_went_wrong_please_try_again';
	}
}
