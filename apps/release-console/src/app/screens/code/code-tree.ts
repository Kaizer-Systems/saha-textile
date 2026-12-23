import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';

import { KitIconDirective } from '../../kit/ic';
import { Viewport } from '../../kit/viewport';

import type { FileRow } from '../pulls/pull-view';

/**
 * A tree of files (the Coverage screen's rows): on a desktop the kit's compact table, folders with ▸ and ▾, each
 * file's added and removed lines when asked; on the phone the app's list, a row per file. A folder opens or closes,
 * a file is picked; the picked one is lit as the kit lights a chosen row.
 */
@Component({
	selector: 'rc-code-tree',
	imports: [KitIconDirective],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			<div
				class="plist"
				role="tree"
				[attr.aria-label]="label()"
			>
				@for (r of rows(); track r.path) {
					<div
						class="li"
						role="treeitem"
						tabindex="0"
						[attr.aria-expanded]="r.folder ? r.open : null"
						[attr.aria-selected]="r.path === selected()"
						[style.background]="r.path === selected() ? lit : null"
						(click)="picked.emit(r)"
						(keydown.enter)="picked.emit(r)"
					>
						<span class="bx">
							<i
								[class]="'ic s ' + mark(r)"
								[rcIc]="r.folder ? 'tabler/folder' : 'tabler/file'"
							></i>
						</span>
						<span [style.padding-left.px]="r.depth * 12">
							<span
								class="clamp"
								style="-webkit-line-clamp: 1"
							>
								{{ r.name }}
							</span>
						</span>
						@if (counts()) {
							<span
								class="mono"
								style="font-size: 11.5px"
							>
								<span class="tg">+{{ count(r.additions) }}</span>
								<span class="tr">−{{ count(r.deletions) }}</span>
							</span>
						} @else {
							<span class="chev">{{ r.folder ? (r.open ? '▾' : '›') : '' }}</span>
						}
					</div>
				} @empty {
					<div
						class="li"
						style="grid-template-columns: minmax(0, 1fr)"
					>
						<span>{{ empty() }}</span>
					</div>
				}
			</div>
		} @else {
			<div style="max-height: 75vh; overflow: auto">
				<table
					class="xtbl"
					role="treegrid"
					[attr.aria-label]="label()"
				>
					@if (counts()) {
						<thead>
							<tr>
								<th>Name</th>
								<th>+</th>
								<th>−</th>
							</tr>
						</thead>
					}
					<tbody>
						@for (r of rows(); track r.path) {
							<tr
								tabindex="-1"
								style="cursor: pointer"
								[class.sel]="r.path === selected()"
								[attr.aria-expanded]="r.folder ? r.open : null"
								(click)="picked.emit(r)"
							>
								<td>
									<span
										class="row"
										style="gap: 6px"
										[style.padding-left.px]="r.depth * 14"
									>
										<span class="m">{{ r.folder ? (r.open ? '▾' : '▸') : viewedMark(r) }}</span>
										<i
											[class]="'ic s ' + mark(r)"
											[rcIc]="r.folder ? 'tabler/folder' : 'tabler/file'"
										></i>
										{{ r.name }}
									</span>
								</td>
								@if (counts()) {
									<td class="mono tg">+{{ count(r.additions) }}</td>
									<td class="mono tr">−{{ count(r.deletions) }}</td>
								}
							</tr>
						} @empty {
							<tr>
								<td [attr.colspan]="counts() ? 3 : 1">{{ empty() }}</td>
							</tr>
						}
					</tbody>
				</table>
			</div>
		}
	`,
})
export class CodeTree {
	protected readonly vp = inject(Viewport);
	readonly rows = input.required<readonly FileRow[]>();
	/** The path picked now. */
	readonly selected = input('');
	/** Each row's added and removed lines (a pull request, a commit, a comparison). */
	readonly counts = input(false);
	/** Files ticked as viewed (a pull request's Files changed). */
	readonly viewed = input<ReadonlySet<string> | null>(null);
	readonly label = input('Files');
	readonly empty = input('No files.');
	readonly picked = output<FileRow>();
	protected readonly lit = 'rgba(94, 214, 255, 0.06)';
	protected readonly count = (n: number) => n.toLocaleString('en-IN');

	/** A file ticked as viewed is green. */
	protected mark(r: FileRow): string {
		return !r.folder && this.viewed()?.has(r.path) ? 'g' : '';
	}
	/** A file's tick where viewed ticks are kept: ✓ viewed, · not yet. */
	protected viewedMark(r: FileRow): string {
		const v = this.viewed();
		return v ? (v.has(r.path) ? '✓' : '·') : '';
	}
}
