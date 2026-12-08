import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';

import { type KitButton } from '../kit/blocks';
import { KitIconDirective } from '../kit/ic';
import { Viewport } from '../kit/viewport';

/**
 * The title of a console or project page, drawn as ScreenPage draws a repository screen's (approved
 * frames): on a desktop the crumb (last part lit) and the title row (icon, title, tabs, the page's
 * actions at the right); on the phone the large title and three tab chips with "+N".
 */
@Component({
	selector: 'rc-page-head',
	imports: [KitIconDirective],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			<h1
				class="plt"
				[style.font-size.px]="title().length > 18 ? 26 : 30"
			>
				{{ title() }}
			</h1>
			@if (tabs().length > 1) {
				<div
					class="row"
					style="gap: 6px; overflow: hidden; white-space: nowrap"
					role="tablist"
				>
					@for (t of phoneTabs(); track t[0]) {
						<span
							role="tab"
							[attr.tabindex]="fixed() ? null : 0"
							[class]="t[0] === tab() ? 'chipg c' : 'chipg m'"
							[style]="
								t[0] === tab()
									? 'background:linear-gradient(135deg,rgba(94,214,255,.25),rgba(155,123,255,.2));color:var(--t)'
									: ''
							"
							[attr.aria-selected]="t[0] === tab()"
							(click)="open(t[0])"
							(keydown.enter)="open(t[0])"
						>
							{{ t[1] }}
						</span>
					}
					@if (tabs().length > 3) {
						<span
							class="chipg m"
							[attr.role]="fixed() ? null : 'button'"
							[attr.tabindex]="fixed() ? null : 0"
							(click)="openList()"
							(keydown.enter)="openList()"
						>
							+{{ tabs().length - 3 }}
						</span>
					}
				</div>
			}
		} @else {
			<div class="crumb">
				@for (c of crumb(); track $index; let last = $last) {
					@if (last) {
						<b>{{ c }}</b>
					} @else {
						{{ c }}
						<span>›</span>
					}
				}
			</div>
			<div class="ph">
				<h1>
					@if (icon()) {
						<i
							class="ic l"
							[rcIc]="icon()"
						></i>
					}
					{{ title() }}
				</h1>
				@if (tabs().length > 1) {
					<span
						class="tabsr"
						role="tablist"
					>
						@for (t of tabs(); track t[0]) {
							<span
								role="tab"
								[attr.tabindex]="fixed() ? null : 0"
								[class.on]="t[0] === tab()"
								[attr.aria-selected]="t[0] === tab()"
								(click)="open(t[0])"
								(keydown.enter)="open(t[0])"
							>
								{{ t[1] }}
							</span>
						}
					</span>
				}
				<span class="grow"></span>
				@for (a of actions(); track a.t) {
					<button
						type="button"
						[class]="a.primary ? 'btn p' : a.tone ? 'btn ' + a.tone : 'btn'"
						[disabled]="a.disabled"
						(click)="a.run()"
					>
						{{ a.t }}
					</button>
				}
			</div>
		}
		@if (listOpen()) {
			<div
				class="xov"
				(click)="listOpen.set(false)"
				(keydown.escape)="listOpen.set(false)"
			>
				<div
					class="xpal"
					role="dialog"
					aria-modal="true"
					[attr.aria-label]="title() + ' tabs'"
					(click)="$event.stopPropagation()"
				>
					<div class="grp">{{ title() }}</div>
					@for (t of tabs(); track t[0]) {
						<div
							class="it"
							role="option"
							tabindex="0"
							[class.on]="t[0] === tab()"
							[attr.aria-selected]="t[0] === tab()"
							(click)="open(t[0])"
							(keydown.enter)="open(t[0])"
						>
							<span class="tc">›</span>
							<span>{{ t[1] }}</span>
							<kbd>↵</kbd>
						</div>
					}
					<div
						class="grp"
						style="padding-bottom: 10px; text-transform: none; letter-spacing: 0"
					>
						↵ to open · esc to close
					</div>
				</div>
			</div>
		}
	`,
})
export class PageHead {
	private readonly router = inject(Router);
	protected readonly vp = inject(Viewport);
	/** Where the page sits; the last part is lit (desktop only, as in the approved frames). */
	readonly crumb = input<string[]>([]);
	readonly title = input.required<string>();
	/** Tabs as `[key, label]`; the open one is `tab`. */
	readonly tabs = input<[string, string][]>([]);
	readonly tab = input('');
	/** An Iconify `set/name` before the title. */
	readonly icon = input('');
	/** The title row's buttons (desktop): the page's main action as the gradient button. */
	readonly actions = input<KitButton[]>([]);
	/** The tabs only show where the page is (a wizard's steps): they open nothing. */
	readonly fixed = input(false);

	protected readonly listOpen = signal(false);
	/** The phone shows three tab chips around the open one, then "+N". */
	protected readonly phoneTabs = computed(() => {
		const tabs = this.tabs();
		const start = Math.max(0, tabs.findIndex(([k]) => k === this.tab()) - 1);
		return tabs.slice(start, start + 3);
	});

	protected openList(): void {
		if (!this.fixed()) this.listOpen.set(true);
	}

	protected open(tab: string): void {
		if (this.fixed()) return;
		this.listOpen.set(false);
		void this.router.navigate([], { queryParams: { tab }, queryParamsHandling: 'merge' });
	}
}
