import {
	afterNextRender,
	Component,
	DestroyRef,
	effect,
	type ElementRef,
	inject,
	input,
	output,
	untracked,
	viewChild,
} from '@angular/core';

import {
	type AtlasLabels,
	type AtlasPlace,
	type AtlasRange,
	type AtlasSource,
	type MapFileLoader,
	OrderAtlas,
} from './order-atlas';

import type { AtlasFormat, AtlasOrderRow } from './order-list-panel';

/**
 * The order globe as a component (Insights › the order globe): a host for `OrderAtlas`, built once the page
 * is drawn and built again when the words change (a language switch). New dates or filters reach it through
 * `range`; it keeps the level shown and changes the numbers in place.
 */
@Component({
	selector: 'app-order-atlas',
	template: '<div #host class="ins-globe-host"></div>',
})
export class OrderAtlasComponent {
	readonly source = input.required<AtlasSource>();
	readonly maps = input.required<MapFileLoader>();
	readonly labels = input.required<AtlasLabels>();
	readonly format = input.required<AtlasFormat>();
	readonly range = input.required<AtlasRange>();
	/** Turns animation off whatever the system says (tests). */
	readonly reducedMotion = input<boolean | undefined>(undefined);

	readonly openOrder = output<AtlasOrderRow>();
	readonly openAll = output<{ path: readonly AtlasPlace[]; total: number }>();

	private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
	atlas: OrderAtlas | null = null;
	private drawn = false;

	constructor() {
		afterNextRender(() => {
			this.drawn = true;
			this.build();
		});
		// The words: a new language builds the globe again.
		effect(() => {
			this.labels();
			this.format();
			if (untracked(() => this.drawn)) untracked(() => this.build());
		});
		effect(() => {
			const range = this.range();
			const atlas = untracked(() => this.atlas);
			if (atlas && atlas.range.key + atlas.range.from + atlas.range.to !== range.key + range.from + range.to)
				void atlas.setRange(range).catch(() => undefined);
		});
		inject(DestroyRef).onDestroy(() => this.atlas?.destroy());
	}

	private build(): void {
		this.atlas?.destroy();
		this.atlas = new OrderAtlas(this.host().nativeElement, {
			source: this.source(),
			maps: this.maps(),
			labels: this.labels(),
			format: this.format(),
			range: this.range(),
			reducedMotion: this.reducedMotion(),
			onOpenOrder: (row) => this.openOrder.emit(row),
			onOpenAll: (path, total) => this.openAll.emit({ path, total }),
		});
		this.atlas.ready.catch(() => undefined);
	}
}
