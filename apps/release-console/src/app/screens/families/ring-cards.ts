import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import { KitRing } from '../../kit/ring';
import { Viewport } from '../../kit/viewport';

/** One ring card of the R2 pictures: the ring (its share, tone, word under it and what its middle says), a name, a line. */
export interface RingCard {
	key: string;
	pct: number;
	tone: string;
	label: string;
	/** The ring's middle: a word ("52d", "3.1", "—"), or null for the share itself. */
	text: string | null;
	name: string;
	sub: string;
}

/**
 * The R2 pictures' ring cards (G-14 Spaces, G-15 certificates, G-19 deliveries): the kit's `.xcard` with a ring, two
 * or three to a row on a desktop (`.g2`/`.g3`), one per row on the phone (decision Q5 A).
 */
@Component({
	selector: 'rc-ring-cards',
	imports: [KitRing],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div
			[class]="vp.phone() ? '' : 'g' + cols()"
			[style]="vp.phone() ? 'display: grid; gap: 8px' : null"
		>
			@for (c of cards(); track c.key) {
				<div class="xcard">
					<rc-k-ring
						[pct]="c.pct"
						[tone]="c.tone"
						[label]="c.label"
						[text]="c.text"
					/>
					<div>
						<div class="nm">{{ c.name }}</div>
						<div class="sub">{{ c.sub }}</div>
					</div>
				</div>
			}
		</div>
	`,
})
export class RingCards {
	protected readonly vp = inject(Viewport);
	readonly cards = input.required<RingCard[]>();
	/** Cards to a row on a desktop. */
	readonly cols = input<2 | 3>(2);
}
