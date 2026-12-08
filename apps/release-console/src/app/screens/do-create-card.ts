import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import { Viewport } from '../kit/viewport';

/**
 * One card of the Create droplet page (DO plans brief, laptop): the kit's `.card` whose heading line carries the
 * read it shows (`Choose an image <small>GET /v2/images</small>`), as the approved laptop frames draw it; on the
 * phone the kit's heading (`.pgh`) over a `.pcard`. A copy of KitPanel with the heading's small line.
 */
@Component({
	selector: 'rc-do-card',
	imports: [NgTemplateOutlet],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<ng-template #body><ng-content /></ng-template>
		@if (vp.phone()) {
			<div class="pgh">{{ title() }}</div>
			<div class="pcard"><ng-container [ngTemplateOutlet]="body" /></div>
		} @else {
			<div class="card">
				<div class="ch">
					{{ title() }}
					@if (small()) {
						<small>{{ small() }}</small>
					}
					<span class="sp"></span>
				</div>
				<ng-container [ngTemplateOutlet]="body" />
			</div>
		}
	`,
})
export class DoCard {
	protected readonly vp = inject(Viewport);
	readonly title = input.required<string>();
	/** The read behind the card (`GET /v2/regions`), drawn small after the title on a laptop. */
	readonly small = input('');
}
