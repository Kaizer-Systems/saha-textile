import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** The honeycomb's colour legend, as Fleet draws it under its honeycomb (D2): the low word, the scale, the high word, a line. */
@Component({
	selector: 'rc-hex-legend',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div
			class="legend"
			style="color: var(--m)"
		>
			<span>{{ low() }}</span>
			<span
				style="width: 120px; height: 6px; border-radius: 3px; background: linear-gradient(90deg, #0f3b52, #5ed6ff, #9b7bff, #ffb547, #ff4f6d)"
			></span>
			<span>{{ high() }}</span>
			<span>{{ tail() }}</span>
		</div>
	`,
})
export class HexLegend {
	readonly low = input('low');
	readonly high = input('high');
	readonly tail = input('');
}
