import { Component, OnDestroy, inject } from '@angular/core';
import { NavigationEnd, NavigationStart, Router, RouterLink } from '@angular/router';

import { Toast } from '@damjantonkli/ngx-toastr';
import { TranslocoPipe } from '@jsverse/transloco';
import { Subscription } from 'rxjs';

/** Where a toast's fix link goes: an address inside the admin, with its filters if any. */
export interface AdminToastFix {
	/** The link's words, already in the admin's language ("Add one in Settings › Cash boxes"). */
	label: string;
	/** The admin address the link opens (`/setting/cash-boxes`). */
	link: string;
	query?: Record<string, string>;
}

/** What a toast may carry besides its title and message (brief "Dropdowns, alerts and screen polish", N4–N6). */
export interface AdminToastPayload {
	/** The fix, as a link: following it closes the toast and opens the page. */
	fix?: AdminToastFix;
	/** Who can do the fix, already worded for the person reading it. */
	who?: string;
	/** An action reported through `onAction` (Undo), already in the admin's language. */
	action?: string;
	/**
	 * The action only works for the toast's own time (Undo before the mail goes): the toast keeps its timer, so it
	 * never offers an action that no longer works.
	 */
	timed?: boolean;
}

/**
 * A toast raised by the step that moves you to another page travels with you: one that was on screen this long
 * before you moved on closes (owner, N5: "auto dismissed if user chooses any other navigation").
 */
export const SAME_STEP_MS = 600;

/** The address without its filters or anchor: a filter change is not another page. */
export const pathOf = (url: string): string => url.split(/[?#]/)[0];

/**
 * The admin's one toast (owner, 19 Dec 2026, answers N4, N5, N6 of the brief "Dropdowns, alerts and screen polish"):
 * - a visible × on every toast; a click anywhere else on it still closes it, unless it carries an action;
 * - 5 seconds, paused while the pointer is on it and resumed from where it stopped when the pointer leaves;
 * - a toast with an action (a fix link, Undo) does not close by itself, and only its × or its action closes it
 *   (a timed action such as Undo keeps its timer, since the action stops working when the time runs out);
 * - following the fix link closes the toast and opens the page; moving to another page closes every toast that was
 *   already on screen.
 * The look (filled in light mode, a white card with a coloured edge in dark mode) is in base/_reset.scss.
 * Words are text, never HTML, so a name inside a message cannot add markup.
 */
@Component({
	selector: '[toast-component]',
	imports: [RouterLink, TranslocoPipe],
	host: {
		'[style.--animation-easing]': 'params.easing',
		'[style.--animation-duration]': 'params.easeTime + "ms"',
		'animate.enter': 'toast-in',
		'[class.toast-has-action]': 'hasAction',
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
		@if (title()) {
			<div [class]="options().titleClass">{{ title() }}</div>
		}
		@if (message()) {
			<div
				role="alert"
				[class]="options().messageClass"
			>
				{{ message() }}
				@if (payload.action) {
					<a
						href="javascript:void(0)"
						data-action="undo"
						(click)="act($event)"
					>
						{{ payload.action }}
					</a>
				}
			</div>
		}
		@if (payload.fix; as fix) {
			<div class="toast-fix">
				<a
					[routerLink]="fix.link"
					[queryParams]="fix.query"
					(click)="followed($event)"
				>
					{{ fix.label }} →
				</a>
			</div>
		}
		@if (payload.who) {
			<div class="toast-who">{{ payload.who }}</div>
		}
	`,
})
export class AdminToast extends Toast<AdminToastPayload> implements OnDestroy {
	private readonly router = inject(Router);

	readonly payload: AdminToastPayload = this.toastPackage.config.payload ?? {};
	/** A fix link or an action: only the × or the action closes it. */
	readonly hasAction = !!(this.payload.fix || this.payload.action);
	/** Stays until someone closes it: it has an action that does not run out. */
	private readonly sticky = this.hasAction && !this.payload.timed;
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

	override activateToast(): void {
		if (!this.sticky) return super.activateToast();
		this.state.set('active');
	}

	override resetTimeout(): void {
		this.remaining = 0;
		if (!this.sticky) super.resetTimeout();
	}

	/** The pointer is on the toast: the clock stops and remembers the time left. */
	override stickAround(): void {
		if (this.state() === 'removed' || this.sticky || !this.hideTime) return;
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

	/** A click anywhere closes a toast without an action; one with an action waits for its × or its action. */
	override tapToast(): void {
		if (this.state() === 'removed') return;
		this.toastPackage.triggerTap();
		if (!this.hasAction) this.remove();
	}

	close(event: Event): void {
		event.stopPropagation();
		this.remove();
	}

	act(event: Event): void {
		event.stopPropagation();
		this.toastPackage.triggerAction();
		this.remove();
	}

	/** The link opens its page (RouterLink); the toast goes with the click. */
	followed(event: Event): void {
		event.stopPropagation();
		this.remove();
	}

	override ngOnDestroy(): void {
		this.navigation.unsubscribe();
		super.ngOnDestroy();
	}
}
