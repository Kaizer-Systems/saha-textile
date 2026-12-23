import { AsyncPipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { Title } from '@angular/platform-browser';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { distinctUntilChanged, filter, map, Observable, startWith, switchMap } from 'rxjs';

import { LoaderStore } from '@core/state/loader.store';
import { Breadcrumb } from '@shared/ui/breadcrumb/breadcrumb';
import { Button } from '@shared/ui/button/button';
import { Loader } from '@shared/ui/loader/loader';
import { SITE_NAME, translatedBreadcrumb } from '@shared/util/breadcrumb-i18n';

import { Sidebar } from './sidebar/sidebar';

/** Each account page's sidebar entry, by its path; the tab is named after it. */
const ACCOUNT_PAGE_TITLES: ReadonlyArray<readonly [string, string]> = [
	['/account/login-methods', 'sign_in_methods'],
	['/account/notifications', 'notifications'],
	['/account/bank-details', 'bank_details'],
	['/account/wallet', 'my_wallet'],
	['/account/point', 'earning_points'],
	['/account/order', 'my_orders'],
	['/account/refund', 'refund_history'],
	['/account/gift-cards', 'gc_account_title'],
	['/account/addresses', 'saved_address'],
];

/** The translation key of the account page a URL shows: its sidebar entry, or Dashboard. */
export function accountTitleKey(url: string): string {
	const path = url.split(/[?#]/)[0] as string;
	return ACCOUNT_PAGE_TITLES.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`))?.[1] ?? 'dashboard';
}

@Component({
	selector: 'app-account',
	templateUrl: './account.html',
	styleUrls: ['./account.scss'],
	imports: [Breadcrumb, Sidebar, Loader, Button, RouterOutlet, AsyncPipe, TranslocoModule],
})
export class Account {
	private loaderStore = inject(LoaderStore);

	loadingStatus$: Observable<boolean> = toObservable(this.loaderStore.status);

	public open: boolean = false;
	/** The breadcrumb reads "Dashboard" on every account page, as the approved pictures draw it. */
	public breadcrumb = translatedBreadcrumb('dashboard', undefined, false);

	private readonly router = inject(Router);
	private readonly transloco = inject(TranslocoService);
	private readonly title = inject(Title);

	constructor() {
		// The browser tab names the page you're on ("My Wallet | Saha Textile"), following each navigation and language.
		this.router.events
			.pipe(
				filter((event) => event instanceof NavigationEnd),
				startWith(null),
				map(() => accountTitleKey(this.router.url)),
				distinctUntilChanged(),
				switchMap((key) => this.transloco.selectTranslate<string>(key)),
				takeUntilDestroyed(),
			)
			.subscribe((label) => this.title.setTitle(`${label} | ${SITE_NAME}`));
	}

	openMenu(value: boolean) {
		this.open = value;
	}
}
