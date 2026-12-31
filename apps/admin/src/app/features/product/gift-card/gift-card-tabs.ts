import { Component, computed, effect, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { filter, map } from 'rxjs';

import { injectGiftCardDesigns } from '@core/gift-cards/gift-cards.gateway';
import { AuthStore } from '@core/state/auth.store';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';

/** One tab of Products › Gift card: its own address and the permission that opens it. */
export interface GiftCardTab {
	path: 'occasions' | 'amounts' | 'sold';
	permission: string;
}

/** The tabs, in order: occasions and designs (products), amounts and rules (settings), sold cards (customers). */
export const GIFT_CARD_TABS: readonly GiftCardTab[] = [
	{ path: 'occasions', permission: 'product.index' },
	{ path: 'amounts', permission: 'setting.index' },
	{ path: 'sold', permission: 'customer.index' },
];

/**
 * Products › Gift card with real tabs (gift card face brief, owner's choice 11 Dec 2026): the tab bar stays and each tab
 * opens inside the page at its own address (/product/gift-card/occasions, /amounts, /sold), so refresh, Back and links
 * land on the tab. Each tab shows the section built once: the occasions and designs, Settings › Gift cards' form, and
 * Customers › Gift cards' list. A tab the person may not open is hidden; the bare address opens the first they may.
 */
@Component({
	selector: 'app-gift-card-tabs',
	templateUrl: './gift-card-tabs.html',
	imports: [TranslocoModule, RouterLink, RouterLinkActive, RouterOutlet, PageWrapper],
})
export class GiftCardTabs {
	private readonly auth = inject(AuthStore);
	private readonly router = inject(Router);
	private readonly designs = injectGiftCardDesigns();

	readonly tabs = computed(() => GIFT_CARD_TABS.filter((tab) => this.auth.permissions().includes(tab.permission)));
	readonly occasionCount = computed(() => this.designs.data()?.occasions.length ?? '—');
	readonly designCount = computed(() => this.designs.data()?.designs.length ?? '—');

	private readonly url = toSignal(
		this.router.events.pipe(
			filter((event) => event instanceof NavigationEnd),
			map(() => this.router.url),
		),
		{ initialValue: this.router.url },
	);

	constructor() {
		// A tab the person may not open sends them to the first one they may.
		effect(() => {
			const tabs = this.tabs();
			const here = /\/product\/gift-card\/(\w+)/.exec(this.url())?.[1];
			if (!tabs.length || tabs.some((tab) => tab.path === here)) return;
			void this.router.navigate(['/product/gift-card', tabs[0]?.path], { replaceUrl: true });
		});
	}
}
