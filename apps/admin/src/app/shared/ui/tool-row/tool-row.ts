import {
	Component,
	DestroyRef,
	Directive,
	ElementRef,
	afterNextRender,
	computed,
	contentChildren,
	inject,
	input,
	signal,
	viewChild,
} from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbDropdown, NgbDropdownItem, NgbDropdownMenu, NgbDropdownToggle } from '@ng-bootstrap/ng-bootstrap';

/** One line a folded part shows in More, or a compact choice in its list. */
export interface ToolEntry {
	id: string;
	/** A translation key; `text` instead shows words as they are (a store's name). */
	label?: string;
	text?: string;
	icon?: string;
	/** The current choice, marked in the list. */
	active?: boolean;
	disabled?: boolean;
	/** The hover name, such as why the line is off: a translation key, with its values. */
	title?: string;
	titleParams?: Record<string, unknown>;
	run: () => void;
}

/** A folded part as More lists it: its heading (a translation key, or none) and its lines. */
export interface ToolGroup {
	key: string;
	heading: string;
	entries: readonly ToolEntry[];
}

const px = (value: string): number => parseFloat(value) || 0;
const widthOf = (el: Element): number => el.getBoundingClientRect().width;
/** A part's width with its own margins (the state badge sits a little apart from the title). */
const outerWidthOf = (el: Element): number => {
	const style = getComputedStyle(el);
	return widthOf(el) + px(style.marginLeft) + px(style.marginRight);
};

/** ng-bootstrap's positioning options, as its dropdown takes them. */
type PopperOptions = Parameters<NgbDropdown['popperOptions']>[0];

