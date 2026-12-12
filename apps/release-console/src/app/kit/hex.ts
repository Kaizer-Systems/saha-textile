import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

/**
 * One cell of the honeycomb: its short name, its colour value (0 to 100, or null when nothing measured it) and what
 * hovering it says.
 */
export interface HexCell {
	label: string;
	value: number | null;
	title: string;
}
/** A cell nothing measured: the kit's colour for "no reading" (as an empty heartbeat), never the idle end of the scale. */
const NOT_READ = 'rgba(134, 167, 187, 0.25)';
export interface HexGroup {
	name: string;
	cells: HexCell[];
}

/** The D2 pictures' colour scale: deep blue, cyan, violet, amber, red as the value climbs. */
const STOPS: [number, number[]][] = [
	[0, [15, 59, 82]],
	[40, [94, 214, 255]],
	[62, [155, 123, 255]],
	[80, [255, 181, 71]],
	[93, [255, 79, 109]],
];
export function hexColour(v: number): string {
	for (let i = 1; i < STOPS.length; i++) {
		const [top, to] = STOPS[i] as [number, number[]];
		if (v <= top) {
			const [bottom, from] = STOPS[i - 1] as [number, number[]];
			const t = (v - bottom) / (top - bottom);
			return `rgb(${from.map((x, k) => Math.round(x + ((to[k] as number) - x) * t)).join(',')})`;
		}
	}
	return 'rgb(255,79,109)';
}
const f = (n: number) => n.toFixed(1);

/**
 * The container honeycomb of the approved pictures (D2 hex map, R2): a hexagon per container,
 * three to a row, coloured by its value, glowing when hot, named inside.
 */
@Component({
	selector: 'rc-k-hex',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { class: 'xhex' },
	template: `
		<div class="xhexwrap">
			@for (g of layout(); track g.name; let gi = $index) {
				<div class="xhexg">
					<b>{{ g.name }}</b>
					<svg
						[attr.width]="g.width"
						[attr.height]="g.height"
					>
						@for (c of g.cells; track $index) {
							<g
								[attr.tabindex]="pickable() ? 0 : null"
								[attr.role]="pickable() ? 'button' : null"
								[attr.aria-label]="pickable() ? c.title : null"
								[style.cursor]="pickable() ? 'pointer' : null"
								(click)="choose(gi, $index)"
								(keydown.enter)="choose(gi, $index)"
							>
								<title>{{ c.title }}</title>
								<polygon
									[attr.points]="c.points"
									[attr.fill]="c.colour"
									[style.filter]="c.glow"
								/>
								<text
									text-anchor="middle"
									[attr.x]="c.x"
									[attr.y]="c.y"
									[attr.fill]="c.ink"
									[style.font-size.px]="g.font"
								>
									{{ c.label }}
								</text>
							</g>
						}
					</svg>
				</div>
			}
		</div>
	`,
})
export class KitHex {
	readonly groups = input.required<HexGroup[]>();
	readonly size = input(34);
	/** How many cells a row holds before the next row starts (the pictures draw three, or a row of six countries). */
	readonly perRow = input(3);
	/** Cells can be pressed (and reached with the keyboard); a press says which group and cell. */
	readonly pickable = input(false);
	readonly pick = output<{ group: number; cell: number }>();
	protected choose(group: number, cell: number): void {
		if (this.pickable()) this.pick.emit({ group, cell });
	}
	protected readonly layout = computed(() => {
		const s = this.size();
		const w = Math.sqrt(3) * s;
		const h = 2 * s;
		return this.groups().map((g) => {
			const cols = Math.max(1, Math.min(this.perRow(), g.cells.length));
			const rows = Math.ceil(g.cells.length / cols);
			return {
				name: g.name,
				width: f(cols * w + w / 2 + 6),
				height: f(rows * h * 0.75 + h * 0.25 + 6),
				font: +f(s * 0.36),
				cells: g.cells.map((c, i) => {
					const row = Math.floor(i / cols);
					const col = i % cols;
					const cx = w / 2 + 3 + col * w + (row % 2 ? w / 2 : 0);
					const cy = s + 3 + row * h * 0.75;
					const points = [0, 1, 2, 3, 4, 5]
						.map((k) => {
							const a = (Math.PI / 180) * (60 * k - 30);
							return `${f(cx + s * 0.95 * Math.cos(a))},${f(cy + s * 0.95 * Math.sin(a))}`;
						})
						.join(' ');
					const v = c.value;
					const colour = v === null ? NOT_READ : hexColour(v);
					return {
						title: c.title,
						label: c.label,
						points,
						colour,
						glow: v === null ? 'none' : `drop-shadow(0 0 ${v > 78 ? 9 : 3}px ${colour})`,
						x: f(cx),
						y: f(cy + 3),
						ink: v === null || v < 30 ? '#e2f6ff' : '#021019',
					};
				}),
			};
		});
	});
}
