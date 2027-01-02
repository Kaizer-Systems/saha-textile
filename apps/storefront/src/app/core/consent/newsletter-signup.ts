import { inject, Injectable } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';

import { refusalCode } from '@core/auth/refusal-code';
import { AuthStore } from '@core/state/auth.store';

import { consentLocale, NEWSLETTER_WORDS_DATE, newRequestKey } from './consent-words';
import { OffersGateway } from './offers.gateway';

import type { NewsletterPlace, NewsletterSectionRef } from '@saha-textile/contracts';

/** The status line under the box: a key and its values. */
export interface NewsletterNotice {
	key: string;
	params?: Record<string, string>;
	/** True when the address is on the list (or waiting for its confirmation): the popup stops asking. */
	joined: boolean;
}

/** The words for a refusal of the newsletter box. */
const REFUSAL_WORDS: Readonly<Record<string, string>> = {
	newsletter_no_email: 'ofr_newsletter_no_email',
	// The account's email was changed at that very moment: the next press says yes for the new one.
	offers_address_changed: 'something_went_wrong_please_try_again',
	rate_limited: 'ofr_try_later',
	validation_failed: 'invalid_email',
};

/**
 * The newsletter box on the home page and the newsletter popup (consent brief, approved by the owner on 23 Dec 2026).
 *
 * A guest gets "Check your email": one confirm link goes out, and nothing is switched on until it is tapped. The line
 * is the same whatever address is typed, so the box never tells anyone whether an address is already on the list.
 * Signed in, email offers turn on at once for the account's own (proven) email, with no confirmation email and no
 * welcome coupon.
 *
 * A join names the words the person saw, so the API saves those and no others: the place (box or popup) with the
 * version of its own words, or, for a box staff wrote in Page Builder, the published page and section it stands in. The
 * words themselves are never sent: the API finds them.
 */
@Injectable({ providedIn: 'root' })
export class NewsletterSignup {
	private readonly gateway = inject(OffersGateway);
	private readonly auth = inject(AuthStore);
	private readonly transloco = inject(TranslocoService);

	/**
	 * Joins with the typed address (a guest) or the account's own email (signed in). `section` is the box's place on a
	 * Page Builder page, when staff wrote its words. Null: nothing to send.
	 */
	async join(
		typed: string,
		place: NewsletterPlace,
		section: NewsletterSectionRef | null = null,
	): Promise<NewsletterNotice | null> {
		const email = typed.trim();
		const signedIn = this.auth.isAuthenticated();
		if (!signedIn && !email) return null;
		try {
			const result = await firstValueFrom(
				this.gateway.subscribe({
					...(signedIn ? {} : { email }),
					place,
					...(section ? { section } : { wording: { date: NEWSLETTER_WORDS_DATE[place] } }),
					locale: consentLocale(this.transloco.getActiveLang()),
					requestKey: newRequestKey(),
				}),
			);
			return result.status === 'subscribed'
				? { key: 'ofr_subscribed', params: { email: this.auth.email() }, joined: true }
				: { key: 'ofr_check_email', params: { email }, joined: true };
		} catch (error) {
			return {
				key: REFUSAL_WORDS[refusalCode(error)] ?? 'something_went_wrong_please_try_again',
				joined: false,
			};
		}
	}
}
