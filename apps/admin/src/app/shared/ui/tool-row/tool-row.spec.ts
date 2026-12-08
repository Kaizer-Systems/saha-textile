import { Component, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MENU_GAP, ToolChoice, ToolItemDirective, ToolRow, type ToolEntry } from './tool-row';

/**
 * K2 A (owner, 3–5 Dec 2026): a row of tools that is always one line. jsdom lays nothing out, so each part says its
 * width in `data-w` (a part without one is as wide as what it shows), and More's button is 80 wide.
 */
const widthOf = (el: Element): number => {
	if (el.classList.contains('d-none')) return 0;
	if (el.id.endsWith('_more')) return 80;
	const own = (el as HTMLElement).dataset?.['w'];
	if (own !== undefined) return Number(own);
	return [...el.children].reduce((sum, child) => sum + widthOf(child), 0);
};

/** A ResizeObserver the spec fires by hand (jsdom has none). */
class ResizeWatch {
	static made: ResizeWatch[] = [];
	readonly watched: Element[] = [];
	disconnected = false;
	constructor(readonly callback: () => void) {
		ResizeWatch.made.push(this);
	}
	observe(el: Element) {
		this.watched.push(el);
	}
	disconnect() {
		this.disconnected = true;
	}
}

const ran: string[] = [];
const entry = (id: string, more: Partial<ToolEntry> = {}): ToolEntry => ({ id, run: () => ran.push(id), ...more });

@Component({
	imports: [ToolRow, ToolItemDirective, ToolChoice],
	template: `
		@if (titleShown()) {
			<app-tool-row
				id="title_row"
				[attr.data-w]="titleWidth()"
				[moreInto]="bar"
			>
				<h5
					toolItem="title"
					data-w="120"
				>
					Title
				</h5>
				<span
					toolItem="state"
					[toolCompact]="2"
				>
					<span
						toolWide
						data-w="150"
					>
						Open: days can still change
					</span>
					<span
						toolNarrow
						class="d-none"
						data-w="40"
					>
						Open
					</span>
				</span>
				<button
					toolEnd
					toolItem="bio"
					data-w="40"
					[toolFold]="3"
					[toolEntries]="bio"
				></button>
				<button
					toolEnd
					toolItem="lock"
					toolNarrowClass="px-3 square"
					[toolCompact]="1"
					[toolFold]="3"
					[toolEntries]="lock"
				>
					<i data-w="30"></i>
					<span
						toolWide
						data-w="100"
					>
						Lock the month
					</span>
				</button>
			</app-tool-row>
		}
		<app-tool-row
			#bar
			id="bar"
			[attr.data-w]="width()"
		>
			<span
				toolItem="month"
				[toolCompact]="6"
			>
				<span
					toolWide
					data-w="160"
				>
					November 2026
				</span>
				<span
					toolNarrow
					class="d-none"
					data-w="100"
				>
					Nov 2026
				</span>
			</span>
			<span
				toolItem="store"
				toolHeading="location"
				data-w="150"
				[toolFold]="5"
				[toolEntries]="stores"
			>
				{{ storeName() }}
			</span>
			<span
				toolItem="report"
				toolHeading="report"
				data-w="160"
				[toolFold]="3"
				[toolEntries]="reports"
			></span>
			<span
				toolItem="view"
				toolHeading="view"
				[toolCompact]="4"
				[toolFold]="7"
				[toolEntries]="views"
			>
				<span
					toolWide
					data-w="250"
				></span>
				<app-tool-choice
					toolNarrow
					class="d-none"
					data-w="90"
					id="view_menu"
					label="view"
					[entries]="views"
				/>
			</span>
			<span
				toolEnd
				toolItem="export"
				toolHeading="export"
				data-w="50"
				[toolFold]="2"
				[toolEntries]="exports"
			></span>
			<span
				toolEnd
				toolItem="leave"
				data-w="120"
				[toolFold]="1"
				[toolEntries]="leave"
			></span>
			<span
				toolEnd
				toolItem="plain"
				data-w="10"
			></span>
		</app-tool-row>
	`,
})
class Toolbars {
	readonly width = signal(1200);
	readonly titleWidth = signal(1200);
	readonly titleShown = signal(true);
	readonly storeName = signal('Gariahat store');
	readonly bar = viewChild.required<ToolRow>('bar');
	readonly bio = [entry('more_bio', { icon: 'ri-fingerprint-line', label: 'att_bio_open' })];
	readonly lock = [
		entry('more_lock', {
			icon: 'ri-lock-line',
			label: 'att_lock',
			disabled: true,
			title: 'att_lock_why_here',
			titleParams: { day: 'Mon, 30 Nov 2026' },
		}),
	];
	readonly stores = [
		entry('more_store_a', { text: 'Gariahat store', active: true }),
		entry('more_store_b', { text: 'Siliguri store' }),
	];
	readonly reports = [entry('more_report_grid', { label: 'att_report_grid', active: true })];
	readonly views = [
		entry('more_view_grid', { label: 'att_view_grid', active: true }),
		entry('more_view_calendar', { label: 'att_view_calendar' }),
	];
	readonly exports = [entry('more_export_csv', { label: 'export_as_csv' })];
	readonly leave = [entry('more_leave', { label: 'att_leave_for', icon: 'ri-user-add-line' })];
}

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

