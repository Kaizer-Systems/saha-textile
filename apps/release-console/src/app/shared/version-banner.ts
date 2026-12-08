import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { VersionWatch } from '../data/version-watch';
import { KitBanner } from '../kit/panel';

/** "15:46": the time of day, as the banner says it. */
export const clock = (iso: string): string =>
	new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });

/**
 * "A newer Release Console is running" (brief 7Hu1SuB3A8qiJzeDwvFZLR, B1 and B2): the kit's banner with Reload, or
 * its amber banner with "Reload and lose it" while something typed on the page is not sent yet. Its host draws no
 * box, and nothing at all while this tab runs the newest console.
 */
@Component({
	selector: 'rc-version-banner',
	imports: [KitBanner],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (watch.newer(); as started) {
			@if (!watch.hidden()) {
				@let typed = watch.typedNotSent();
				<rc-k-banner
					role="status"
					[tone]="typed ? 'a' : 'c'"
					[hasAct]="true"
				>
					@if (typed) {
						<span>
							<b>A newer Release Console is running.</b>
							You have typed something on this page that isn’t sent yet. Send or clear it first, or reload
							and lose it.
						</span>
					} @else {
						<span>
							<b>A newer Release Console is running.</b>
							It started at {{ clock(started) }}; this tab is still the one from
							{{ clock(watch.loadedAt) }}. Reload to use it. The restart locked the console: unlock it and
							you are back on this page.
						</span>
					}
					@if (typed) {
						<span
							k-act
							style="display: contents"
						>
							<button
								type="button"
								class="btn"
								(click)="watch.hidden.set(true)"
							>
								Not yet
							</button>
							<button
								type="button"
								class="btn w"
								(click)="watch.reload()"
							>
								Reload and lose it
							</button>
						</span>
					} @else {
						<button
							k-act
							type="button"
							class="btn p"
							(click)="watch.reload()"
						>
							Reload
						</button>
					}
				</rc-k-banner>
			}
		}
	`,
})
export class VersionBanner {
	protected readonly watch = inject(VersionWatch);
	protected readonly clock = clock;
}
