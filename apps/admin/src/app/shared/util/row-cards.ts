import { Injectable, effect, inject } from '@angular/core';

import { NarrowScreen } from './narrow-screen';

/**
 * The tables whose rows may become cards. Left out: a table that keeps its first column in place and scrolls
 * (`table-sticky-first`), a calendar, the Media page's own lists, and one that says it stays a table (`stays-table`: a
 * financial statement, whose figures are read down a column). A file's links (`fm-links`) are cards though they look like
 * those lists: a frame in a Media pop-up doesn't scroll, so that the menus in it aren't cut off.
 */
const TABLES =
	'table.theme-table:not(.table-sticky-first, .cal-month, .fm-table, .stays-table), table.theme-table.fm-links';
/** The kinds of column that name a row, as `holds-*` says them (_table.scss). */
const NAMES = ['name', 'person', 'number', 'text', 'label'];

/** The kind a heading names with its `holds-*` class. */
const kindOf = (heading: Element): string => /\bholds-([a-z]+)/.exec(heading.className)?.[1] ?? '';

/** Whether the table is wider than the frame it stands in. */
const tooWide = (table: HTMLTableElement): boolean =>
	table.offsetWidth > (table.parentElement as HTMLElement).clientWidth + 1;

/** Gives every cell its column's heading and kind, which its card shows, and marks the cell that names the row. */
function label(table: HTMLTableElement): void {
	const headings = [...(table.tHead as HTMLTableSectionElement).rows[0].cells];
	const titles = headings.map((heading) => String(heading.textContent).replace(/\s+/g, ' ').trim());
	const kinds = headings.map(kindOf);
	const lead = kinds.findIndex((kind) => NAMES.includes(kind));
	// The headings' one row comes first in `rows`.
	for (const row of [...table.rows].slice(1)) {
		let place = 0;
		for (const cell of row.cells) {
			// A cell across several columns (a group's heading, a total, "nothing here") says what it is by itself.
			if (cell.colSpan === 1) {
				cell.dataset['label'] = titles[place] ?? '';
				cell.dataset['holds'] = place === lead ? 'lead' : (kinds[place] ?? '');
			}
			place += cell.colSpan;
		}
	}
}

/**
 * Below desktop width, a table written in a page's own template and wider than its frame shows each row as a card, as
 * the shared list does: the name on top, and under it every other column with its heading (`.row-cards`, _table.scss).
 * The page's markup stays a table; only its classes and its cells' labels change. A table that fits stays as it is.
 */
@Injectable({ providedIn: 'root' })
export class RowCards {
	private readonly narrow = inject(NarrowScreen);
	private page: Document;
	private queued = false;
	/** The screen turned or was resized since the last look: a table may fit now. */
	private turned = false;

	/** Follows the page from now on: what it draws, and the screen's width. Called once, by the app itself. */
	start(page: Document): void {
		this.page = page;
		const view = page.defaultView as Window;
		const drawn = new MutationObserver(() => this.queue(false));
		const resized = () => this.queue(true);
		effect((onCleanup) => {
			if (!this.narrow.is()) return;
			// `characterData`: the headings change their words with the language.
			drawn.observe(page.body, { childList: true, subtree: true, characterData: true });
			view.addEventListener('resize', resized);
			this.queue(true);
			onCleanup(() => {
				drawn.disconnect();
				view.removeEventListener('resize', resized);
				for (const table of this.tables()) table.classList.remove('row-cards');
			});
		});
	}

	/** Looks at the tables once before the next paint, however much was drawn. */
	private queue(turned: boolean): void {
		this.turned ||= turned;
		if (this.queued) return;
		this.queued = true;
		(this.page.defaultView as Window).requestAnimationFrame(() => {
			this.queued = false;
			if (this.narrow.is()) this.fit();
		});
	}

	private fit(): void {
		const tables = this.tables();
		if (this.turned) for (const table of tables) table.classList.remove('row-cards');
		this.turned = false;
		const wide = tables.filter((table) => table.classList.contains('row-cards') || tooWide(table));
		for (const table of wide) {
			label(table);
			table.classList.add('row-cards');
		}
	}

	private tables(): HTMLTableElement[] {
		return [...this.page.querySelectorAll<HTMLTableElement>(TABLES)].filter(
			(table) => table.tHead?.rows.length === 1,
		);
	}
}
