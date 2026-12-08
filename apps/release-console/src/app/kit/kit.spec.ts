import {
	ApplicationRef,
	EnvironmentInjector,
	type Type,
	createComponent,
	inputBinding,
	outputBinding,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { KitArea, areaSvg } from './area';
import {
	type KitBlock,
	KitBlocks,
	type KitRow,
	chipText,
	deskRows,
	firstCardButtons,
	isBig,
	phoneExtras,
	phoneHasBody,
	phoneLis,
	phoneMore,
	rowActs,
	rowMeta,
	rowPill,
	shownRows,
	splitSentence,
	switchChips,
	toneBar,
	toneOf,
} from './blocks';
import { KitDialog } from './dialog';
import { usesEnvironment } from './env';
import { KitHex, hexColour } from './hex';
import { KitIconDirective, iconifySrc } from './ic';
import { PageAction, usePageActions, usePageNote, usePagePick } from './page-action';
import { KitBanner, KitPanel, KitPickDirective, PICK_GRID } from './panel';
import { PHONE_QUERY, Viewport } from './viewport';

import type { ConsoleMenu } from '../menu/menu.types';

type Card = Extract<KitBlock, { k: 'card' }>;
const row = (id: string, ...cells: KitRow['cells']): KitRow => ({ id, cells });
const card = (over: Partial<Card> = {}): Card => ({ k: 'card', title: 'T', ...over });

/** Draws a kit piece with its inputs, projected content and host directives, as a template would. */
function draw<T>(
	type: Type<T>,
	inputs: Record<string, unknown> = {},
	content: Node[][] = [],
	extra: {
		directives?: Parameters<typeof createComponent>[1]['directives'];
		closed?: () => void;
		pick?: (v: unknown) => void;
	} = {},
) {
	const ref = createComponent(type, {
		environmentInjector: TestBed.inject(EnvironmentInjector),
		projectableNodes: content,
		directives: extra.directives,
		bindings: [
			...Object.entries(inputs).map(([k, v]) => inputBinding(k, () => v)),
			...(extra.closed ? [outputBinding('closed', extra.closed)] : []),
			...(extra.pick ? [outputBinding('pick', extra.pick)] : []),
		],
	});
	TestBed.inject(ApplicationRef).attachView(ref.hostView);
	ref.changeDetectorRef.detectChanges();
	return { ref, el: ref.location.nativeElement as HTMLElement };
}
const node = (html: string): Node[] => {
	const d = document.createElement('div');
	d.innerHTML = html;
	return [...d.childNodes];
};

/** Makes the next Viewport phone-sized (or not) through a stubbed matchMedia. */
function screen(phone: boolean) {
	const listeners: ((e: { matches: boolean }) => void)[] = [];
	const mq = {
		matches: phone,
		addEventListener: (_: string, l: (e: { matches: boolean }) => void) => listeners.push(l),
	};
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => mq),
	);
	return (matches: boolean) => listeners.forEach((l) => l({ matches }));
}
afterEach(() => vi.unstubAllGlobals());

