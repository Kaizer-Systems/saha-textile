import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbNavModule } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';

import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { YouTubeGateway } from '@core/media/content-blocks.gateway';
import { openedByQuery } from '@core/state/opened-record';
import { injectCategoriesQuery } from '@data-access/queries/category.queries';
import { injectStorefrontSettingsQuery } from '@data-access/queries/search-term.queries';
import { codedRefusalKey } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';
import { SearchTermService } from '@data-access/services/search-term.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { AdvancedDropdown } from '@shared/ui/advanced-dropdown/advanced-dropdown';
import { Button } from '@shared/ui/button/button';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { MadeFrom } from '@shared/util/made-from';

import type {
	ShareApp,
	StorefrontSettingsView,
	StorefrontSettingsWrite,
	YouTubeFeedStatus,
} from '@saha-textile/contracts';

/**
 * The share menu's apps, in menu order. A copy of the contracts' `SHARE_APPS`: the admin may only
 * import types from `@saha-textile/contracts` (its build is CommonJS, which the browser cannot
 * load), and the spec keeps the two lists the same.
 */
export const SHARE_APPS: readonly ShareApp[] = [
	'whatsapp',
	'instagram',
	'facebook',
	'telegram',
	'email',
	'x',
	'linkedin',
	'pinterest',
];

/** The tabs, by the id the address uses. */
const TABS = ['search', 'youtube', 'share'];

type Values = Omit<StorefrontSettingsWrite, 'expectedUpdatedAt'>;

/** The rail's places: the home page, as its switch says, and the others as they are. */
const rail = (stored: readonly string[], onHome: boolean): string[] => [
	...(onHome ? ['home'] : []),
	...stored.filter((placement) => placement !== 'home'),
];

/** What the form shows for these settings. */
const valuesOf = ({ search, youtube, share }: StorefrontSettingsView): Values => ({
	search: { showFirstCategoryIds: [...search.showFirstCategoryIds] },
	youtube: {
		channelHandle: youtube.channelHandle,
		displayCount: youtube.displayCount,
		railPlacements: rail(youtube.railPlacements, youtube.railPlacements.includes('home')),
	},
	share: {
		onProductPages: share.onProductPages,
		xHandle: share.xHandle,
		hashtags: share.hashtags,
		apps: SHARE_APPS.filter((app) => share.apps.includes(app)),
	},
});

const copyOf = ({ updatedAt }: StorefrontSettingsView) => ({ id: 'storefront', updatedAt });

/** The word key of a refused save: a tab's own words where the answer names one of its fields. */
function refusedIn(error: unknown): string {
	const body = (error as { error?: { error?: { issues?: { path?: unknown }[] } } }).error?.error;
	const tab = String(body?.issues?.[0]?.path).split('.')[0];
	return tab === 'youtube' || tab === 'share' ? `${tab}_settings_rejected` : 'storefront_settings_rejected';
}

/**
 * Store front › Storefront settings (brief approved 2026-11-08): small shop-wide switches, one
 * group per side tab in the Theme Options layout, and one Save for them all. Search is the first group; YouTube (video page
 * brief, 2026-11-10) holds the channel, the home rail and the daily refresh's state. Sharing
 * (share brief D4) holds the share menu's shop-wide choices.
 */
@Component({
	selector: 'app-storefront-setting',
	templateUrl: './storefront-setting.html',
	imports: [
		PageWrapper,
		FormsModule,
		NgbNavModule,
		FormFields,
		AdvancedDropdown,
		Button,
		HasPermissionDirective,
		TranslocoModule,
		AdminDatePipe,
	],
})
export class StorefrontSetting {
	private terms = inject(SearchTermService);
	private notifier = inject(NotificationService);
	private transloco = inject(TranslocoService);
	private queryClient = inject(QueryClient);
	private youtube = inject(YouTubeGateway);

	/** The open tab; `?tab=youtube` or `?tab=share` opens another (the admin search links there). */
	active = 'search';
	private readonly settingsQuery = injectStorefrontSettingsQuery();
	/** Save is off until the page is read, so an early press never writes empty fields over what is stored. */
	readonly opened = openedByQuery(() => true, this.settingsQuery);
	readonly saving = signal(false);
	/** The settings the form was filled from: its save names them, so somebody else's newer Save is never written over. */
	private readonly made = new MadeFrom<Values>();
	private readonly categoriesQuery = injectCategoriesQuery(() => ({ type: 'product', status: 1 }));
	readonly categories = computed(() => this.categoriesQuery.data()?.data ?? []);
	/** The saved categories, handed to the picker once; picks after that stay inside it. */
	readonly saved = signal<string[]>([]);
	readonly showFirst = signal<string[]>([]);

