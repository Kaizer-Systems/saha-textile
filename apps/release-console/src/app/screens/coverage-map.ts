import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { type CoverageNode } from '@saha-textile/release-console-contracts';

import { type GapCell, biggestGaps, cellLabels, gapGroups, gapText } from './coverage-view';
import { type HexGroup, KitHex } from '../kit/hex';

/**
 * Ship › Code › Coverage, the Map, as the approved R2 picture draws it (Servers Anywhere brief, R2 “Ship ›
 * Coverage”): every folder's contents on one honeycomb, the hotter the cell the more lines not yet covered,
 * then the biggest gaps as bars. A folder cell goes inside it; a file cell opens the file at the side; the
 * trail above walks back.
 */
@Component({
	selector: 'rc-coverage-map',
	imports: [KitHex],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div class="xp">
			<div
				class="xh"
				style="flex-wrap: wrap"
			>
				@for (c of crumbs(); track c.path; let last = $last) {
					@if (last) {
						<span>{{ c.name }}</span>
					} @else {
						<span
							class="tm"
							role="button"
							tabindex="0"
							(click)="focus.emit(c.path)"
							(keydown.enter)="focus.emit(c.path)"
						>
							{{ c.name }}
						</span>
						<span class="tm">›</span>
					}
				}
				<small>colour = lines not yet covered</small>
				<span class="xsp"></span>
				<ng-content />
			</div>
			@if (hex().length) {
				<rc-k-hex
					[groups]="hex()"
					[size]="24"
					[pickable]="true"
					(pick)="pickCell($event)"
				/>
			} @else {
				<div class="xm tm">Nothing in this folder has code the tests run.</div>
			}
		</div>
		<div class="xp">
			<div class="xh">Biggest gaps</div>
			@for (g of gaps(); track g.path; let first = $first) {
				<div
					class="xm"
					role="button"
					tabindex="0"
					[title]="g.title"
					(click)="pick(g.path, g.folder)"
					(keydown.enter)="pick(g.path, g.folder)"
				>
					{{ g.path }} · {{ gapText(g.gap) }}%{{ first ? ' uncovered' : '' }}
				</div>
				<div [class]="first ? 'xmeter a' : 'xmeter'"><i [style.width.%]="g.gap"></i></div>
			} @empty {
				<div class="xm tm">No gaps here: every line the tests can run ran.</div>
			}
		</div>
	`,
})
export class CoverageMap {
	readonly root = input.required<CoverageNode>();
	readonly focusPath = input('');
	readonly focus = output<string>();
	readonly open = output<string>();
	protected readonly gapText = gapText;

	protected readonly crumbs = computed(() => {
		const parts = this.focusPath() ? this.focusPath().split('/') : [];
		return [
			{ path: '', name: this.root().n },
			...parts.map((name, i) => ({ path: parts.slice(0, i + 1).join('/'), name })),
		];
	});
	protected readonly groups = computed(() => gapGroups(this.root(), this.focusPath()));
	/** The kit honeycomb's groups: each cell's short name, its gap as the colour, its figures on hover. */
	protected readonly hex = computed<HexGroup[]>(() =>
		this.groups().map((g) => {
			const labels = cellLabels(g.cells);
			return {
				name: g.name,
				cells: g.cells.map((c, i) => ({ label: labels[i] as string, value: c.gap, title: c.title })),
			};
		}),
	);
	protected readonly gaps = computed(() => biggestGaps(this.groups()));

	/** A press (or Enter) on a honeycomb cell: that cell's folder or file. */
	protected pickCell(at: { group: number; cell: number }): void {
		const hit = this.groups()[at.group]?.cells[at.cell] as GapCell;
		this.pick(hit.path, hit.folder);
	}
	/** A folder goes inside it; a file opens. */
	protected pick(path: string, folder: boolean): void {
		if (folder) this.focus.emit(path);
		else this.open.emit(path);
	}
}
