import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';

import { Viewport } from './viewport';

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
					style="max-height: 88dvh; overflow-y: auto"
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
	readonly title = input.required<string>();
	readonly width = input(460);
	readonly closed = output<void>();
}