/** The drawn menus open 4 px below their button (ng-bootstrap's own gap is 2). */
export const MENU_GAP = (options: PopperOptions): PopperOptions => ({
	...options,
	modifiers: [...(options.modifiers ?? []), { name: 'offset', options: { offset: [0, 4] } }],
});
const same = <T>(a: readonly T[], b: readonly T[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * One part of a tool row (K2 A, owner 3–5 Dec 2026). `toolFold` is when it moves into More and `toolCompact` when it
 * shows its narrow form: the lowest number first, parts with the same number together, none for a part that never
 * moves. The narrow form is the part's `[toolNarrow]` children in place of its `[toolWide]` ones (a narrow child starts
 * with `d-none`). In More it is listed under `toolHeading` with `toolEntries`.
 */
@Directive({ selector: '[toolItem]', host: { class: 'flex-shrink-0' } })
export class ToolItemDirective {
	readonly key = input.required<string>({ alias: 'toolItem' });
	readonly foldAt = input<number | null>(null, { alias: 'toolFold' });
	readonly compactAt = input<number | null>(null, { alias: 'toolCompact' });
	readonly heading = input('', { alias: 'toolHeading' });
	readonly entries = input<readonly ToolEntry[]>([], { alias: 'toolEntries' });
	/** Classes the part takes in its narrow form (Lock the month as its lock alone is a square button, `px-3`). */
	readonly narrowClass = input('', { alias: 'toolNarrowClass' });
	readonly el: HTMLElement = inject(ElementRef).nativeElement;

	/** The narrow form, or the wide one. */
	narrow(on: boolean): void {
		for (const el of this.el.querySelectorAll('[toolWide]')) el.classList.toggle('d-none', on);
		for (const el of this.el.querySelectorAll('[toolNarrow]')) el.classList.toggle('d-none', !on);
		for (const name of this.narrowClass().split(' ').filter(Boolean)) this.el.classList.toggle(name, on);
	}

	/** On the row, or off it (it is then in More). */
	place(on: boolean): void {
		this.el.classList.toggle('d-none', !on);
	}
}

/**
 * A row of tools that is always one line, at every width (K2 A, the attendance toolbar; the pictures K2v2-01 to -12
 * are its spec). Parts go on the left, or on the right with `toolEnd`. When the row is too narrow, its parts give way
 * one step at a time, in the order their numbers say, until it fits: a part shows its narrow form, or folds into the
 * More button at the row's end, where it keeps its own lines under its own heading. A row given `moreInto` (a title
 * row) has no More of its own: its folded parts are listed first in that row's More.
 *
 * The row is measured again whenever its width changes (ResizeObserver) or its words change (MutationObserver), all
 * before the browser paints, so nothing is ever seen on two lines or jumping.
 */
@Component({
	selector: 'app-tool-row',
	imports: [TranslocoModule, NgbDropdown, NgbDropdownToggle, NgbDropdownMenu, NgbDropdownItem],
	host: { class: 'd-flex align-items-center flex-nowrap gap-2' },
	// More draws its own chevron (as drawn), so the theme's caret on a dropdown toggle is left out; open, it stays an
	// outline button as drawn (the theme's open fill, light and dark, would put its green words on green).
	styles: '.dropdown-toggle::after { display: none; } .btn.btn-outline.dropdown-toggle.show { background-color: transparent; }',
	template: `
		<div
			#start
			class="d-flex align-items-center flex-nowrap gap-2"
		>
			<ng-content />
		</div>
		<div
			#end
			class="d-flex align-items-center ms-auto flex-nowrap gap-2"
		>
			<ng-content select="[toolEnd]" />
			@if (!moreInto()) {
				<div
					#more
					ngbDropdown
					class="d-none flex-shrink-0"
					placement="bottom-end"
					[popperOptions]="menuGap"
				>
					<button
						type="button"
						ngbDropdownToggle
						class="btn btn-outline d-flex align-items-center gap-1 text-nowrap"
						[id]="id() + '_more'"
					>
						{{ 'more' | transloco }}
						<i class="ri-arrow-down-s-line"></i>
					</button>
					<div
						ngbDropdownMenu
						[style.min-width.px]="240"
					>
						@for (group of menu(); track group.key) {
							@if (!$first) {
								<div class="dropdown-divider"></div>
							}
							@if (group.heading) {
								<h6 class="dropdown-header">{{ group.heading | transloco }}</h6>
							}
							@for (entry of group.entries; track entry.id) {
								<button
									type="button"
									ngbDropdownItem
									[id]="entry.id"
									[class.active]="!!entry.active"
									[attr.aria-current]="entry.active ? 'true' : null"
									[disabled]="!!entry.disabled"
									[attr.disabled]="entry.disabled ? '' : null"
									[attr.title]="entry.title ? (entry.title | transloco: entry.titleParams) : null"
									(click)="entry.run()"
								>
									@if (entry.icon) {
										<i [class]="entry.icon + ' me-2'"></i>
									}
									{{ entry.text ?? (entry.label ?? '' | transloco) }}
								</button>
							}
						}
					</div>
				</div>
			}
		</div>
	`,
})
export class ToolRow {
	/** The start of the ids of More and its lines' row. */
	readonly id = input('tool');
	/** The row whose More takes this row's folded parts. */
	readonly moreInto = input<ToolRow | null>(null);

	readonly items = contentChildren(ToolItemDirective, { descendants: true });
	/** This row's parts in More, in the row's order. */
	readonly folded = signal<readonly ToolItemDirective[]>([]);
	/** Parts another row folded into this row's More, listed first. */
	readonly lent = signal<readonly ToolItemDirective[]>([]);
	readonly menuGap = MENU_GAP;
	/** What More lists: the parts lent by another row first, as one group (the owner's month actions, K2v2-07). */
	readonly menu = computed<ToolGroup[]>(() => {
		const lent = this.lent();
		const own = this.folded().map((item) => ({
			key: item.key(),
			heading: item.heading(),
			entries: item.entries(),
		}));
		return lent.length
			? [{ key: 'lent', heading: '', entries: lent.flatMap((item) => item.entries()) }, ...own]
			: own;
	});

	private readonly host: HTMLElement = inject(ElementRef).nativeElement;
	private readonly startBox = viewChild.required<ElementRef<HTMLElement>>('start');
	private readonly endBox = viewChild.required<ElementRef<HTMLElement>>('end');
	private readonly moreBox = viewChild<ElementRef<HTMLElement>>('more');
	private readonly lenders = new Map<ToolRow, readonly ToolItemDirective[]>();
	/** The width last fitted to, so a resize that changes nothing is skipped. */
	private fittedWidth = -1;

	constructor() {
		const destroyRef = inject(DestroyRef);
		afterNextRender(() => {
			this.refit();
			const words = new MutationObserver(() => this.refit());
			words.observe(this.host, { childList: true, characterData: true, subtree: true });
			const resize =
				typeof ResizeObserver === 'undefined'
					? null
					: new ResizeObserver(() => {
							if (widthOf(this.host) !== this.fittedWidth) this.refit();
						});
			resize?.observe(this.host);
			// The admin's own font arrives after the first fit; its words are wider or narrower.
			void document.fonts?.ready.then(() => this.refit());
			destroyRef.onDestroy(() => {
				words.disconnect();
				resize?.disconnect();
				this.moreInto()?.lend(this, []);
			});
		});
	}

	/** Another row's folded parts, listed first in this row's More. */
	lend(from: ToolRow, items: readonly ToolItemDirective[]): void {
		if (same(this.lenders.get(from) ?? [], items)) return;
		if (items.length) this.lenders.set(from, items);
		else this.lenders.delete(from);
		this.lent.set([...this.lenders.values()].flat());
		this.refit();
	}

	/**
	 * Puts every part back, wide, measures each (and its narrow form), then gives way step by step until the row fits,
	 * and shows the result: all in one go, so the browser only ever paints the last.
	 */
	refit(): void {
		const items = this.items();
		const start = this.startBox().nativeElement;
		const end = this.endBox().nativeElement;
		const more = this.moreBox()?.nativeElement ?? null;
		for (const item of items) {
			item.place(true);
			item.narrow(false);
		}
		more?.classList.remove('d-none');
		const wide = items.map((item) => outerWidthOf(item.el));
		const narrow = items.map((item) => {
			if (item.compactAt() === null) return 0;
			item.narrow(true);
			const width = outerWidthOf(item.el);
			item.narrow(false);
			return width;
		});
		const moreWidth = more ? widthOf(more) : 0;
		this.fittedWidth = widthOf(this.host);
		const box = getComputedStyle(this.host);
		const room = this.fittedWidth - px(box.paddingLeft) - px(box.paddingRight);
		const gap = (el: HTMLElement) => px(getComputedStyle(el).columnGap);
		const atEnd = items.map((item) => end.contains(item.el));
		const isNarrow = items.map(() => false);
		const gone = items.map(() => false);
		const moreShown = () => !!more && (this.lent().length > 0 || gone.includes(true));
		const side = (inEnd: boolean): number => {
			const widths = items.flatMap((_, i) =>
				atEnd[i] === inEnd && !gone[i] ? [isNarrow[i] ? narrow[i] : wide[i]] : [],
			);
			if (inEnd && moreShown()) widths.push(moreWidth);
			const sum = widths.reduce((total, width) => total + width, 0);
			return sum + gap(inEnd ? end : start) * Math.max(0, widths.length - 1);
		};
		const need = () => side(false) + gap(this.host) + side(true);
		const steps = [
			...new Set(
				items.flatMap((item) => [item.compactAt(), item.foldAt()]).filter((at): at is number => at !== null),
			),
		].sort((a, b) => a - b);
		for (const at of steps) {
			if (need() <= room + 0.5) break;
			items.forEach((item, i) => {
				if (item.compactAt() === at) isNarrow[i] = true;
				if (item.foldAt() === at) gone[i] = true;
			});
		}
		items.forEach((item, i) => {
			item.narrow(isNarrow[i] && !gone[i]);
			item.place(!gone[i]);
		});
		more?.classList.toggle('d-none', !moreShown());
		const folded = items.filter((_, i) => gone[i]);
		if (!same(folded, this.folded())) this.folded.set(folded);
		this.moreInto()?.lend(this, folded);
	}
}

/**
 * A choice made with one button that shows the current one and a chevron, opening the list of choices (K2 A: Days ·
 * Calendar · Penalties folded into "Days ⌄"). The list marks the current choice.
 */
@Component({
	selector: 'app-tool-choice',
	imports: [TranslocoModule, NgbDropdown, NgbDropdownToggle, NgbDropdownMenu, NgbDropdownItem],
	// Its own chevron, no second caret; open, the button keeps its filled look as drawn, light and dark (the theme's
	// open fill is the brighter theme colour).
	styles: '.dropdown-toggle::after { display: none; } .btn.btn-theme.dropdown-toggle.show { background-color: var(--theme-strong); border-color: var(--theme-strong); }',
	template: `
		<div
			ngbDropdown
			placement="bottom-start"
			[popperOptions]="menuGap"
		>
			<button
				type="button"
				ngbDropdownToggle
				[class]="buttonClass()"
				[id]="id() + '_toggle'"
				[attr.aria-label]="label() | transloco"
			>
				@if (current(); as entry) {
					{{ entry.text ?? (entry.label ?? '' | transloco) }}
				}
				<i class="ri-arrow-down-s-line"></i>
			</button>
			<div
				ngbDropdownMenu
				[style.min-width.px]="180"
			>
				@for (entry of entries(); track entry.id) {
					<button
						type="button"
						ngbDropdownItem
						[id]="id() + '_' + entry.id"
						[class.active]="!!entry.active"
						[attr.aria-current]="entry.active ? 'true' : null"
						[disabled]="!!entry.disabled"
						[attr.disabled]="entry.disabled ? '' : null"
						(click)="entry.run()"
					>
						{{ entry.text ?? (entry.label ?? '' | transloco) }}
					</button>
				}
			</div>
		</div>
	`,
})
export class ToolChoice {
	readonly id = input('tool_choice');
	/** What is chosen, for those who cannot see the button's words (a translation key). */
	readonly label = input('');
	readonly entries = input<readonly ToolEntry[]>([]);
	readonly buttonClass = input('btn btn-sm btn-theme d-flex align-items-center gap-1 text-nowrap');
	readonly current = computed(() => this.entries().find((entry) => entry.active) ?? this.entries()[0] ?? null);
	readonly menuGap = MENU_GAP;
}
