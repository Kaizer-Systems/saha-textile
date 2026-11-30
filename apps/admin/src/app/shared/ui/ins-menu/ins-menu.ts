import { Component, type ElementRef, afterNextRender, computed, input, output, viewChild } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';

/** One line of the menu; `divider` draws the rule between groups. */
export interface InsMenuLine {
	key: string;
	icon: string;
	/** A translation key. */
	label: string;
	/** Words shown as they are (a board's own name), in place of the translated label. */
	text?: string;
	/** A shortcut shown on the right, such as "Ctrl C". */
	keys?: string;
	disabled?: boolean;
}
export type InsMenuItem = InsMenuLine | 'divider';

/**
 * The Insights right-click menu (brief X2): the Media page's `fm-menu` look copied under the `ins-`
 * prefix, for any chart. It opens where the pointer was, kept inside the window; ↑ ↓ move between
 * lines and Escape closes it. On a phone it becomes a sheet from the bottom.
 */
@Component({
	selector: 'app-ins-menu',
	imports: [TranslocoModule],
	template: `
		<div
			class="ins-ctx-cover"
			(click)="closed.emit()"
			(contextmenu)="$event.preventDefault(); closed.emit()"
		></div>
		<ul
			#box
			class="dropdown-menu show ins-ctx"
			role="menu"
			[style.top.px]="place().y"
			[style.left.px]="place().x"
			(keydown)="key($event)"
			(contextmenu)="$event.preventDefault()"
		>
			@if (title()) {
				<li class="ins-ctx-head">{{ title() }}</li>
			}
			@for (item of items(); track $index) {
				@if (item === 'divider') {
					<li><hr class="dropdown-divider" /></li>
				} @else {
					<li>
						<button
							type="button"
							class="dropdown-item"
							role="menuitem"
							[id]="'ins_menu_' + item.key"
							[disabled]="item.disabled"
							(click)="choose.emit(item.key)"
						>
							<i [class]="item.icon"></i>
							{{ item.text ?? (item.label | transloco) }}
							@if (item.keys) {
								<kbd>{{ item.keys }}</kbd>
							}
						</button>
					</li>
				}
			}
		</ul>
	`,
})
export class InsMenu {
	readonly items = input<readonly InsMenuItem[]>([]);
	/** What was right-clicked, as the menu's first line. */
	readonly title = input('');
	/** Where the pointer was, in window pixels. */
	readonly at = input.required<{ x: number; y: number }>();
	/** The window's size, so the menu stays inside it. */
	readonly view = input<{ width: number; height: number }>({ width: 1280, height: 800 });

	readonly choose = output<string>();
	readonly closed = output<void>();

	private readonly box = viewChild.required<ElementRef<HTMLUListElement>>('box');

	/** Kept 8 px inside the window: a menu near the right or bottom edge opens back towards the pointer. */
	readonly place = computed(() => {
		const { x, y } = this.at();
		const { width, height } = this.view();
		return {
			x: Math.max(8, Math.min(x, width - 248)),
			y: Math.max(8, Math.min(y, height - 40 - this.items().length * 36)),
		};
	});

	constructor() {
		afterNextRender(() => this.buttons()[0]?.focus({ preventScroll: true }));
	}

	private buttons(): HTMLButtonElement[] {
		return [...this.box().nativeElement.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
	}

	key(event: KeyboardEvent): void {
		if (event.key === 'Escape') {
			this.closed.emit();
			return;
		}
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		event.preventDefault();
		const buttons = this.buttons();
		const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
		const step = event.key === 'ArrowDown' ? 1 : -1;
		buttons[(at + step + buttons.length) % buttons.length]?.focus();
	}
}