describe('the layout rules of the approved generator', () => {
	it('maps the old status words to kit tones, as the frames were drawn', () => {
		expect(['ok', 'success', 'green'].map(toneOf)).toEqual(['g', 'g', 'g']);
		expect(['amber', 'warn'].map(toneOf)).toEqual(['a', 'a']);
		expect(['red', 'failed', 'error'].map(toneOf)).toEqual(['r', 'r', 'r']);
		expect([undefined, null, 'cy', 'muted'].map(toneOf)).toEqual(['c', 'c', 'c', 'c']);
	});

	it('puts a card alone when it has table rows, an empty table, more than five pieces or is wide', () => {
		expect(isBig(card())).toBe(false);
		expect(isBig(card({ wide: true }))).toBe(true);
		expect(isBig(card({ items: [{ k: 'table', head: [], rows: [] }] }))).toBe(false);
		expect(isBig(card({ items: [{ k: 'table', head: [], rows: [], empty: 'None.' }] }))).toBe(true);
		expect(isBig(card({ items: [{ k: 'table', head: [], rows: [row('a', { t: 'x' })] }] }))).toBe(true);
		expect(isBig(card({ items: Array.from({ length: 6 }, () => ({ k: 'note' as const, t: 'n' })) }))).toBe(true);
	});

	it('pairs small cards two to a row and keeps banners, logs and big cards alone, in order', () => {
		const big = card({ wide: true, title: 'big' });
		const rows = deskRows([
			{ k: 'stat', label: 'L', value: '1' },
			card({ title: 'a' }),
			card({ title: 'b' }),
			card({ title: 'c' }),
			{ k: 'banner', t: 'b' },
			card({ title: 'd' }),
			big,
			card({ title: 'e' }),
		]);
		expect(
			rows.map((r) =>
				'pair' in r ? `${r.pair[0].title}+${r.pair[1].title}` : ((r.one as Card).title ?? r.one.k),
			),
		).toEqual(['a+b', 'c', 'banner', 'd', 'big', 'e']);
	});

	it('words chips, finds a row’s status and its summary for the phone', () => {
		expect(chipText({ t: 'live', tone: 'g' })).toBe('● live');
		expect(chipText({ t: 'note' })).toBe('note');
		expect(chipText({ t: 'note', tone: 'c' })).toBe('note');
		expect(chipText({ t: '24h', tone: 'm', run: () => undefined })).toBe('24h');
		const r = row(
			'1',
			{ t: '7' },
			{ t: 'title' },
			{ t: '12 passed', pill: 'g' },
			{ t: 'needs review', pill: 'c' },
			{ t: '' },
			{ t: 'Staging' },
			{ t: 'Open ↗', href: 'https://x' },
			{ t: 'Tag', act: () => undefined },
		);
		expect(rowPill(r)?.t).toBe('12 passed');
		// Every other cell's words, not the link or the button (the phone draws the button at the right).
		expect(rowMeta(r)).toBe('title · needs review · Staging');
		expect(rowActs(r).map((c) => c.t)).toEqual(['Tag']);
		expect(rowPill(row('2', { t: 'a', pill: 'g' }))).toBeUndefined();
	});

	it('draws a status bar only for two or more statuses, a part per status in its colour', () => {
		expect(toneBar([row('1', { t: 'a' }, { t: 'ok', pill: 'g' })])).toBeNull();
		const bar = toneBar([
			row('1', { t: 'a' }, { t: 'passed', pill: 'g' }),
			row('2', { t: 'b' }, { t: 'passed', pill: 'g' }),
			row('3', { t: 'c' }, { t: 'failed', pill: 'r' }),
			row('4', { t: 'd' }, { t: 'odd', pill: 'v' }),
		]);
		expect(bar?.total).toBe(4);
		expect(bar?.parts).toEqual([
			{ t: 'passed', n: 2, colour: '#5dffa8' },
			{ t: 'failed', n: 1, colour: '#ff4f6d' },
			{ t: 'odd', n: 1, colour: '#5ed6ff' },
		]);
	});

	it('leaves cards of only figures or a honeycomb off the phone, and lists rows, pairs and lines there', () => {
		expect(phoneHasBody(card())).toBe(false);
		expect(
			phoneHasBody(
				card({
					items: [
						{ k: 'stat', label: 'l', value: 'v' },
						{ k: 'hex', groups: [] },
					],
				}),
			),
		).toBe(false);
		expect(phoneHasBody(card({ empty: { title: 'None' } }))).toBe(true);
		expect(phoneHasBody(card({ buttons: [{ t: 'Go', run: () => undefined }] }))).toBe(true);
		expect(phoneHasBody(card({ items: [{ k: 'table', head: [], rows: [] }] }))).toBe(false);
		expect(phoneHasBody(card({ items: [{ k: 'note', t: 'n' }] }))).toBe(true);
		const open = vi.fn();
		const lis = phoneLis(
			[
				{ k: 'table', head: [], rows: [row('1', { t: 'a' })], open },
				{ k: 'table', head: [], rows: [], empty: 'No rows.' },
				{ k: 'table', head: [], rows: [] },
				{ k: 'kv', pairs: [['k', 'v']] },
				{ k: 'list', items: ['one'] },
				{ k: 'note', t: 'not a row' },
			],
			() => false,
		);
		expect(lis.map((l) => l.kind)).toEqual(['row', 'row', 'kv', 'line']);
		expect(
			phoneExtras([
				{ k: 'note', t: 'n' },
				{ k: 'kv', pairs: [] },
				{ k: 'chart', series: [] },
			]).map((i) => i.k),
		).toEqual(['note', 'chart']);
	});

	it('shows a long table’s first rows, all of them once opened or when the chosen row is further down', () => {
		const rows = Array.from({ length: 12 }, (_, n) => row(String(n), { t: `r${n}` }));
		const table = { k: 'table' as const, head: ['A'], rows };
		expect(shownRows(table, 10, false).length).toBe(10);
		expect(shownRows(table, 10, true).length).toBe(12);
		expect(shownRows({ ...table, rows: rows.map((r, n) => ({ ...r, sel: n === 11 })) }, 10, false).length).toBe(12);
		expect(phoneMore([table, { k: 'note', t: 'n' }], () => false)).toBe(7);
		expect(phoneMore([table], () => true)).toBe(0);
	});

	it('puts a screen’s own buttons on its first card that is not an empty state, leaving the others as they were', () => {
		const go = { t: 'Check again', run: () => undefined };
		const own = { t: 'Open', run: () => undefined };
		const blocks: KitBlock[] = [
			{ k: 'banner', t: 'note' },
			card({ title: 'None', empty: { title: 'Nothing' } }),
			card({ title: 'First', buttons: [own] }),
			card({ title: 'Second' }),
		];
		const out = firstCardButtons(blocks, [go]);
		expect((out[2] as Card).buttons).toEqual([own, go]);
		expect(out[2]).not.toBe(blocks[2]);
		expect((blocks[2] as Card).buttons).toEqual([own]);
		expect(out[3]).toBe(blocks[3]);
		expect((firstCardButtons([card({ title: 'Bare' })], [go])[0] as Card).buttons).toEqual([go]);
		expect(firstCardButtons([{ k: 'banner', t: 'only' }], [go])).toEqual([{ k: 'banner', t: 'only' }]);
	});

	it('splits an empty state’s words into its heading and the line under it', () => {
		expect(splitSentence('No servers yet. Create one.')).toEqual(['No servers yet.', 'Create one.']);
		expect(splitSentence('Nothing here')).toEqual(['Nothing here', '']);
	});
});

