import { inject, Injectable } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';

import { refusalCode } from '@core/auth/refusal-code';
import { AuthStore } from '@core/state/auth.store';

import { consentLocale, newRequestKey } from './consent-words';
import { OffersGateway } from './offers.gateway';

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
 * The box's words are saved with the API's newest `newsletter_box` wording (the request leaves the date out).
 */
@Injectable({ providedIn: 'root' })
export class NewsletterSignup {
	private readonly gateway = inject(OffersGateway);
	private readonly auth = inject(AuthStore);
	private readonly transloco = inject(TranslocoService);

	/** Joins with the typed address (a guest) or the account's own email (signed in). Null: nothing to send. */
	async join(typed: string): Promise<NewsletterNotice | null> {
		const email = typed.trim();
		const signedIn = this.auth.isAuthenticated();
		if (!signedIn && !email) return null;
		try {
			const result = await firstValueFrom(
				this.gateway.subscribe({
					...(signedIn ? {} : { email }),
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
