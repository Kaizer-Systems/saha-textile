import { NgTemplateOutlet } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	ElementRef,
	afterNextRender,
	inject,
	input,
	output,
	signal,
} from '@angular/core';

import { Viewport } from './viewport';

/**
 * The zoom the page draws an element at: the phone frame's 1.41305 when it sits inside it, else 1 (and 1 where the
 * browser cannot tell).
 */
export function zoomOf(el: Element | null): number {
	const zoom = (el as (Element & { currentCSSZoom?: number }) | null)?.currentCSSZoom;
	return typeof zoom === 'number' && zoom > 0 ? zoom : 1;
}

/**
 * A question over the page, in the kit: on a desktop a glass card over the dimmed page (the
 * palette's overlay, D2.7); on the phone the bottom sheet with its grab bar (D3). Its content is
 * kit fields, PIN boxes and buttons; Escape or a click outside closes it.
 */
@Component({
	selector: 'rc-k-dialog',
	imports: [NgTemplateOutlet],
	changeDetection: ChangeDetectionStrategy.OnPush,
	// Escape closes it wherever the focus is, as its words promise.
	host: { style: 'display: contents', '(document:keydown.escape)': 'closed.emit()' },
	template: `
		<ng-template #body><ng-content /></ng-template>
		<div
			class="xov"
			(click)="closed.emit()"
		>
			@if (vp.phone()) {
				<div
					class="xsheet"
					role="dialog"
					aria-modal="true"
					style="overflow-y: auto"
					[style.max-height]="'calc(88dvh / ' + zoom() + ')'"
					[attr.aria-label]="title()"
					(click)="$event.stopPropagation()"
				>
					<div class="xgrab"></div>
					<div class="ch">{{ title() }}</div>
					<ng-container [ngTemplateOutlet]="body" />
				</div>
			} @else {
				<div
					class="card"
					role="dialog"
					aria-modal="true"
					style="max-height: calc(100dvh - 120px); overflow-y: auto"
					[style.width]="'min(' + width() + 'px, 94%)'"
					[attr.aria-label]="title()"
					(click)="$event.stopPropagation()"
				>
					<div class="ch">{{ title() }}</div>
					<ng-container [ngTemplateOutlet]="body" />
				</div>
			}
		</div>
	`,
})
export class KitDialog {
	protected readonly vp = inject(Viewport);
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	/**
	 * The sheet's zoom: opened inside the phone frame it is drawn 1.41305 times too, so its height limit is divided by
	 * that to stay inside the screen (found while drawing the droplet brief's phone pictures, approved 16 Dec).
	 */
	protected readonly zoom = signal(1);
	readonly title = input.required<string>();
	readonly width = input(460);
	readonly closed = output<void>();

	constructor() {
		afterNextRender(() => this.zoom.set(zoomOf(this.host.nativeElement.querySelector('.xsheet'))));
	}
}