async function mount() {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			Toolbars,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
	});
	const fixture = TestBed.createComponent(Toolbars);
	fixture.detectChanges();
	await turn();
	fixture.detectChanges();
	const root = fixture.nativeElement as HTMLElement;
	const bar = fixture.componentInstance.bar();
	/** The parts on a row, each as its key, narrow ones marked with ~. */
	const shown = (id: string) =>
		[...root.querySelectorAll(`#${id} [toolitem]`)]
			.filter((el) => !el.classList.contains('d-none'))
			.map((el) => {
				const narrow = el.querySelector('[toolnarrow]');
				const key = el.getAttribute('toolitem') as string;
				return narrow && !narrow.classList.contains('d-none') ? `${key}~` : key;
			});
	const resize = async (width: number, title = width) => {
		fixture.componentInstance.width.set(width);
		fixture.componentInstance.titleWidth.set(title);
		fixture.detectChanges();
		for (const watch of ResizeWatch.made) watch.callback();
		await turn();
		fixture.detectChanges();
	};
	const more = () => root.querySelector('#bar_more')?.parentElement as HTMLElement;
	const menu = () =>
		[...more().querySelectorAll('[ngbdropdownmenu] > *')].map((el) =>
			el.classList.contains('dropdown-divider') ? '—' : (el.textContent?.trim() ?? ''),
		);
	return { fixture, root, bar, shown, resize, more, menu };
}

