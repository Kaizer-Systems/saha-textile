import { Component, type EnvironmentProviders, OnDestroy, inject } from '@angular/core';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';

import { Toast, provideToastr } from '@damjantonkli/ngx-toastr';
import { TranslocoPipe } from '@jsverse/transloco';
import { Subscription } from 'rxjs';

/**
 * A toast raised by the step that moves the shopper to another page travels with them: one that was on screen this long
 * before they moved on closes. The same time as in the admin (`AdminToast`).
 */
export const SAME_STEP_MS = 600;

/** The address without its filters or anchor: a filter change is not another page. */
export const pathOf = (url: string): string => url.split(/[?#]/)[0] as string;

/**
 * The shop's one toast, with the look and the rules the admin's has (developer, 2 Jan 2027, small brief, item 1; the
 * choices are the owner's of 19 and 22 Dec 2026, answers N4, N5 and BD-TOAST). The two apps share no code, so a change
 * here belongs in `AdminToast` (apps/admin/src/app/shared/ui/toast) too. The shop's toasts carry no links or actions.
 * - a visible × on every toast, and a click anywhere on it closes it too;
 * - 5 seconds, paused while the pointer is on it and resumed from where it stopped when the pointer leaves;
 * - moving to another page closes every toast that was already on screen.
 * The look is in base/_reset.scss (filled, light mode) and shop-dark.scss (a white card with a coloured edge).
 * Words are text, never HTML, so a name inside a message cannot add markup.
 */
@Component({
	selector: '[toast-component]',
	imports: [TranslocoPipe],
	host: {
		'[style.--animation-easing]': 'params.easing',
		'[style.--animation-duration]': 'params.easeTime + "ms"',
		'animate.enter': 'toast-in',
	},
	styles: [
		':host.toast-in{animation:toast-animation var(--animation-duration) var(--animation-easing)}:host.toast-out{animation:toast-animation var(--animation-duration) var(--animation-easing) reverse forwards}@keyframes toast-animation{0%{opacity:0}to{opacity:1}}',
	],
	template: `
		<button
			type="button"
			class="toast-close-button"
			[attr.aria-label]="'close' | transloco"
			[title]="'close' | transloco"
			(click)="close($event)"
		>
			<span aria-hidden="true">&times;</span>
		</button>
		<div
			role="alert"
			[class]="options().messageClass"
		>
			{{ message() }}
		</div>
	`,
})
export class ShopToast extends Toast implements OnDestroy {
	private readonly router = inject(Router);

	/** Time left when the pointer came onto the toast; 0 while the clock runs. */
	private remaining = 0;
	private readonly shownAt = Date.now();
	private shownOn = pathOf(this.router.url);
	private leaving = false;
	private readonly navigation: Subscription = this.router.events.subscribe((event) => {
		if (event instanceof NavigationStart) this.leaving = Date.now() - this.shownAt >= SAME_STEP_MS;
		if (event instanceof NavigationEnd) {
			const path = pathOf(event.urlAfterRedirects);
			if (path === this.shownOn) return;
			if (this.leaving) this.remove();
			else this.shownOn = path;
		}
	});

	override resetTimeout(): void {
		this.remaining = 0;
		super.resetTimeout();
	}

	/** The pointer is on the toast: the clock stops and remembers the time left. */
	override stickAround(): void {
		if (this.state() === 'removed' || !this.hideTime) return;
		this.remaining = Math.max(0, this.hideTime - Date.now());
		clearTimeout(this.timeout);
		this.hideTime = 0;
	}

	/** The pointer left: the clock goes on from where it stopped. */
	override delayedHideToast(): void {
		if (this.state() === 'removed' || !this.remaining) return;
		this.timeout = this.timeoutsService.setTimeout(() => this.remove(), this.remaining);
		this.hideTime = Date.now() + this.remaining;
		this.remaining = 0;
	}

	/** A click anywhere closes it. */
	override tapToast(): void {
		if (this.state() === 'removed') return;
		this.toastPackage.triggerTap();
		this.remove();
	}

	close(event: Event): void {
		event.stopPropagation();
		this.remove();
	}

	override ngOnDestroy(): void {
		this.navigation.unsubscribe();
		super.ngOnDestroy();
	}
}

/**
 * The shop's toasts, set once (app.config.ts). Words already on screen are not shown a second time: their clock starts
 * again.
 */
export const provideShopToasts = (): EnvironmentProviders =>
	provideToastr({
		positionClass: 'toast-top-center',
		toastComponent: ShopToast,
		timeOut: 5000,
		preventDuplicates: true,
		resetTimeoutOnDuplicate: true,
	});
