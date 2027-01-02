import { isPlatformBrowser } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, PLATFORM_ID, inject } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';

import { ToastrService } from '@damjantonkli/ngx-toastr';
import { TranslocoService } from '@jsverse/transloco';
import { exhaustMap, filter, firstValueFrom, merge } from 'rxjs';

import { backgroundRequest } from '@core/interceptors/background-request';
import { AuthStore } from '@core/state/auth.store';
import { ErrorService } from '@data-access/services/error.service';

import { type NotifyIntent, claimNotifyIntent, forgetNotifyIntent, readNotifyIntents } from './notify-intent';
import { environment } from '../../../../public/environments/environment';

/** Answers that don't settle the request: signed out meanwhile, the token of the forms, a wait, too many at once. */
const NOT_SETTLED: ReadonlySet<number> = new Set([401, 403, 408, 425, 429]);

/**
 * "Tell me when it's back", asked by somebody who was not signed in. It is sent once they are, whichever way they signed
 * in, and kept in the tab until the shop has answered that it is saved. Without an answer it goes again at the next
 * page, for the same account only; the API keeps one row per customer and variant, so nothing is added twice.
 */
@Injectable({ providedIn: 'root' })
export class KeptStockAlerts {
	private readonly http = inject(HttpClient);
	private readonly router = inject(Router);
	private readonly authStore = inject(AuthStore);
	private readonly toastr = inject(ToastrService);
	private readonly transloco = inject(TranslocoService);
	private readonly errors = inject(ErrorService);

	/** An outage is said once, not at every page while it lasts. */
	private outageSaid = false;

	constructor() {
		if (!isPlatformBrowser(inject(PLATFORM_ID))) return;
		const pages = this.router.events.pipe(filter((event) => event instanceof NavigationEnd));
		merge(toObservable(this.authStore.user), pages)
			.pipe(
				exhaustMap(() => this.sendAll()),
				takeUntilDestroyed(),
			)
			.subscribe();
	}

	private async sendAll(): Promise<void> {
		const me = this.authStore.user()?.id;
		// The sign-in pages lead on to another one; there the new session and its token have settled.
		if (!me || this.router.url.startsWith('/auth/')) return;
		let saved = false;
		for (const intent of readNotifyIntents(sessionStorage)) {
			// Signed out while the one before was asked: the rest waits for the next sign-in.
			if (this.authStore.user()?.id !== me) break;
			if (intent.by !== null && intent.by !== me) forgetNotifyIntent(sessionStorage, intent);
			else if (await this.send(claimNotifyIntent(sessionStorage, intent, me))) saved = true;
		}
		if (saved) this.toastr.success(this.transloco.translate('stock_alert_saved'));
	}

	/** Whether the shop has answered that it is saved. */
	private async send(intent: NotifyIntent): Promise<boolean> {
		const url = `${environment.apiUrl}/catalog/products/${encodeURIComponent(intent.slug)}/stock-alerts`;
		const options = { withCredentials: true, context: backgroundRequest() };
		try {
			await firstValueFrom(this.http.post(url, { variantSku: intent.variant }, options));
			forgetNotifyIntent(sessionStorage, intent);
			return true;
		} catch (error) {
			this.notSaved(intent, error as HttpErrorResponse);
			return false;
		}
	}

	private notSaved(intent: NotifyIntent, error: HttpErrorResponse): void {
		const refused = error.status >= 400 && error.status < 500 && !NOT_SETTLED.has(error.status);
		if (refused) forgetNotifyIntent(sessionStorage, intent);
		// A session that ended is no news of this request: it goes at the next sign-in.
		else if (error.status === 401 || this.outageSaid) return;
		else this.outageSaid = true;
		this.toastr.error(this.errors.getClientErrorMessage(error));
	}
}