	/** The YouTube tab. */
	readonly channelHandle = signal('');
	readonly displayCount = signal(8);
	readonly onHome = signal(true);
	private placements: string[] = ['home'];
	readonly status = signal<YouTubeFeedStatus | null>(null);
	readonly refreshing = signal(false);

	/** The Sharing tab. */
	readonly shareApps = SHARE_APPS;
	/** The Share button on every product page; off takes it from all of them. */
	readonly shareOnProducts = signal(true);
	readonly xHandle = signal('');
	readonly hashtags = signal(true);
	readonly listedApps = signal<ShareApp[]>([...SHARE_APPS]);

	constructor() {
		inject(ActivatedRoute)
			.queryParamMap.pipe(takeUntilDestroyed())
			.subscribe((params) => {
				const tab = params.get('tab');
				if (tab && TABS.includes(tab)) this.active = tab;
			});
		this.loadStatus();
		effect(() => {
			const settings = this.settingsQuery.data();
			if (!settings) return;
			untracked(() => {
				if (this.made.fillsWith(copyOf(settings), valuesOf(settings), this.shown())) this.fill(settings);
			});
		});
	}

	private fill({ search, youtube, share }: StorefrontSettingsView): void {
		this.saved.set([...search.showFirstCategoryIds]);
		this.showFirst.set([...search.showFirstCategoryIds]);
		this.channelHandle.set(youtube.channelHandle);
		this.displayCount.set(youtube.displayCount);
		this.placements = youtube.railPlacements;
		this.onHome.set(youtube.railPlacements.includes('home'));
		this.shareOnProducts.set(share.onProductPages);
		this.xHandle.set(share.xHandle);
		this.hashtags.set(share.hashtags);
		this.listedApps.set(SHARE_APPS.filter((app) => share.apps.includes(app)));
	}

	/** What the form shows, as its save sends it. */
	private shown(): Values {
		return {
			search: { showFirstCategoryIds: [...this.showFirst()] },
			youtube: {
				channelHandle: this.channelHandle().trim(),
				displayCount: Math.min(24, Math.max(1, Math.round(this.displayCount()))),
				railPlacements: rail(this.placements, this.onHome()),
			},
			share: {
				onProductPages: this.shareOnProducts(),
				xHandle: this.xHandle().trim(),
				hashtags: this.hashtags(),
				apps: [...this.listedApps()],
			},
		};
	}

	selectShowFirst(ids: string[]) {
		if (Array.isArray(ids)) this.showFirst.set(ids.map(String));
	}

	/** Ticks an app on or off, keeping the menu's own order. */
	toggleApp(app: ShareApp, on: boolean): void {
		const listed = new Set(this.listedApps());
		if (on) listed.add(app);
		else listed.delete(app);
		this.listedApps.set(SHARE_APPS.filter((item) => listed.has(item)));
	}

	loadStatus(): void {
		this.youtube.status().subscribe((status) => this.status.set(status));
	}

	/** Queues the daily refresh now; the status line reads again once it has had time to run. */
	refreshNow(): void {
		this.refreshing.set(true);
		this.youtube.refresh().subscribe({
			next: () => {
				this.notifier.showSuccess(this.transloco.translate('youtube_refresh_started'));
				setTimeout(() => {
					this.refreshing.set(false);
					this.loadStatus();
				}, 15_000);
			},
			error: () => {
				this.refreshing.set(false);
				this.notifier.showError(this.transloco.translate('youtube_refresh_failed'));
			},
		});
	}

	/** One Save for the three tabs: all of them are saved, or none. */
	submit() {
		if (this.opened.waiting() || this.saving()) return;
		const sent = this.shown();
		this.saving.set(true);
		this.terms.saveStorefrontSettings({ ...sent, expectedUpdatedAt: this.made.expectedUpdatedAt }).subscribe({
			next: (settings) => {
				this.saving.set(false);
				this.made.saved(copyOf(settings), sent);
				void this.queryClient.invalidateQueries({ queryKey: ['storefront-settings'] });
				this.notifier.showSuccess(this.transloco.translate('storefront_settings_saved'));
			},
			error: (error: unknown) => {
				this.saving.set(false);
				// The one notice for a failed call has said why.
				if (!codedRefusalKey(error)) this.notifier.showError(this.transloco.translate(refusedIn(error)));
			},
		});
	}
}
