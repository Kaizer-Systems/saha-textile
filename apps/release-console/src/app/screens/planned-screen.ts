import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { type KitBlock, KitBlocks } from '../kit/blocks';

import type { ScreenInfo } from '../menu/menu.types';

/** A screen whose design is approved but whose live data arrives later in the build order. */
@Component({
	selector: 'rc-planned-screen',
	imports: [KitBlocks],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: '<rc-k-blocks [blocks]="blocks()" />',
})
export class PlannedScreen {
	readonly info = input<ScreenInfo | undefined>(undefined);
	readonly tab = input('');
	protected readonly caption = computed(() => {
		const s = this.info();
		return s?.captions[this.tab()] ?? Object.values(s?.captions ?? {})[0] ?? '';
	});
	protected readonly part = computed(() => {
		const s = this.info();
		return s?.partStates?.[this.tab()] ?? s?.part ?? '';
	});
	protected readonly blocks = computed<KitBlock[]>(() => {
		const notes = [this.caption(), this.part() && `Partly in the console: ${this.part()}`].filter(Boolean);
		return [
			{
				k: 'banner',
				tone: 'c',
				t: 'Designed and approved; live data arrives in the build order. The look of this tab is in the Safe Releases Brief.',
			},
			...(notes.length
				? [
						{
							k: 'card' as const,
							title: 'What this tab will show',
							items: notes.map((t) => ({ k: 'note' as const, t })),
						},
					]
				: []),
		];
	});
}
