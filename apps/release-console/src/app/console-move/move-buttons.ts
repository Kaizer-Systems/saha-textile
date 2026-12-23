import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import { Viewport } from '../kit/viewport';

/** One of a dialog's buttons: its words, `p` for the main one, a submit or a plain button, and whether it is off. */
export interface MoveButton {
	t: string;
	cls?: 'p' | 'd' | '';
	submit?: boolean;
	off?: boolean;
	run?: () => void;
}

/**
 * A dialog's buttons as the move brief draws them: on a desktop a row at the right (D2, D3, D5, D6); on the phone
 * one full-width button under another, the main one last (P-b, P-d).
 */
@Component({
	selector: 'rc-move-buttons',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			@for (b of buttons(); track b.t) {
				<button
					[type]="b.submit ? 'submit' : 'button'"
					[class]="'btn ' + (b.cls ?? '')"
					style="justify-content: center"
					[disabled]="!!b.off"
					(click)="b.run?.()"
				>
					{{ b.t }}
				</button>
			}
		} @else {
			<div
				class="row"
				style="justify-content: flex-end"
			>
				@for (b of buttons(); track b.t) {
					<button
						[type]="b.submit ? 'submit' : 'button'"
						[class]="'btn ' + (b.cls ?? '')"
						[disabled]="!!b.off"
						(click)="b.run?.()"
					>
						{{ b.t }}
					</button>
				}
			</div>
		}
	`,
})
export class MoveButtons {
	protected readonly vp = inject(Viewport);
	readonly buttons = input.required<MoveButton[]>();
}
