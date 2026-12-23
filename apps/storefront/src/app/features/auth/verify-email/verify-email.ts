import { isPlatformBrowser } from '@angular/common';
import { Component, PLATFORM_ID, inject } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';

import { accountLinkWords } from '@core/consent/consent-words';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

/**
 * The "verify your email" link (`/auth/verify-email?token=`), a page with no screen of its own (consent brief, under
 * the owner's link rules, approved 23 Dec 2026). After it opens in the browser it sends the token: the email is marked
 * proven and an active account is signed in, then the home page shows "Your email address is confirmed.". A used,
 * expired or broken link changes nothing and lands on the home page with the toast saying which.
 *
 * Nothing is sent from the server render: a mail system that only fetches links uses nothing up, and the session
 * cookie belongs to the browser.
 */
@Component({
	selector: 'app-verify-email',
	template: '',
})
export class VerifyEmail {
	private readonly authStore = inject(AuthStore);
	private readonly router = inject(Router);
	private readonly route = inject(ActivatedRoute);
	private readonly transloco = inject(TranslocoService);
	private readonly notifications = inject(NotificationService);

	constructor() {
		if (isPlatformBrowser(inject(PLATFORM_ID))) void this.redeem();
	}

	async redeem(): Promise<void> {
		const token = this.route.snapshot.queryParamMap.get('token') ?? '';
		const outcome = token ? await this.authStore.verifyEmail(token) : { refusal: 'link_invalid' };
		if ('refusal' in outcome)
			this.notifications.showError(this.transloco.translate(accountLinkWords(outcome.refusal)));
		else this.notifications.showSuccess(this.transloco.translate('email_confirmed'));
		await this.router.navigateByUrl('/');
	}
}
