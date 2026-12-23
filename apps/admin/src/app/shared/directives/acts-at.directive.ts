import { DestroyRef, Directive, type DoCheck, ElementRef, computed, inject, input } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';

import { injectLocationReach, type ReachNeed, type RecordLocations } from '@shared/util/location-reach';

/** The words a greyed action shows on hover: the server's own reason for `location_out_of_scope`. */
export const LOOK_ONLY_WORDS = 'location_problem_location_out_of_scope';

/**
 * Says once, for a whole page or card, which location or locations its record belongs to, so every `appActsAt`
 * inside it (in this template or in a component it holds) can be written without a value:
 *
 *   <div [appRecordAt]="places()"> … <button appActsAt (click)="save()">Save</button> … </div>
 *
 * A pop-up opens outside the page, so an action inside one names its record itself.
 */
@Directive({ selector: '[appRecordAt]' })
export class RecordAtDirective {
	readonly at = input<RecordLocations>(undefined, { alias: 'appRecordAt' });
}

/**
 * Greys an action on a record of a location the signed-in person can only look at, with the reason on hover
 * (Users and Roles round 3: the server answers 403 `location_out_of_scope` there). The one shared way for every
 * screen: put it on the button or link, or on the element that holds a row of them, with the record's location or
 * locations.
 *
 *   <button type="button" [appActsAt]="entry.locationId" (click)="post()">Post</button>
 *   <div class="d-flex gap-2" [appActsAt]="order.locationIds" actsAtNeed="actEvery">…</div>
 *   <button type="button" appActsAt (click)="post()">Post</button>   (inside an element with `appRecordAt`)
 *
 * While the person can only look: the element is dimmed with Bootstrap's own `opacity-50`, says `aria-disabled`,
 * shows the reason as its hover name, and a press does nothing: the press is stopped on its way down to the
 * element, before the element's own handler or anything inside it hears it. The element is not given `disabled`,
 * because a disabled button shows no hover name in every browser and the screen's own `[disabled]` would undo it.
 * The server still refuses the change; this only keeps it from being offered.
 */
@Directive({
	selector: '[appActsAt]',
	host: {
		'[class.opacity-50]': 'refused()',
		'[attr.aria-disabled]': 'refused() ? "true" : null',
	},
})
export class ActsAtDirective implements DoCheck {
	private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
	private readonly transloco = inject(TranslocoService);
	private readonly reach = injectLocationReach();
	private readonly record = inject(RecordAtDirective, { optional: true });

	/** The record's location, or every location it belongs to; left out, the nearest `appRecordAt` says it. */
	readonly at = input<RecordLocations>(undefined, { alias: 'appActsAt' });
	/** `actEvery` for a change to every location's part at once (cancelling a whole order). */
	readonly need = input<ReachNeed>('act', { alias: 'actsAtNeed' });

	readonly refused = computed(() => {
		const own = this.at();
		// Written with no value, the attribute arrives as an empty text: the record's locations come from above.
		const at = own === undefined || own === '' ? this.record?.at() : own;
		return this.reach.lookOnly(at, this.need());
	});

	/** The element's own hover name, kept while the reason stands in its place. */
	private own: string | null = null;
	/** The reason as last written on the element; null while the action is offered. */
	private reason: string | null = null;

	constructor() {
		const stop = (event: Event) => {
			if (!this.refused()) return;
			event.preventDefault();
			event.stopImmediatePropagation();
		};
		// On the way down (capture): it runs before the element's own `(click)` and before anything inside it.
		this.element.addEventListener('click', stop, true);
		inject(DestroyRef).onDestroy(() => this.element.removeEventListener('click', stop, true));
	}

	/**
	 * Runs after the element's own bindings are written, so a `[title]` of the element's own (an icon-only button's
	 * name, re-written when the language changes) never takes the reason's place while the action is refused.
	 */
	ngDoCheck(): void {
		const now = this.element.getAttribute('title');
		if (this.refused()) {
			const reason = this.transloco.translate(LOOK_ONLY_WORDS);
			// Anything other than the reason last written is the element's own name (first time, or its binding again).
			if (now !== this.reason) this.own = now;
			if (now !== reason) this.element.setAttribute('title', reason);
			this.reason = reason;
			return;
		}
		if (this.reason === null) return;
		if (now === this.reason) {
			if (this.own === null) this.element.removeAttribute('title');
			else this.element.setAttribute('title', this.own);
		}
		this.reason = null;
		this.own = null;
	}
}
