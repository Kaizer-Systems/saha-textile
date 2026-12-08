import { ChangeDetectionStrategy, Component, ElementRef, inject, input } from '@angular/core';

import { CODE_BOX, CODE_LINE, CODE_NUM } from './code-view';

import type { DiffRow } from '../pulls/pull-view';

/** An added line's tint: the kit's green chip ground (the kit's log has the red `e` and amber `w` rows). */
const ADDED = 'background: rgba(93, 255, 168, 0.07)';

/**
 * Changed lines in the kit's log look: old and new line numbers, then the line with its syntax colours; an added
 * line green, a removed one the log's red row, a section head (@@) its amber row. Used by a pull request's Files
 * changed, one commit and Compare.
 */
@Component({
	selector: 'rc-code-diff',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div
			class="xlog"
			role="table"
			aria-label="Changed lines"
			[style]="box"
		>
			@for (l of rows(); track $index) {
				<div
					role="row"
					[class]="l.kind === 'del' ? 'e' : l.kind === 'hunk' ? 'w' : ''"
					[style]="l.kind === 'add' ? line + ';' + added : line"
					[attr.data-i]="$index"
					[attr.data-kind]="l.kind"
				>
					<span
						class="lv-i"
						[style]="num"
						[textContent]="l.old ?? ''"
					></span>
					<span
						class="lv-i"
						[style]="num"
						[textContent]="l.new ?? ''"
					></span>
					<span
						[class]="l.kind === 'add' ? 'k4' : l.kind === 'del' ? 'lv-e' : 'lv-i'"
						[textContent]="l.kind === 'add' ? '+ ' : l.kind === 'del' ? '− ' : '  '"
					></span>
					@if (l.kind === 'hunk') {
						<span class="lv-w">{{ l.text }}</span>
					} @else {
						<span [innerHTML]="l.html"></span>
					}
				</div>
			} @empty {
				<div>{{ empty() }}</div>
			}
		</div>
	`,
})
export class CodeDiff {
	readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	readonly rows = input.required<readonly DiffRow[]>();
	/** Said when there are no changed lines. */
	readonly empty = input('No changed lines (a binary or renamed file).');
	protected readonly box = CODE_BOX;
	protected readonly line = CODE_LINE;
	protected readonly num = CODE_NUM;
	protected readonly added = ADDED;
}
