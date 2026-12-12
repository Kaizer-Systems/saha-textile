import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { DatabaseFamily } from './database-family';
import { ImagesFamily } from './images-family';
import { JobLogFamily } from './job-log-family';
import { SwitchesFamily } from './switches-family';
import { TrafficFamily } from './traffic-family';
import { ConsoleContext } from '../../data/console-context';

/**
 * The R2 cards the round of 7 December puts over product screens' own panels (part G, first half): Job logs' minutes
 * (G-02, the finished job), our images on GHCR (G-04, the images list), the database's rings (G-08: Run › Data reads
 * this computer's MongoDB, as its panels do), the live map of the containers' traffic (G-09, a normal day) and the
 * message switches (G-11). Desktop and phone alike (decision Q5 A: the phone takes the same pieces, one per row).
 */
@Component({
	selector: 'rc-product-figures',
	imports: [JobLogFamily, ImagesFamily, DatabaseFamily, TrafficFamily, SwitchesFamily],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@switch (screen() + '/' + tab()) {
			@case ('logs/finished') {
				<rc-job-log-family />
			}
			@case ('images/list') {
				<rc-images-family />
			}
			@case ('database/normal') {
				<rc-database-family [environment]="local()" />
			}
			@case ('network/normal') {
				<rc-traffic-family />
			}
			@case ('flags/list') {
				<rc-switches-family />
			}
		}
	`,
})
export class ProductFigures {
	private readonly ctx = inject(ConsoleContext);
	readonly screen = input.required<string>();
	readonly tab = input.required<string>();
	/** The environment on this computer, whose MongoDB Run › Data reads. */
	protected readonly local = computed(
		() => this.ctx.repo()?.environments.find((e) => e.cloudId === null)?.name ?? 'local',
	);
}