function everyBlock(run: () => void, set: (v: string) => void): KitBlock[] {
	const act = { t: 'Act', run };
	return [
		{ k: 'stat', label: 'Up', value: '4', tone: 'g', sub: 'of 4' },
		{ k: 'stat', label: 'Plain', value: '1' },
		{ k: 'banner', t: 'Careful', tone: 'a', act },
		{ k: 'banner', t: 'Broken', tone: 'r' },
		{ k: 'banner', t: 'Fine', tone: 'g' },
		{ k: 'banner', t: 'Info' },
		{ k: 'denied', endpoint: '/v2/volumes', act: { ...act, primary: true } },
		{ k: 'denied', endpoint: '/v2/databases' },
		{ k: 'log', text: 'one\n\ntwo' },
		card({
			title: 'Small A',
			icon: 'logos/docker-icon',
			chips: [{ t: 'live', tone: 'g' }, { t: 'switch', run }, { t: 'plain' }],
		}),
		card({ title: '', empty: { title: 'Nothing yet.', text: 'Create one.', act } }),
		card({ title: 'Empty plain', icon: 'tabler/x', empty: { title: 'None.', icon: 'logos/x' } }),
		card({
			title: 'Big',
			icon: 'tabler/apps',
			items: [
				{ k: 'stat', label: 'In', value: '2', tone: 'r', sub: 'two in' },
				{ k: 'stat', label: 'Bare', value: '3' },
				{ k: 'note', t: 'a note' },
				{ k: 'kv', pairs: [['k', 'v']] },
				{
					k: 'table',
					head: ['Name', 'State', 'Link', 'Act'],
					open: run,
					rows: [
						{
							id: 'a',
							sel: true,
							cells: [
								{ t: 'a', pill: 'g' },
								{ t: 'ok', pill: 'g' },
								{ t: 'GitHub', href: 'https://x' },
								{ t: 'Tag', act: run, label: 'Tag the environment of a' },
							],
						},
						{ id: 'b', cells: [{ t: 'b' }, { t: 'failed', pill: 'r' }, { t: 'x' }, { t: 'y' }] },
					],
				},
				{ k: 'table', head: [], rows: [], empty: 'No rows.' },
				{ k: 'table', head: ['H'], rows: [] },
				{ k: 'field', field: { label: 'Name', value: 'x', set, placeholder: 'p', error: 'bad' } },
				{ k: 'field', field: { label: 'Read only', value: '' } },
				{
					k: 'field',
					field: {
						label: 'Pick',
						value: 'b',
						type: 'select',
						set,
						options: [
							{ value: 'a', label: 'A' },
							{ value: 'b', label: 'B' },
						],
					},
				},
				{ k: 'field', field: { label: 'Bare pick', value: '', type: 'select' } },
				{ k: 'list', items: ['first'], ordered: true },
				{ k: 'list', items: ['loose'] },
				{ k: 'log', text: 'l1\nl2' },
				{ k: 'chart', series: [{ colour: '#5ed6ff', values: [1, 2] }], from: 'a', to: 'b' },
				{ k: 'chart', series: [{ colour: '#5ed6ff', values: [1] }], max: 10 },
				{
					k: 'chips',
					chips: [
						{ t: 'one', run },
						{ t: 'two', tone: 'm' },
					],
				},
				{ k: 'hist', values: [0, 5, 10], titles: ['a', 'b', 'c'], labels: ['0', '10'] },
				{ k: 'hist', values: [1] },
				{ k: 'hex', groups: [{ name: 'g', cells: [{ label: 'c', value: 50, title: 't' }] }] },
			],
			buttons: [
				{ ...act, primary: true },
				{ ...act, tone: 'd' },
				{ ...act, disabled: true },
			],
		}),
		card({ title: 'Small B', items: [{ k: 'note', t: 'b' }] }),
	];
}