beforeEach(() => {
	ran.length = 0;
	ResizeWatch.made = [];
	vi.stubGlobal('ResizeObserver', ResizeWatch);
	vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
		return { width: widthOf(this), height: 30, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0 } as DOMRect;
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('a tool row', () => {
	it('keeps every part on the row while it fits, with no More', async () => {
		const { shown, more, root } = await mount();
		expect(shown('bar')).toEqual(['month', 'store', 'report', 'view', 'export', 'leave', 'plain']);
		expect(shown('title_row')).toEqual(['title', 'state', 'bio', 'lock']);
		expect(more().classList.contains('d-none')).toBe(true);
		// The title row has no More of its own.
		expect(root.querySelector('#title_row_more')).toBeNull();
		expect(root.querySelector('#bar')?.classList.contains('flex-nowrap')).toBe(true);
	});

	it('folds the lowest parts first, one step at a time, until the row fits', async () => {
		const { shown, resize, more, bar } = await mount();
		// 160 + 150 + 160 + 250 + 50 + 120 + 10 = 900: one short of room, Apply leave goes first.
		await resize(899);
		expect(shown('bar')).toEqual(['month', 'store', 'report', 'view', 'export', 'plain']);
		expect(more().classList.contains('d-none')).toBe(false);
		expect(bar.folded().map((item) => item.key())).toEqual(['leave']);
		// Then Export, then the report list.
		await resize(700);
		expect(shown('bar')).toEqual(['month', 'store', 'view', 'plain']);
		// The view turns into its one button, then the store folds.
		await resize(600);
		expect(shown('bar')).toEqual(['month', 'store', 'view~', 'plain']);
		await resize(400);
		expect(shown('bar')).toEqual(['month', 'view~', 'plain']);
		// The month shows its short name; it never folds.
		await resize(290);
		expect(shown('bar')).toEqual(['month~', 'view~', 'plain']);
		// Last, the view's button folds too; the month stays even when nothing else fits.
		await resize(100);
		expect(shown('bar')).toEqual(['month~', 'plain']);
		// Room again: everything comes back.
		await resize(1200);
		expect(shown('bar')).toEqual(['month', 'store', 'report', 'view', 'export', 'leave', 'plain']);
		expect(more().classList.contains('d-none')).toBe(true);
	});

	it('lists each folded part under its own heading in More, marking the current choice', async () => {
		const { resize, menu, root, fixture } = await mount();
		await resize(400);
		expect(menu()).toEqual([
			'location',
			'Gariahat store',
			'Siliguri store',
			'—',
			'report',
			'att_report_grid',
			'—',
			'export',
			'export_as_csv',
			'—',
			'att_leave_for',
		]);
		const current = root.querySelector('#more_store_a') as HTMLButtonElement;
		expect([current.classList.contains('active'), current.getAttribute('aria-current')]).toEqual([true, 'true']);
		expect(root.querySelector('#more_store_b')?.getAttribute('aria-current')).toBeNull();
		expect(root.querySelector('#more_leave i')?.classList.contains('ri-user-add-line')).toBe(true);
		(root.querySelector('#more_store_b') as HTMLButtonElement).click();
		(root.querySelector('#more_export_csv') as HTMLButtonElement).click();
		expect(ran).toEqual(['more_store_b', 'more_export_csv']);
		fixture.detectChanges();
	});

	it('gives the title row way first, then moves its parts into the toolbar’s More, listed first', async () => {
		const { shown, resize, menu, root, bar } = await mount();
		// The title row needs 120 + 150 + 40 + 130 = 440: the lock shows alone first (340).
		await resize(1200, 400);
		expect(shown('title_row')).toEqual(['title', 'state', 'bio', 'lock']);
		const lockButton = root.querySelector('#title_row [toolitem="lock"]') as HTMLElement;
		expect(lockButton.querySelector('[toolwide]')?.classList.contains('d-none')).toBe(true);
		expect([lockButton.classList.contains('px-3'), lockButton.classList.contains('square')]).toEqual([true, true]);
		// Then the state its first word (230), then both month actions move together (160).
		await resize(1200, 200);
		expect(shown('title_row')).toEqual(['title', 'state~']);
		expect(bar.lent().map((item) => item.key())).toEqual(['bio', 'lock']);
		expect(menu()).toEqual(['att_bio_open', 'att_lock']);
		const lock = root.querySelector('#more_lock') as HTMLButtonElement;
		expect([lock.disabled, lock.title]).toEqual([true, 'att_lock_why_here']);
		expect(root.querySelector('#more_bio')?.getAttribute('title')).toBeNull();
		// With its own parts folded too, the lent ones stay first.
		await resize(899, 200);
		expect(menu()).toEqual(['att_bio_open', 'att_lock', '—', 'att_leave_for']);
		// Room on the title row again: nothing is lent, and the lock is its whole self.
		await resize(899, 1200);
		expect(bar.lent()).toEqual([]);
		expect(lockButton.classList.contains('px-3')).toBe(false);
	});

	it('takes the title row’s parts back when the title row goes', async () => {
		const { resize, fixture, bar, more } = await mount();
		await resize(1200, 200);
		expect(bar.lent()).toHaveLength(2);
		expect(more().classList.contains('d-none')).toBe(false);
		fixture.componentInstance.titleShown.set(false);
		fixture.detectChanges();
		expect(bar.lent()).toEqual([]);
		expect(more().classList.contains('d-none')).toBe(true);
	});

	it('fits again when its words change, and skips a resize that changes nothing', async () => {
		const { fixture, shown, resize, bar } = await mount();
		await resize(899);
		const refit = vi.spyOn(bar, 'refit');
		for (const watch of ResizeWatch.made) watch.callback();
		expect(refit).not.toHaveBeenCalled();
		// Words changing inside the row (a store's name, a language) fit it again before it is painted.
		fixture.componentInstance.storeName.set('Siliguri store');
		fixture.detectChanges();
		await turn();
		expect(refit).toHaveBeenCalled();
		expect(shown('bar')).toEqual(['month', 'store', 'report', 'view', 'export', 'plain']);
	});

	it('counts the gaps between parts and the row’s own padding', async () => {
		const { root, bar, shown } = await mount();
		const row = root.querySelector('#bar') as HTMLElement;
		const plain = root.querySelector('#bar [toolitem="plain"]');
		vi.spyOn(globalThis, 'getComputedStyle').mockImplementation(
			(el: Element) =>
				({
					columnGap: '8px',
					paddingLeft: el === row ? '10px' : '0px',
					paddingRight: el === row ? '10px' : '',
					marginLeft: el === plain ? '4px' : '',
					marginRight: el === plain ? '4px' : '0px',
				}) as CSSStyleDeclaration,
		);
		// 900 of parts and 8 of a part's margins, 3 gaps on the left, 2 on the right and 1 between: 956 wide, inside
		// 20 of padding.
		row.dataset['w'] = '976';
		bar.refit();
		expect(shown('bar')).toContain('leave');
		row.dataset['w'] = '975';
		bar.refit();
		expect(shown('bar')).not.toContain('leave');
	});

	it('stops watching when it goes, and fits again once the admin’s font has arrived', async () => {
		let fontsReady: () => void = () => undefined;
		Object.defineProperty(document, 'fonts', {
			configurable: true,
			value: { ready: new Promise<void>((resolve) => (fontsReady = resolve)) },
		});
		try {
			const { fixture, bar } = await mount();
			const refit = vi.spyOn(bar, 'refit');
			fontsReady();
			await turn();
			expect(refit).toHaveBeenCalled();
			fixture.destroy();
			expect(ResizeWatch.made.every((watch) => watch.disconnected)).toBe(true);
		} finally {
			delete (document as { fonts?: unknown }).fonts;
		}
	});

	it('fits without a ResizeObserver, by its words alone', async () => {
		vi.stubGlobal('ResizeObserver', undefined);
		const { shown } = await mount();
		expect(ResizeWatch.made).toEqual([]);
		expect(shown('bar')).toHaveLength(7);
	});
});

describe('the drawn menus', () => {
	it('open 4 px below their button, after any offset ng-bootstrap sets', () => {
		const given = {
			placement: 'bottom-end' as const,
			modifiers: [{ name: 'offset', options: { offset: [0, 2] } }],
		};
		expect(MENU_GAP(given)).toEqual({
			placement: 'bottom-end',
			modifiers: [
				{ name: 'offset', options: { offset: [0, 2] } },
				{ name: 'offset', options: { offset: [0, 4] } },
			],
		});
		expect(MENU_GAP({}).modifiers).toEqual([{ name: 'offset', options: { offset: [0, 4] } }]);
	});
});

describe('a choice on one button', () => {
	it('shows the current choice with a chevron, and lists every choice with the current one marked', async () => {
		const { root, resize } = await mount();
		await resize(600);
		const button = root.querySelector('#view_menu_toggle') as HTMLButtonElement;
		expect([button.textContent?.trim(), button.getAttribute('aria-label')]).toEqual(['att_view_grid', 'view']);
		expect(button.querySelector('i')?.className).toBe('ri-arrow-down-s-line');
		const lines = [...(button.parentElement?.querySelectorAll('[ngbdropdownitem]') ?? [])] as HTMLButtonElement[];
		// Its own ids, apart from the same choices' lines in More.
		expect(lines.map((b) => [b.id, b.classList.contains('active'), b.getAttribute('aria-current')])).toEqual([
			['view_menu_more_view_grid', true, 'true'],
			['view_menu_more_view_calendar', false, null],
		]);
		lines[1]?.click();
		expect(ran).toEqual(['more_view_calendar']);
	});

	it('shows the first choice when none is marked, and nothing when there are none', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [
				ToolChoice,
				TranslocoTestingModule.forRoot({
					langs: { en: {} },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
		});
		const fixture = TestBed.createComponent(ToolChoice);
		fixture.detectChanges();
		expect(fixture.componentInstance.current()).toBeNull();
		expect((fixture.nativeElement.querySelector('button') as HTMLElement).textContent?.trim()).toBe('');
		fixture.componentRef.setInput('entries', [entry('a', { text: 'Gariahat' }), entry('b', { text: 'Siliguri' })]);
		fixture.detectChanges();
		expect(fixture.componentInstance.current()?.id).toBe('a');
		expect((fixture.nativeElement.querySelector('button') as HTMLElement).textContent?.trim()).toBe('Gariahat');
		// A line with no words at all shows none.
		fixture.componentRef.setInput('entries', [entry('c', { active: true, disabled: true })]);
		fixture.detectChanges();
		const button = fixture.nativeElement.querySelector('button') as HTMLElement;
		expect(button.textContent?.trim()).toBe('');
		expect((fixture.nativeElement.querySelector('#tool_choice_c') as HTMLButtonElement).disabled).toBe(true);
	});
});
