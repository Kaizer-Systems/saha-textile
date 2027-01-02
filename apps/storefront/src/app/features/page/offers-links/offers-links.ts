import { isPlatformBrowser } from '@angular/common';
import { Component, PLATFORM_ID, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { istDay } from '@saha-textile/core-domain/days';
import { lostCodeOf } from '@saha-textile/http-transport';
import { firstValueFrom } from 'rxjs';

import { refusalCode } from '@core/auth/refusal-code';
import { consentLocale, newRequestKey, welcomeCouponLines } from '@core/consent/consent-words';
import { OffersGateway } from '@core/consent/offers.gateway';
import { shortDay, wholeMoney } from '@core/gift-cards/gift-card-words';
import { NotificationService } from '@data-access/services/notification.service';
import { Newsletter } from '@features/themes/widgets/newsletter/newsletter';
import { Breadcrumb } from '@shared/ui/breadcrumb/breadcrumb';
import { translatedBreadcrumb } from '@shared/util/breadcrumb-i18n';

import type { NewsletterConfirmResult, OfferChannel, OffersLinkStatus } from '@saha-textile/contracts';

/** What the card shows. */
export type OffersView =
	| { kind: 'loading' }
	/** A personal stop link, read: the choice (`choose`), just Confirm (`confirm`), or already off. */
	| { kind: 'stop'; link: OffersLinkStatus }
	/** Confirmed: what stopped, and the Undo that turns back on exactly that. */
	| { kind: 'done'; stopped: OfferChannel[]; undoToken: string | null }
	/** Undo or Turn back on: what is on again. */
	| { kind: 'restored'; restored: OfferChannel[] }
	/** A guest's newsletter link, confirmed (or opened again). */
	| { kind: 'confirmed'; result: NewsletterConfirmResult }
	/** A link that did nothing, or wasn't read: why, and whether to offer the newsletter box to try again. */
	| { kind: 'problem'; words: string; newsletter: boolean };

/** The words for a refusal on this page. */
const PROBLEM_WORDS: Readonly<Record<string, string>> = {
	rate_limited: 'ofr_try_later',
	offers_undo_stale: 'ofr_undo_stale',
	newsletter_link_expired: 'ofr_link_run_out',
	newsletter_link_invalid: 'ofr_link_no_longer_works',
	offers_link_invalid: 'ofr_link_no_longer_works',
};

/**
 * The page a personal offers link opens (consent brief, approved by the owner on 23 Dec 2026), on the sign-in page's
 * own layout and card:
 *
 * - `/offers?stop=<link>`: from the Unsubscribe link in an offer email or the stop link in an offer SMS. No sign-in:
 *   the link itself proves it came to this person. Opening changes nothing; the page asks after it opens, so a mail
 *   system that only fetches links stops nobody. With both channels on, the choice "this channel only" (picked) or
 *   "all offers"; then Confirm; then done, with Undo, which turns back on exactly what that stop turned off.
 * - `/offers?confirm=<link>`: a guest's newsletter confirmation: "You're on the list", the welcome coupon read from the
 *   coupon itself when one is offered (or the line that the promised one has ended), and "Create your account to
 *   shop".
 */
@Component({
	selector: 'app-offers-links',
	templateUrl: './offers-links.html',
	imports: [Breadcrumb, RouterLink, TranslocoModule, Newsletter],
})
export class OffersLinks {
	private readonly gateway = inject(OffersGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly transloco = inject(TranslocoService);
	private readonly notifications = inject(NotificationService);

	readonly breadcrumb = translatedBreadcrumb('ofr_title');
	readonly view = signal<OffersView>({ kind: 'loading' });
	/** The stop page's choice: this channel only, or all offers. */
	readonly scope = signal<'channel' | 'all'>('channel');
	readonly busy = signal(false);
	/** One key per action, so a double press or a retry is saved once. */
	private keys = { stop: newRequestKey(), restore: newRequestKey() };

	private readonly stopToken = this.route.snapshot.queryParamMap.get('stop') ?? '';
	private readonly confirmToken = this.route.snapshot.queryParamMap.get('confirm') ?? '';

	constructor() {
		if (isPlatformBrowser(inject(PLATFORM_ID))) void this.open();
	}

	/** Reads the link after the page opens. Nothing changes until the person presses a button. */
	async open(): Promise<void> {
		if (this.confirmToken) return this.confirmNewsletter();
		if (!this.stopToken) return this.problem('offers_link_invalid');
		try {
			this.view.set({ kind: 'stop', link: await firstValueFrom(this.gateway.readLink(this.stopToken)) });
		} catch (error) {
			this.failed(error);
		}
	}

	private async confirmNewsletter(): Promise<void> {
		try {
			const result = await firstValueFrom(this.gateway.confirmNewsletter(this.confirmToken));
			this.view.set({ kind: 'confirmed', result });
		} catch (error) {
			this.failed(error, true);
		}
	}

	/** Confirm: stops this channel, or all offers, as chosen (a link with one channel on has no choice). */
	async confirmStop(): Promise<void> {
		const view = this.view();
		if (view.kind !== 'stop' || this.busy()) return;
		this.busy.set(true);
		try {
			const result = await firstValueFrom(
				this.gateway.stop({
					token: this.stopToken,
					scope: view.link.state === 'choose' ? this.scope() : 'channel',
					requestKey: this.keys.stop,
					locale: this.locale(),
				}),
			);
			this.keys.restore = newRequestKey();
			this.view.set({ kind: 'done', stopped: result.stopped, undoToken: result.undoToken });
		} catch (error) {
			this.failed(error);
		} finally {
			this.busy.set(false);
		}
	}

	/** Undo on the done page, or Turn back on for a link whose channel is already off. */
	async restore(): Promise<void> {
		const view = this.view();
		if (this.busy() || (view.kind !== 'done' && view.kind !== 'stop')) return;
		this.busy.set(true);
		const common = { requestKey: this.keys.restore, locale: this.locale() };
		try {
			const result = await firstValueFrom(
				view.kind === 'done'
					? this.gateway.undo({ undoToken: view.undoToken ?? '', ...common })
					: this.gateway.resume({ token: this.stopToken, ...common }),
			);
			this.keys.stop = newRequestKey();
			this.view.set({ kind: 'restored', restored: result.restored });
		} catch (error) {
			this.failed(error);
		} finally {
			this.busy.set(false);
		}
	}

	/** The card's heading for a stop link: "Offers by email" or "Offers by SMS". */
	channelTitle(channel: OfferChannel): string {
		return channel === 'email' ? 'ofr_by_email' : 'ofr_by_sms';
	}

	/** "Stop offers by email only" for the choice, "Stop offers by email" when it is the only one. */
	stopWords(channel: OfferChannel, only: boolean): string {
		return `ofr_stop_${channel}${only ? '_only' : ''}`;
	}

	/** What stopped, or what is back on: by email, by SMS, or both. */
	channelsWords(prefix: 'ofr_done' | 'ofr_back_on', channels: readonly OfferChannel[]): string {
		return `${prefix}_${channels.length > 1 ? 'all' : (channels[0] ?? 'email')}`;
	}

	/** The welcome coupon's lines, from the coupon itself, in the page's language. */
	couponLines(result: NewsletterConfirmResult): { gives: string; until: string | null } | null {
		if (!result.coupon) return null;
		const lang = this.transloco.getActiveLang();
		return welcomeCouponLines(
			result.coupon,
			(key, params) => this.transloco.translate(key, params),
			(amount) => wholeMoney(amount),
			(iso) => shortDay(istDay(new Date(iso)), lang, true),
		);
	}

	copyCode(code: string): void {
		void navigator.clipboard.writeText(code);
	}

	private locale() {
		return consentLocale(this.transloco.getActiveLang());
	}

	/**
	 * Says why a call failed. When no answer came, nothing is known about the link: a card with its button stays as it is,
	 * its choice and its key too, so the next press does the same thing once; a link not read yet says so in its card.
	 */
	private failed(error: unknown, newsletter = false): void {
		const lost = lostCodeOf(error);
		if (!lost) this.problem(refusalCode(error), newsletter);
		else if (this.view().kind === 'loading') this.view.set({ kind: 'problem', words: lost, newsletter: false });
		else this.notifications.showError(this.transloco.translate(lost));
	}

	/** A link that did nothing. A newsletter link offers the box to try again. */
	private problem(code: string, newsletter = false): void {
		this.view.set({ kind: 'problem', words: PROBLEM_WORDS[code] ?? 'ofr_link_no_longer_works', newsletter });
	}
}