describe('the renderer (rc-k-blocks)', () => {
	function render(phone: boolean) {
		screen(phone);
		TestBed.resetTestingModule();
		const run = vi.fn();
		const set = vi.fn();
		const fixture = TestBed.createComponent(KitBlocks);
		fixture.componentRef.setInput('blocks', everyBlock(run, set));
		fixture.detectChanges();
		return { el: fixture.nativeElement as HTMLElement, run, set, fixture };
	}

	it('draws a long table’s first rows and "+ N more", which opens the rest: 10 on a desktop, 5 on the phone', () => {
		const long: KitBlock[] = [
			card({
				title: 'Long',
				items: [
					{
						k: 'table',
						head: ['A'],
						rows: Array.from({ length: 12 }, (_, n) => row(String(n), { t: `r${n}` })),
					},
				],
			}),
		];
		for (const [phone, first, rows] of [
			[false, 10, '.tb tbody tr'],
			[true, 5, '.plist .li'],
		] as const) {
			screen(phone);
			TestBed.resetTestingModule();
			const fixture = TestBed.createComponent(KitBlocks);
			fixture.componentRef.setInput('blocks', long);
			fixture.detectChanges();
			const el = fixture.nativeElement as HTMLElement;
			expect(el.querySelectorAll(rows).length).toBe(first);
			const more = el.querySelector('[role=button].mono.m') as HTMLElement;
			expect(more.textContent?.trim()).toBe(`+ ${12 - first} more`);
			more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
			fixture.detectChanges();
			expect(el.querySelectorAll(rows).length).toBe(12);
			expect(el.querySelector('[role=button].mono.m')).toBeNull();
			fixture.componentRef.setInput('blocks', [...long]);
			fixture.detectChanges();
			expect(el.querySelectorAll(rows).length).toBe(12);
		}
		// A click opens them as Enter does.
		for (const [phone, rows] of [
			[false, '.tb tbody tr'],
			[true, '.plist .li'],
		] as const) {
			screen(phone);
			TestBed.resetTestingModule();
			const again = TestBed.createComponent(KitBlocks);
			again.componentRef.setInput('blocks', long);
			again.detectChanges();
			(again.nativeElement.querySelector('[role=button].mono.m') as HTMLElement).click();
			again.detectChanges();
			expect(again.nativeElement.querySelectorAll(rows).length).toBe(12);
		}
	});

	it('draws the desktop frames: figures four across, banners, the permission card, paired cards and every piece', () => {
		const { el, run, set } = render(false);
		expect(el.querySelectorAll('.g4 > .card .xk').length).toBe(2);
		expect(el.querySelector('.g4 .n.tg')?.textContent).toBe('4');
		expect(el.querySelectorAll('.card .ic.a').length).toBeGreaterThan(0);
		expect(el.textContent).toContain('DigitalOcean refused /v2/volumes for this key');
		expect(el.querySelectorAll('.g2 > .card').length).toBe(2);
		expect(el.querySelectorAll('.xlog > div').length).toBe(4);
		expect(el.querySelector('.ch .chipg.g')?.textContent?.trim()).toBe('● live');
		expect([...el.querySelectorAll('.empty h3')].some((h) => h.textContent?.includes('Nothing yet.'))).toBe(true);
		expect(el.querySelectorAll('.tb tbody tr').length).toBe(3);
		expect(el.querySelector('.tb tr.sel')).not.toBeNull();
		expect(el.querySelector('.tb a')?.getAttribute('href')).toBe('https://x');
		expect(el.querySelector('rc-k-hex')).not.toBeNull();
		expect(el.querySelectorAll('rc-k-area').length).toBe(2);
		expect(el.querySelectorAll('.step .n')[0]?.textContent?.trim()).toBe('1');
		(el.querySelector('.tb tbody tr') as HTMLElement).click();
		(el.querySelector('.tb td button') as HTMLElement).click();
		(el.querySelector('.ch [role=button]') as HTMLElement).click();
		(el.querySelector('.card .row button.btn.p') as HTMLElement).click();
		expect(run).toHaveBeenCalled();
		const input = el.querySelector('.fld input') as HTMLInputElement;
		input.value = 'y';
		input.dispatchEvent(new Event('input'));
		const select = el.querySelector('.fld select') as HTMLSelectElement;
		select.value = 'a';
		select.dispatchEvent(new Event('change'));
		expect(set).toHaveBeenCalledWith('y');
		expect(set).toHaveBeenCalledWith('a');
		const bare = el.querySelectorAll('.fld input')[1] as HTMLInputElement;
		bare.dispatchEvent(new Event('input'));
		expect(el.querySelector('.tb td[colspan] b')?.textContent).toBe('No rows.');
		expect(el.textContent).toContain('Nothing here yet.');
	});

	it('draws the phone frames: figures two across, cards as headings, lists and boxes, full-width buttons', () => {
		const { el, run } = render(true);
		expect(el.querySelectorAll('.g2 > .pcard').length).toBe(2);
		expect(el.querySelectorAll('.pgh').length).toBeGreaterThan(0);
		expect(el.querySelectorAll('.plist .li').length).toBeGreaterThan(3);
		expect(el.querySelector('.plist .li .chipg.g')?.textContent).toBe('● ok');
		expect(el.querySelector('.empty .orb')).not.toBeNull();
		expect(el.querySelector('rc-k-hex')).toBeNull();
		(el.querySelector('.li[role=link]') as HTMLElement).click();
		(el.querySelector('button.btn') as HTMLElement).click();
		expect(run).toHaveBeenCalled();
		expect(el.textContent).toContain('DigitalOcean refused /v2/databases for this key');
		// A figure keeps its caption; a card keeps the chips that choose something; a row keeps its button.
		expect(el.querySelector('.g2 > .pcard .d.tm')?.textContent?.trim()).toBe('of 4');
		const chooser = [...el.querySelectorAll('.row > .chipg[role=button]')].map((c) => c.textContent?.trim());
		expect(chooser).toContain('switch');
		expect(chooser).not.toContain('live');
		const tag = el.querySelector('.li button[aria-label="Tag the environment of a"]') as HTMLElement;
		const before = run.mock.calls.length;
		tag.click();
		expect(run.mock.calls.length).toBe(before + 1);
		(el.querySelector('.row > .chipg[role=button]') as HTMLElement).dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Enter' }),
		);
		expect(run.mock.calls.length).toBe(before + 2);
		expect(switchChips(card({ chips: [{ t: 'a' }] }))).toEqual([]);
		expect(phoneHasBody(card({ chips: [{ t: 'pick', run }] }))).toBe(true);
	});
});

