import { AsyncPipe, DatePipe, isPlatformBrowser } from '@angular/common';
import { Component, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { istDay } from '@saha-textile/core-domain/days';
import { Observable, firstValueFrom } from 'rxjs';

import { refusalCode } from '@core/auth/refusal-code';
import { consentLocale, newRequestKey } from '@core/consent/consent-words';
import { OffersGateway } from '@core/consent/offers.gateway';
import { shortDay } from '@core/gift-cards/gift-card-words';
import { INotification } from '@data-access/interfaces/notification.interface';
import { injectNotificationsQuery } from '@data-access/queries/notification.queries';
import { NoData } from '@shared/ui/no-data/no-data';

import type { AccountOffersResponse, OfferChannel, OfferSource, OfferSwitchView } from '@saha-textile/contracts';

/** Where a switch was last set, in words to the customer. A closed account has none: the line ends at the date. */
const HOW: Readonly<Partial<Record<OfferSource, string>>> = {
	signup: 'ofr_how_signup',
	activation: 'ofr_how_activation',
	account: 'ofr_how_account',
	newsletter_box: 'ofr_how_newsletter',
	newsletter_confirm: 'ofr_how_newsletter',
	email_link: 'ofr_how_email_link',
	sms_link: 'ofr_how_sms_link',
	link_undo: 'ofr_how_link_undo',
	mail_app: 'ofr_how_mail_app',
	admin: 'ofr_how_admin',
};

/** One switch row as the page draws it. */
export interface OfferRow {
	channel: OfferChannel;
	/** The row's title: "Offers by email". */
	title: string;
	/** The switch's own label: the consent words saved with the row ("Send me offers by email"). */
	label: string;
	/** Where it goes and since when, with its values. */
	line: { key: string; params: Record<string, string> };
	/** Where it was last set, after the date ("at sign-up"); null when there is no date or no words for it. */
	how: string | null;
	on: boolean;
	/** Off with no address to send to: nothing to turn on. */
	disabled: boolean;
}

/**
 * Account › Notifications. On top, offers by email and SMS (consent brief, approved by the owner on 23 Dec 2026): one
 * row per channel with where it goes, since when, where it was last set, and a switch that saves at once and says
 * "Saved". Both rows show for every customer, whatever the country of their mobile. Below, the in-app notification
 * list as before.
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

	/**
	 * A switch saves at once, for the address its row shows. A refusal puts the switch back and says why. When the
	 * account has another address by now, nothing was saved: the row shows that one, with its switch as it stands.
	 */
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
					{ channel, on, address: this.offers()?.[channel].address, requestKey: newRequestKey() },
					consentLocale(this.transloco.getActiveLang()),
				),
			);
			this.offers.set(offers);
			input.checked = offers[channel].on;
			if (offers[channel].on === on) this.saved.set(`ofr_saved_${channel}_${on ? 'on' : 'off'}`);
		} catch (error) {
			input.checked = !on;
			this.refusal.set(this.refusalWords(error));
		} finally {
			this.busy.set(false);
		}
	}

	private row(channel: OfferChannel, view: OfferSwitchView): OfferRow {
		const lang = this.transloco.getActiveLang();
		const date = view.since ? shortDay(istDay(new Date(view.since)), lang, true) : '';
		const address = view.address ?? '';
		let key = view.on ? 'ofr_row_on' : view.since ? 'ofr_row_off_since' : 'ofr_row_off';
		if (!view.address) key = `ofr_row_no_${channel}`;
		return {
			channel,
			title: `ofr_by_${channel}`,
			label: `ofr_account_${channel}`,
			line: { key, params: { address, date } },
			how: view.address && view.since ? this.how(channel, view.source) : null,
			on: view.on,
			disabled: !view.address && !view.on,
		};
	}

	/** The approved words for each place (consent brief, question 4 A, 24 Dec 2026). */
	private how(channel: OfferChannel, source: OfferSource | null): string | null {
		if (source === 'contact_change') return `ofr_how_contact_change_${channel}`;
		return (source && HOW[source]) ?? null;
	}

	private refusalWords(error: unknown): string {
		const code = refusalCode(error);
		return code === 'offers_no_address' ? 'ofr_row_no_email' : 'something_went_wrong_please_try_again';
	}
}