describe('the drawings', () => {
	it('draws the area chart as the D2 pictures, with or without its grid and halo', () => {
		const full = areaSvg(
			[
				{ colour: '#5ed6ff', values: [10, 50, 120] },
				{ colour: '#f00', values: [] },
			],
			10,
			80,
			100,
			false,
		);
		expect(full).toContain('width="40"');
		expect(full.match(/<line /g)?.length).toBe(3);
		expect(full.match(/<circle /g)?.length).toBe(2);
		const bare = areaSvg([{ colour: '#5ed6ff', values: [1] }], 300, 30, 100, true);
		expect(bare).not.toContain('<line ');
		expect(bare.match(/<circle /g)?.length).toBe(1);
	});

	it('redraws the area chart at its box’s width, and keeps 300 px where the browser cannot measure', () => {
		const observe = vi.fn();
		const disconnect = vi.fn();
		let fire: () => void = () => undefined;
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(cb: () => void) {
					fire = cb;
				}
				observe = observe;
				disconnect = disconnect;
			},
		);
		TestBed.resetTestingModule();
		const f = TestBed.createComponent(KitArea);
		f.componentRef.setInput('series', [{ colour: '#5ed6ff', values: [1, 2] }]);
		f.detectChanges();
		fire();
		f.detectChanges();
		expect(observe).toHaveBeenCalled();
		expect((f.nativeElement as HTMLElement).innerHTML).toContain('<svg');
		f.destroy();
		expect(disconnect).toHaveBeenCalled();
		vi.unstubAllGlobals();
		vi.stubGlobal('ResizeObserver', undefined);
		const g = TestBed.createComponent(KitArea);
		g.componentRef.setInput('series', []);
		g.detectChanges();
		expect((g.nativeElement as HTMLElement).innerHTML).toContain('width="300"');
	});

	it('colours the honeycomb along the D2 scale and lays out three cells to a row', () => {
		expect(hexColour(0)).toBe('rgb(15,59,82)');
		expect(hexColour(40)).toBe('rgb(94,214,255)');
		expect(hexColour(99)).toBe('rgb(255,79,109)');
		TestBed.resetTestingModule();
		const f = TestBed.createComponent(KitHex);
		f.componentRef.setInput('groups', [
			{
				name: 'this computer',
				cells: [10, 50, 90, 20].map((value, i) => ({ label: `c${i}`, value, title: `t${i}` })),
			},
			{ name: 'empty', cells: [] },
		]);
		f.detectChanges();
		const el = f.nativeElement as HTMLElement;
		expect(el.querySelectorAll('polygon').length).toBe(4);
		expect(el.querySelector('text')?.getAttribute('fill')).toBe('#e2f6ff');
		expect(el.querySelectorAll('text')[1]?.getAttribute('fill')).toBe('#021019');
		expect((el.querySelectorAll('polygon')[2] as SVGElement).style.filter).toContain('9px');
		(el.querySelector('g') as SVGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(el.querySelector('g')?.getAttribute('tabindex')).toBeNull();
		const picked = vi.fn();
		const groups = [
			{
				name: 'g',
				cells: [
					{ label: 'a', value: 1, title: 'A' },
					{ label: 'b', value: 2, title: 'B' },
				],
			},
		];
		const live = draw(KitHex, { groups, pickable: true }, [], { pick: picked }).el;
		const cells = live.querySelectorAll('g');
		expect(cells[1]?.getAttribute('role')).toBe('button');
		cells[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		cells[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(picked.mock.calls.map((c) => c[0])).toEqual([
			{ group: 0, cell: 1 },
			{ group: 0, cell: 0 },
		]);
	});
});

describe('panels, banners, picker cards, icons and the dialog', () => {
	function drawAll(phone: boolean, tone: '' | 'a' | 'g' | 'r', banner: 'a' | 'r' | 'g' | 'c') {
		screen(phone);
		TestBed.resetTestingModule();
		const closed = vi.fn();
		const panel = draw(KitPanel, { title: 'Panel', icon: 'tabler/x', tone }, [
			node('<b>body</b>'),
			node('<span k-ch>side</span>'),
		]);
		const bare = draw(KitPanel, {}, [node('<b>untitled</b>')]);
		const ban = draw(KitBanner, { tone: banner, hasAct: true }, [node('words'), node('<span k-act>act</span>')]);
		const pick = draw(KitDialog, { title: 'Pick host' }, [], {
			directives: [
				{
					type: KitPickDirective,
					bindings: [inputBinding('rcPick', () => true), inputBinding('off', () => true)],
				},
			],
		}).el;
		const dlg = draw(KitDialog, { title: 'Ask', width: 500 }, [node('<b>inside</b>')], { closed });
		return { panel: panel.el, bare: bare.el, banner: ban.el, pick, dlg: dlg.el, closed };
	}

	it('draws them as the desktop frames, in every tone', () => {
		const a = drawAll(false, 'a', 'a');
		expect(a.panel.querySelector('.card.hot .ch')?.textContent).toContain('Panel');
		expect(a.panel.querySelector('.ch span[k-ch]')).not.toBeNull();
		expect(a.banner.querySelector('.card .ic.a')).not.toBeNull();
		expect(a.pick.getAttribute('style')).toContain('var(--c)');
		expect(a.pick.style.opacity).toBe('0.45');
		expect(a.pick.getAttribute('aria-pressed')).toBe('true');
		expect((a.dlg.querySelector('[role=dialog]') as HTMLElement).style.width).toBe('min(500px, 94%)');
		(a.dlg.querySelector('[role=dialog]') as HTMLElement).click();
		expect(a.closed).not.toHaveBeenCalled();
		(a.dlg.querySelector('.xov') as HTMLElement).click();
		expect(a.closed).toHaveBeenCalledTimes(1);
		// Escape closes it wherever the focus is.
		document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		expect(a.closed).toHaveBeenCalledTimes(2);
		const g = drawAll(false, 'g', 'r');
		expect(g.panel.querySelector('.card.ok')).not.toBeNull();
		expect(g.banner.querySelector('.card')?.getAttribute('style')).toContain('rgba(255, 79, 109');
		const r = drawAll(false, 'r', 'c');
		expect(r.panel.querySelector('.card')?.getAttribute('style')).toContain('rgba(255, 79, 109');
		expect(r.banner.querySelector('.ic')?.className.trim()).toBe('ic');
		expect(PICK_GRID).toContain('minmax(170px,1fr)');
		const plain = draw(KitDialog, { title: 'Plain' }, [], {
			directives: [{ type: KitPickDirective, bindings: [] }],
		}).el;
		expect(plain.getAttribute('style')).toContain('var(--ln)');
		expect(plain.getAttribute('style')).not.toContain('opacity');
	});

	it('draws them as the phone frames: a heading over a box, a box banner and a sheet', () => {
		const a = drawAll(true, 'a', 'a');
		expect(a.panel.querySelector('.pgh')?.textContent).toContain('Panel');
		expect(a.panel.querySelector('.pcard')?.getAttribute('style')).toContain('rgba(255, 181, 71');
		expect(a.bare.querySelector('.pgh')).toBeNull();
		expect(a.banner.querySelector('.pcard .row')).not.toBeNull();
		expect(a.dlg.querySelector('.xsheet .xgrab')).not.toBeNull();
		const r = drawAll(true, 'r', 'g');
		expect(r.panel.querySelector('.pcard')?.getAttribute('style')).toContain('rgba(255, 79, 109');
		expect(drawAll(true, '', 'r').panel.querySelector('.pcard')?.getAttribute('style') ?? '').not.toContain(
			'border',
		);
	});

	it('paints an icon through its mask', () => {
		TestBed.resetTestingModule();
		const host = document.createElement('i');
		const ref = createComponent(KitDialog, {
			environmentInjector: TestBed.inject(EnvironmentInjector),
			hostElement: host,
			bindings: [inputBinding('title', () => 'x')],
			directives: [{ type: KitIconDirective, bindings: [inputBinding('rcIc', () => 'tabler/rocket')] }],
		});
		ref.changeDetectorRef.detectChanges();
		expect(host.style.getPropertyValue('--i')).toBe(`url("${iconifySrc('tabler/rocket')}")`);
		expect(host.getAttribute('aria-hidden')).toBe('true');
	});
});

describe('the phone or desktop signal', () => {
	it('is the desktop where the browser cannot tell, and follows the window where it can', () => {
		vi.stubGlobal('matchMedia', undefined);
		TestBed.resetTestingModule();
		expect(TestBed.inject(Viewport).phone()).toBe(false);
		const change = screen(true);
		TestBed.resetTestingModule();
		const vp = TestBed.inject(Viewport);
		expect(vp.phone()).toBe(true);
		change(false);
		expect(vp.phone()).toBe(false);
		expect(PHONE_QUERY).toBe('(max-width: 1023px)');
	});
});

describe('which screens use the environment switch', () => {
	const menu = {
		menu: [
			{ label: 'shop', own: true, subs: [{ label: 'x', items: ['own'] }] },
			{ label: 'Run', subs: [{ label: null, items: ['run'] }] },
			{ label: 'Watch', subs: [{ label: 'p', items: ['watch'] }] },
			{ label: 'Secrets · Infisical', subs: [{ label: null, items: ['sec'] }] },
			{
				label: 'Ship',
				subs: [
					{ label: 'Release', items: ['deploy'] },
					{ label: 'Code', items: ['code'] },
					{ label: null, items: ['plain'] },
				],
			},
		],
	} as unknown as ConsoleMenu;
	it('is Release, Run, Watch, the repository’s own menus and Secrets; nothing else', () => {
		expect(['own', 'run', 'watch', 'sec', 'deploy'].map((p) => usesEnvironment(menu, p))).toEqual([
			true,
			true,
			true,
			true,
			true,
		]);
		expect(['code', 'plain', 'nowhere'].map((p) => usesEnvironment(menu, p))).toEqual([false, false, false]);
		expect(usesEnvironment(null, 'run')).toBe(false);
	});
});

describe('the title row’s actions and note', () => {
	it('sets them while the screen is open and clears them when it closes; does nothing outside a screen page', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [PageAction] });
		const page = TestBed.inject(PageAction);
		TestBed.runInInjectionContext(() => {
			usePageActions(() => [{ t: 'Go', run: () => undefined }]);
			usePageNote(() => 'read now');
			usePagePick(() => ({ label: 'Droplet', value: 'd1', options: [], set: () => undefined }));
		});
		TestBed.tick();
		expect(page.actions().map((a) => a.t)).toEqual(['Go']);
		expect(page.note()).toBe('read now');
		expect(page.pick()?.label).toBe('Droplet');
		TestBed.resetTestingModule();
		expect(page.actions()).toEqual([]);
		expect(page.note()).toBe('');
		expect(page.pick()).toBeNull();
		expect(() =>
			TestBed.runInInjectionContext(() => {
				usePageActions(() => []);
				usePageNote(() => '');
				usePagePick(() => null);
			}),
		).not.toThrow();
	});
});
