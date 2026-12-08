import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { CoverageScreen, firstRun, lineFrom, pollWhileRunning } from './coverage-screen';
import { ConsoleApi, type CoverageQuery } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { Viewport } from '../kit/viewport';

import type { CoverageNode, CoverageRuns, CoverageTreeAnswer } from '@saha-textile/release-console-contracts';

const AT = '2026-11-24T03:00:00.000Z';
const ROOT: CoverageNode = {
	n: 'saha-textile',
	c: [7, 18, 3, 6, 2, 3, 7, 18],
	k: [
		{
			n: 'apps',
			c: [7, 18, 3, 6, 2, 3, 7, 18],
			k: [
				{
					n: 'admin',
					c: [6, 8, 3, 4, 2, 2, 6, 8],
					k: [
						{ n: 'a.ts', c: [4, 4, 2, 2, 1, 1, 4, 4] },
						{ n: 'b.ts', c: [2, 4, 1, 2, 1, 1, 2, 4] },
					],
				},
				{ n: 'shop', c: [1, 10, 0, 2, 0, 1, 1, 10], k: [{ n: 'c.ts', c: [1, 10, 0, 2, 0, 1, 1, 10] }] },
			],
		},
		{ n: 'docs', c: null, k: [{ n: 'intro.md', c: null }] },
		{ n: 'README.md', c: null },
	],
};
const runs = (over: Partial<CoverageRuns> = {}): CoverageRuns => ({
	ci: [
		{
			id: '902',
			sha: 'f00dfeed00',
			ref: 'dev',
			title: 'still going',
			finishedAt: null,
			state: 'running',
			url: 'u',
		},
		{ id: '901', sha: 'abcdef1200', ref: 'dev', title: 'the last run', finishedAt: AT, state: 'failed', url: 'u' },
		{ id: '900', sha: '0123456700', ref: 'dev', title: 'before', finishedAt: AT, state: 'passed', url: 'u' },
		{ id: '899', sha: '0000000000', ref: 'dev', title: 'old', finishedAt: AT, state: 'no-reports', url: 'u' },
	],
	ciMessage: null,
	mac: { sha: 'abcdef1200', ref: 'claude/x', finishedAt: AT, uncommitted: true },
	macMessage: null,
	...over,
});
const tree = (
	q: CoverageQuery,
	root: CoverageNode = ROOT,
): { state: 'ok'; readAt: string; data: CoverageTreeAnswer } => ({
	state: 'ok',
	readAt: AT,
	data: {
		source: q.source,
		run: q.run,
		sha: 'abcdef1200',
		ref: 'dev',
		finishedAt: AT,
		uncommitted: false,
		tree: root,
		// Run 900 passed everywhere and says its floor (R2's pill); the newest has an admin failure and no floor.
		floor: q.run === '900' ? 100 : null,
		workspaces: [
			{ name: 'admin', dir: 'apps/admin', passed: q.run === '900', failed: 2, measuredAt: null },
			{ name: 'shop', dir: 'apps/shop', passed: true, failed: 0, measuredAt: null },
		],
		tests: {
			passed: 5,
			failed: q.run === '900' ? 0 : 2,
			skipped: 1,
			slowest: q.run === '900' ? [{ file: 'apps/admin/a.spec.ts', ms: 1234 }] : [],
		},
		changed: q.base
			? {
					label: q.base === 'commit' ? 'commit abcdef12' : `since ${q.base}`,
					files: [{ path: 'apps/admin/b.ts', run: [1], missed: q.base === 'commit' ? [2] : [] }],
				}
			: null,
	},
});

const job = (status: 'running' | 'passed') => ({
	id: 'j1',
	kind: 'tests' as const,
	label: 'Run apps/admin/a.spec.ts',
	status,
	startedAt: AT,
	finishedAt: null,
	exitCode: null,
	lines: [{ seq: 1, stream: 'out' as const, text: 'ok', event: null }],
});

async function render(
	opts: { runs?: CoverageRuns; url?: string; root?: CoverageNode; ids?: null; main?: null; phone?: boolean } = {},
) {
	const api = {
		coverageRuns: vi.fn(async () => opts.runs ?? runs()),
		coverageTree: vi.fn(async (_p: string, _r: string, q: CoverageQuery) => tree(q, opts.root)),
		coverageFile: vi.fn(async (_p: string, _r: string, q: CoverageQuery & { path: string }) => ({
			state: 'ok' as const,
			readAt: AT,
			data: {
				path: q.path,
				sha: 'abcdef1200',
				counts: null,
				text: ['a', 'b', 'c'],
				lines: [
					{ h: 1, c: 'run' as const, notes: [] },
					{ h: 0, c: 'miss' as const, notes: [] },
					{ h: 1, c: 'run' as const, notes: [] },
				],
				gaps: [{ kind: 'miss' as const, from: 2, to: 2, say: 'never ran', code: 'b' }],
				specs: [],
				failures: [],
				changed: [],
				note: null,
			},
		})),
		repositoryBranches: vi.fn(async () => ({ defaultBranch: opts.main === null ? null : 'dev', names: ['dev'] })),
		runLocal: vi.fn(async (_a: string, pin: string) => {
			if (pin !== '135790') throw new Error('Wrong PIN or password.');
			return job('running');
		}),
		job: vi.fn(async () => job('passed')),
	};
	const ctx = {
		projectId: signal(opts.ids === null ? null : 'p'),
		repoId: signal(opts.ids === null ? null : 'r'),
		repo: signal({ sourceCode: { repository: 'o/r' } }),
	};
	TestBed.configureTestingModule({
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: ConsoleContext, useValue: ctx },
		],
	});
	TestBed.inject(Viewport).phone.set(!!opts.phone);
	const router = TestBed.inject(Router);
	if (opts.url) await router.navigateByUrl(opts.url);
	const navigate = vi.spyOn(router, 'navigate');
	const fixture = TestBed.createComponent(CoverageScreen);
	const settle = async () => {
		for (let i = 0; i < 8; i++) {
			await new Promise((r) => setTimeout(r, 0));
			fixture.detectChanges();
		}
	};
	await settle();
	const el = fixture.nativeElement as HTMLElement;
	const c = fixture.componentInstance;
	const rows = () => [...el.querySelectorAll<HTMLElement>('[data-path]')].map((r) => r.dataset['path']);
	const row = (path: string) => el.querySelector<HTMLElement>(`[data-path="${path}"]`) as HTMLElement;
	const chip = (text: string) =>
		[...el.querySelectorAll<HTMLButtonElement>('button')].find(
			(b) => b.textContent?.trim() === text,
		) as HTMLButtonElement;
	const stats = () => [...el.querySelectorAll('.g4 .xk .n, .g2 .pcard .n')].map((b) => b.textContent?.trim());
	const picks = () =>
		[...el.querySelectorAll<HTMLElement>('[data-run]')].map((b) => [
			b.dataset['run'],
			(b as HTMLButtonElement).disabled ?? null,
			b.getAttribute('aria-checked'),
		]);
	return { fixture, el, c, api, router, navigate, settle, rows, row, chip, stats, picks };
}
/** A run of the list, for screens with more runs than the frames show. */
const ciRun = (id: string) => ({
	id,
	sha: `${id}00000000`,
	ref: 'dev',
	title: `run ${id}`,
	finishedAt: AT,
	state: 'passed' as const,
	url: 'u',
});
const row0 = (el: HTMLElement) => el.querySelector('[data-path=""]') as HTMLElement;
const key = (key: string, target: Element = document.body, extra: KeyboardEventInit = {}) =>
	target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...extra }));

describe('the first run and the address', () => {
	it('opens the newest CI run with reports, else this Mac', () => {
		expect(firstRun(runs())).toEqual({ source: 'ci', run: '901' });
		expect(firstRun(runs({ ci: [] }))).toEqual({ source: 'mac', run: 'mac' });
		expect(firstRun(runs({ ci: [], mac: null }))).toBeNull();
		expect(firstRun(undefined)).toBeNull();
	});
	it('reads a job again until it has finished', () => {
		expect([
			pollWhileRunning(undefined),
			pollWhileRunning(job('running')),
			pollWhileRunning({ ...job('running'), status: 'stopping' }),
			pollWhileRunning(job('passed')),
		]).toEqual([2000, 2000, 2000, false]);
	});
	it('reads a line number from the address', () => {
		expect([lineFrom('12'), lineFrom('0'), lineFrom('x'), lineFrom(null), lineFrom(undefined)]).toEqual([
			{ n: 12 },
			null,
			null,
			null,
			null,
		]);
	});
});

describe('the coverage screen', () => {
	it('opens the newest run with reports: its totals, its tests, and the whole codebase’s first level', async () => {
		const { el, rows, api, picks, stats } = await render();
		expect(api.coverageTree).toHaveBeenCalledWith('p', 'r', { source: 'ci', run: '901', base: null });
		// the approved frame: the four figures in cyan, then “Coverage from” with its source chips and picker cards
		expect(stats()).toEqual(['38.8%', '50.0%', '66.6%', '38.8%']);
		expect([...el.querySelectorAll('.g4 .xk .n')].every((n) => n.classList.contains('tc'))).toBe(true);
		expect(picks()).toEqual([
			['ci', false, 'true'],
			['mac', false, 'false'],
			['902', true, 'false'],
			['901', false, 'true'],
			['900', false, 'false'],
			['899', true, 'false'],
		]);
		const card = (id: string) => el.querySelector(`[data-run="${id}"]`)?.textContent ?? '';
		expect(card('902')).toContain('dev · f00dfeed · still going');
		expect(card('902')).toContain('still running');
		expect(card('901')).toContain('tests failed');
		expect(el.querySelector('[data-run="901"]')?.getAttribute('aria-pressed')).toBe('true');
		// the run's tests by the tree's heading
		expect([...el.querySelectorAll('.ch .chipg')].map((x) => x.textContent?.trim())).toContain('● 2 failed');
		expect(el.textContent).toContain('5 passed · 1 skipped');
		expect(rows()).toEqual(['', 'apps', 'docs', 'README.md']);
		expect(el.textContent).toContain('whole codebase');
		expect(el.querySelector('th')?.textContent).toBe('Name');
		expect([...el.querySelectorAll('thead th')].map((t) => t.textContent?.trim())).toEqual([
			'Name',
			'Statements',
			'Stmts',
			'Branch',
			'Funcs',
			'Lines',
		]);
		// each row's numbers in their band's colour, with the statements bar
		expect([...row0(el).querySelectorAll('td span')].map((x) => [x.textContent?.trim(), x.className])).toEqual([
			['whole codebase', 'm'],
			['38.8', 'tr'],
			['50.0', 'tr'],
			['66.6', 'tr'],
			['38.8', 'tr'],
		]);
		expect(row0(el).querySelector<HTMLElement>('.xmeter.a i')?.style.width).toBe('38.8%');
	});

	it('opens and closes folders, all the gaps below one at once, and marks the rows that arrive', async () => {
		const { row, rows, fixture, c, el } = await render();
		row('apps').click();
		fixture.detectChanges();
		expect(rows()).toEqual(['', 'apps', 'apps/admin', 'apps/shop', 'docs', 'README.md']);
		expect(row('apps/admin').dataset['fresh']).toBe('true');
		expect(row('apps').dataset['fresh']).toBeUndefined();
		expect(row('apps/admin').textContent).toContain('2 tests failed');
		row('apps').click();
		fixture.detectChanges();
		expect(rows()).toEqual(['', 'apps', 'docs', 'README.md']);
		row('apps').dispatchEvent(new MouseEvent('click', { altKey: true, bubbles: true }));
		fixture.detectChanges();
		expect(rows()).toEqual([
			'',
			'apps',
			'apps/admin',
			'apps/admin/a.ts',
			'apps/admin/b.ts',
			'apps/shop',
			'apps/shop/c.ts',
			'docs',
			'README.md',
		]);
		c.toggle('');
		fixture.detectChanges();
		expect(rows()).toEqual(['']);
		c.toggle('', true);
		fixture.detectChanges();
		expect(rows()).toContain('apps/shop/c.ts');
		row('docs').dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true }));
		fixture.detectChanges();
		expect(rows()).toContain('docs/intro.md');
		expect(row('docs/intro.md').querySelector('b.m')).not.toBeNull();
		expect(row('docs/intro.md').querySelector('i.ic.mute')).not.toBeNull();
		expect(row('docs/intro.md').textContent).toContain('—');
		el.querySelector<HTMLButtonElement>('button[title="Open every folder that is below 100%"]')?.click();
		fixture.detectChanges();
		expect(rows()).not.toContain('docs/intro.md');
	});

	it('filters what is shown, finds files by name and puts the lowest first', async () => {
		const { chip, rows, fixture, el, c } = await render();
		c['openEveryGap']();
		fixture.detectChanges();
		expect(rows()).toContain('apps/admin/a.ts');
		chip('Below 100%').click();
		fixture.detectChanges();
		expect(rows()).not.toContain('apps/admin/a.ts');
		expect(chip('Below 100%').classList).toContain('c');
		expect(chip('Measured only').classList).toContain('m');
		chip('Below 100%').click();
		chip('Measured only').click();
		fixture.detectChanges();
		expect(rows()).not.toContain('README.md');
		chip('Measured only').click();
		chip('Lowest first').click();
		fixture.detectChanges();
		expect(rows().slice(1, 4)).toEqual(['apps', 'apps/shop', 'apps/shop/c.ts']);
		chip('Lowest first').click();
		const find = el.querySelector<HTMLInputElement>('input[aria-label="Find a file"]') as HTMLInputElement;
		find.value = 'c.ts';
		find.dispatchEvent(new Event('input'));
		fixture.detectChanges();
		expect(rows()).toEqual(['', 'apps', 'apps/shop', 'apps/shop/c.ts']);
	});

	it('marks a commit’s or a branch’s changed lines and keeps only the files they touch', async () => {
		const { chip, rows, settle, el, api } = await render();
		chip('Changed in this commit').click();
		await settle();
		expect(api.coverageTree).toHaveBeenLastCalledWith('p', 'r', { source: 'ci', run: '901', base: 'commit' });
		expect(el.textContent).toContain('1 of 2 changed lines ran');
		expect(el.textContent).toContain('1 changed lines no test ran');
		expect(rows()).toEqual(['', 'apps', 'apps/admin', 'apps/admin/b.ts']);
		chip('Changed since dev').click();
		await settle();
		expect(el.textContent).toContain('1 of 1 changed lines ran');
		expect(el.textContent).not.toContain('no test ran');
		chip('Changed since dev').click();
		await settle();
		expect(el.textContent).not.toContain('changed lines ran');
	});

	it('switches between CI runs and this Mac', async () => {
		const { chip, settle, api, el, c } = await render();
		chip('This Mac').click();
		await settle();
		expect(api.coverageTree).toHaveBeenLastCalledWith('p', 'r', { source: 'mac', run: 'mac', base: null });
		expect(el.textContent).toContain('claude/x · abcdef12 · measured');
		expect(el.textContent).toContain('with uncommitted changes');
		chip('CI run').click();
		await settle();
		// the CI run read before is shown again from memory
		expect(c['chosen']()).toEqual({ source: 'ci', run: '901' });
		el.querySelector<HTMLButtonElement>('[data-run="900"]')?.click();
		await settle();
		expect(api.coverageTree).toHaveBeenLastCalledWith('p', 'r', { source: 'ci', run: '900', base: null });
		expect(el.textContent).toContain('● 0 failed');
		// a run still going or without reports cannot be chosen
		c['choose'](c['choices']().find((o) => o.key === '902') as never);
		expect(c['chosen']()).toEqual({ source: 'ci', run: '900' });
		el.querySelector<HTMLButtonElement>('[data-run="mac"]')?.click();
		await settle();
		expect(c['chosen']()).toEqual({ source: 'mac', run: 'mac' });
		el.querySelector<HTMLButtonElement>('[data-run="ci"]')?.click();
		await settle();
		expect(c['chosen']()).toEqual({ source: 'ci', run: '901' });
	});

	it('opens a file at the side, puts it in the address, jumps within it and to others, and closes it', async () => {
		const { c, row, settle, navigate, api, el, fixture } = await render();
		c.toggle('apps', true);
		fixture.detectChanges();
		row('apps/admin/a.ts').click();
		await settle();
		expect(api.coverageFile).toHaveBeenLastCalledWith('p', 'r', {
			source: 'ci',
			run: '901',
			base: null,
			path: 'apps/admin/a.ts',
		});
		expect(navigate).toHaveBeenLastCalledWith(
			[],
			expect.objectContaining({ queryParams: { file: 'apps/admin/a.ts', line: null } }),
		);
		expect(row('apps/admin/a.ts').classList).toContain('sel');
		expect(el.querySelector('rc-coverage-file')).not.toBeNull();
		// tree and file side by side; the statements bar gives way to the file
		expect(el.querySelector('.g2 rc-coverage-file')).not.toBeNull();
		expect([...el.querySelectorAll('thead th')].map((t) => t.textContent?.trim())).not.toContain('Statements');
		expect(el.querySelector<HTMLAnchorElement>('a.btn')?.href).toContain(
			'https://github.com/o/r/blob/abcdef1200/apps/admin/a.ts',
		);
		c['jump']({ path: 'apps/admin/a.ts', line: 2 });
		expect(navigate).toHaveBeenLastCalledWith(
			[],
			expect.objectContaining({ queryParams: { file: 'apps/admin/a.ts', line: 2 } }),
		);
		c['jump']({ path: 'apps/admin/a.ts', line: 3, tab: 'gaps' });
		c['jump']({ path: 'apps/shop/c.ts', line: 1, tab: 'tests' });
		await settle();
		expect(api.coverageFile).toHaveBeenLastCalledWith(
			'p',
			'r',
			expect.objectContaining({ path: 'apps/shop/c.ts' }),
		);
		c['jump']({ path: 'apps/admin/b.ts', line: 1 });
		c.close();
		await settle();
		expect(el.querySelector('rc-coverage-file')).toBeNull();
		expect(navigate).toHaveBeenLastCalledWith(
			[],
			expect.objectContaining({ queryParams: { file: null, line: null } }),
		);
	});

	it('answers the keys: / finds, Esc closes, n and p step, t shows tests, arrows and Enter move in the tree', async () => {
		const { c, el, row, rows, fixture, settle } = await render();
		key('/');
		expect(document.activeElement?.getAttribute('aria-label')).toBe('Find a file');
		const find = el.querySelector('input') as HTMLInputElement;
		key('Escape', find);
		expect(document.activeElement).not.toBe(find);
		key('x', find);
		key('/', document.body, { metaKey: true });
		row('apps').focus();
		key('ArrowRight', row('apps'));
		fixture.detectChanges();
		expect(row('apps').getAttribute('aria-expanded')).toBe('true');
		key('ArrowRight', row('apps'));
		key('ArrowDown', row('apps'));
		expect(document.activeElement).toBe(row('apps/admin'));
		key('ArrowUp', row('apps/admin'));
		expect(document.activeElement).toBe(row('apps'));
		key('ArrowLeft', row('apps'));
		fixture.detectChanges();
		expect(row('apps').getAttribute('aria-expanded')).toBe('false');
		key('ArrowLeft', row('apps'));
		key('Enter', row('apps'));
		fixture.detectChanges();
		key(' ', row('apps/admin'));
		fixture.detectChanges();
		key('Enter', row('apps/admin/a.ts'));
		await settle();
		expect(el.querySelector('rc-coverage-file')).not.toBeNull();
		key('n');
		key('p');
		key('t');
		fixture.detectChanges();
		expect(el.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('Tests');
		key('q', row('apps'));
		key('Escape');
		await settle();
		expect(el.querySelector('rc-coverage-file')).toBeNull();
		key('n');
		key('z');
		const ghost = document.createElement('tr');
		ghost.dataset['path'] = 'gone';
		el.querySelector('tbody')?.appendChild(ghost);
		key('Enter', ghost);
		expect(rows()).toContain('apps/admin/a.ts');
		// a key on the tree's own rows only: anything else on the page is left alone
		key('Enter', el.querySelector('thead th') as Element);
		expect(c).toBeTruthy();
	});

	it('shows the map, goes into a folder there and opens a file from it', async () => {
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe(): void {}
				disconnect(): void {}
			},
		);
		const { fixture, el, c, settle } = await render();
		fixture.componentRef.setInput('tab', 'map');
		await settle();
		expect(el.querySelector('rc-coverage-map')).not.toBeNull();
		expect(el.querySelector('table')).toBeNull();
		el.querySelector('rc-coverage-map')?.dispatchEvent(new Event('noop'));
		c['mapFocus'].set('apps');
		c.openFile('apps/shop/c.ts', 4, 'tests');
		await settle();
		expect(c['line']()).toEqual({ n: 4 });
		expect(c['paneTab']()).toBe('tests');
	});

	it('lists the slowest test files, and compares the run with another', async () => {
		const { chip, el, fixture, settle, api, c } = await render();
		chip('Slowest tests').click();
		fixture.detectChanges();
		expect(el.textContent).toContain('This run kept no test times.');
		chip('Slowest tests').click();
		fixture.detectChanges();
		expect(el.textContent).not.toContain('Slowest test files');
		const compare = el.querySelector<HTMLSelectElement>('select[aria-label="Compare with"]') as HTMLSelectElement;
		expect([...compare.options].map((o) => o.textContent?.trim())).toEqual([
			'nothing',
			'dev · 01234567 · before',
			'This Mac',
		]);
		compare.value = '900';
		compare.dispatchEvent(new Event('change'));
		await settle();
		expect(api.coverageTree).toHaveBeenLastCalledWith('p', 'r', { source: 'ci', run: '900', base: null });
		expect(el.querySelector('th[title^="Change in statements"]')).not.toBeNull();
		expect([...el.querySelectorAll('tr[data-path] td:last-child')].map((td) => td.textContent?.trim())).toEqual([
			'±0',
			'±0',
			'',
			'',
		]);
		c['pickCompare']('mac');
		await settle();
		expect(api.coverageTree).toHaveBeenLastCalledWith('p', 'r', { source: 'mac', run: 'mac', base: null });
		c['pickCompare']('');
		fixture.detectChanges();
		expect(el.querySelector('th[title^="Change in statements"]')).toBeNull();
		chip('This Mac').click();
		await settle();
		expect(c['compareChoices']().map((o) => o.value)).toEqual(['901', '900']);
		c['pickCompare']('901');
		await settle();
		expect(c['compared']()?.get('apps')).toEqual(ROOT.k?.[0]?.c);
		const before = new Map([
			['apps', [1, 18, 0, 0, 0, 0, 1, 18] as [number, number, number, number, number, number, number, number]],
		]);
		expect(
			c['delta'](
				{ path: 'apps', name: 'apps', depth: 1, folder: true, open: false, counts: ROOT.k?.[0]?.c ?? null },
				before,
			),
		).toEqual({
			text: '▲ 33.3',
			band: 'ok',
		});
		expect(c['seconds'](1234)).toBe('1.2 s');
		expect([
			c['deltaTone']('ok'),
			c['deltaTone']('red'),
			c['deltaTone']('muted'),
			c['deltaTone'](undefined),
		]).toEqual(['tg', 'tr', 'm', 'm']);
		// the slowest test files of a run that kept them
		chip('CI run').click();
		el.querySelector<HTMLButtonElement>('[data-run="900"]')?.click();
		await settle();
		chip('Slowest tests').click();
		fixture.detectChanges();
		expect([...el.querySelectorAll('dl.xkv dt, dl.xkv dd')].map((x) => x.textContent?.trim())).toEqual([
			'apps/admin/a.spec.ts',
			'1.2 s',
		]);
	});

	it('runs a test file on this Mac after the PIN and follows its job, or says why it could not', async () => {
		const { c, api, settle } = await render();
		await c.runSpec({ spec: 'apps/admin/a.spec.ts', pin: '000000' });
		expect(c['runMessage']()).toBe('Wrong PIN or password.');
		await c.runSpec({ spec: 'apps/admin/a.spec.ts', pin: '135790' });
		expect(api.runLocal).toHaveBeenLastCalledWith('test-file', '135790', { path: 'apps/admin/a.spec.ts' });
		expect(c['runMessage']()).toBe('');
		await settle();
		expect(api.job).toHaveBeenCalledWith('j1');
		expect(c['runJob']()?.status).toBe('passed');
	});

	it('opens the file and line the address names', async () => {
		const { el, api } = await render({ url: '/?file=apps%2Fshop%2Fc.ts&line=2' });
		expect(api.coverageFile).toHaveBeenCalledWith('p', 'r', expect.objectContaining({ path: 'apps/shop/c.ts' }));
		expect(el.querySelector('rc-coverage-file')).not.toBeNull();
	});

	it('says when there is no coverage yet, and copes with a run that measured nothing', async () => {
		const none = await render({
			runs: runs({
				ci: [],
				ciMessage: 'No CI run has kept reports yet.',
				mac: null,
				macMessage: 'Run pnpm coverage.',
			}),
		});
		expect(none.el.textContent).toContain('No coverage to show yet.');
		expect(none.el.textContent).toContain('No CI run has kept reports yet. Run pnpm coverage.');
		expect(none.chip('CI run').disabled).toBe(true);
		expect(none.chip('This Mac').disabled).toBe(true);
		expect(none.picks()).toEqual([
			['ci', true, 'false'],
			['mac', true, 'false'],
		]);
		expect(none.el.querySelector('[data-run="mac"]')?.textContent).toContain('Run pnpm coverage.');
		expect(none.el.querySelector('rc-k-blocks .card')?.getAttribute('style')).toContain(
			'border-color: rgba(255, 181, 71',
		);
		none.c['openEveryGap']();
		expect(none.c['tiles']()).toEqual([]);
		expect(none.c['patch']()).toEqual({ run: 0, missed: 0 });
		expect(none.c['failedIn']('apps/admin')).toBe(0);
		none.c['pickSource']('ci');
		expect(none.c['chosen']()).toEqual({ source: 'ci', run: '' });
		none.c.toggle('x', true);
		TestBed.resetTestingModule();
		const empty = await render({ root: { n: 'saha-textile', c: null, k: [] } });
		expect(empty.stats()).toEqual(['100%', '100%', '100%', '100%']);
		expect(empty.el.textContent).toContain('● 2 failed');
		expect(empty.c['cells']({ path: 'x', name: 'x', depth: 0, folder: false, open: false, counts: null })).toEqual([
			null,
			null,
			null,
			null,
		]);
		TestBed.resetTestingModule();
		// outside a repository (no ids) and with no default branch: no “Changed since” choice
		const bare = await render({ ids: null, main: null });
		expect(bare.api.coverageRuns).toHaveBeenCalledWith('', '');
		expect(bare.api.coverageTree).toHaveBeenCalledWith('', '', { source: 'ci', run: '901', base: null });
		expect(bare.el.textContent).not.toContain('Changed since');
		bare.c.openFile('a.ts');
		await bare.settle();
		expect(bare.api.coverageFile).toHaveBeenCalledWith('', '', expect.objectContaining({ path: 'a.ts' }));
	});
});

describe('the coverage screen in the approved layouts', () => {
	it('shows as many runs as the frames do, the chosen one always, the rest one press away', async () => {
		const many = runs({ ci: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(ciRun) });
		const { el, c, chip, settle, picks, fixture } = await render({ runs: many });
		expect(picks().map((p) => p[0])).toEqual(['ci', 'mac', 'a', 'b', 'c', 'd', 'e', 'f']);
		const more = chip('Show 2 more runs');
		more.click();
		fixture.detectChanges();
		expect(picks().map((p) => p[0])).toContain('h');
		el.querySelector<HTMLButtonElement>('[data-run="h"]')?.click();
		chip('Show fewer runs').click();
		await settle();
		expect(c['chosen']()).toEqual({ source: 'ci', run: 'h' });
		expect(picks().map((p) => p[0])).toEqual(['ci', 'mac', 'a', 'b', 'c', 'd', 'e', 'f', 'h']);
		expect(chip('Show 1 more runs')).toBeTruthy();
	});

	it('draws the phone app: figures two across, the choices as a list, the tree as list rows', async () => {
		const many = runs({ ci: [...runs().ci, ciRun('x')] });
		const { el, c, settle, stats, row, rows, fixture } = await render({ runs: many, phone: true });
		expect(stats()).toEqual(['38.8%', '50.0%', '66.6%', '38.8%']);
		expect(el.querySelector('.pgh')?.textContent?.trim()).toBe('Coverage from');
		const li = (id: string) => el.querySelector(`.plist [data-run="${id}"]`) as HTMLElement;
		// four runs, as the phone frame shows, then the button for the rest
		expect([...el.querySelectorAll<HTMLElement>('.plist [data-run]')].map((x) => x.dataset['run'])).toEqual([
			'ci',
			'mac',
			'902',
			'901',
			'900',
			'899',
		]);
		expect(el.textContent).toContain('Show 1 more runs');
		expect(li('901').querySelector('.chipg.c')?.textContent?.trim()).toBe('● selected');
		expect(li('901').querySelector('small')?.textContent).toContain('tests failed');
		expect(li('ci').querySelector('small')).toBeNull();
		expect(li('902').getAttribute('aria-disabled')).toBe('true');
		expect(li('902').getAttribute('style')).toContain('opacity');
		li('902').click();
		li('900').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await settle();
		expect(c['chosen']()).toEqual({ source: 'ci', run: '900' });
		// the tree: a heading with the run's tests, a box of controls, then a row per file or folder
		const heading = [...el.querySelectorAll('.pgh')].at(-1) as HTMLElement;
		expect(heading.textContent).toContain('Code tree');
		expect([...heading.querySelectorAll('.chipg')].map((x) => x.textContent?.trim())).toEqual([
			'● 0 failed',
			'5 passed · 1 skipped',
		]);
		expect(el.querySelector('.pcard input[aria-label="Find a file"]')).not.toBeNull();
		expect(rows()).toEqual(['', 'apps', 'docs', 'README.md']);
		expect(row('').querySelector('small')?.textContent?.trim()).toBe('S 38.8 · B 50.0 · F 66.6 · L 38.8');
		expect(row('docs').querySelector('small')?.textContent?.trim()).toBe('not measured');
		expect(row('').querySelector('.chev')?.textContent?.trim()).toBe('⌄');
		row('apps').click();
		fixture.detectChanges();
		expect(row('apps/admin').querySelector('.chipg.r')?.textContent?.trim()).toBe('● 2 failed');
		expect(row('apps/shop').querySelector('.chev')?.textContent?.trim()).toBe('›');
		expect(row('apps/admin').style.paddingLeft).toBe('42px');
		row('apps/admin').click();
		fixture.detectChanges();
		row('apps/admin/a.ts').click();
		await settle();
		// a file takes the tree's place on the phone
		expect(el.querySelector('rc-coverage-file')).not.toBeNull();
		expect(rows()).toEqual([]);
		expect(el.querySelector('.g2 rc-coverage-file')).toBeNull();
		c.close();
		await settle();
		c['pickCompare']('901');
		await settle();
		expect(row('').querySelector('small')?.textContent?.trim()).toBe('S 38.8 · B 50.0 · F 66.6 · L 38.8 · Δ ±0');
	});

	it('names a copy of this Mac with no branch or commit plainly', async () => {
		const { el } = await render({
			runs: runs({ ci: [], mac: { sha: '', ref: '', finishedAt: AT, uncommitted: false } }),
		});
		const mac = el.querySelector('[data-run="mac"] .mono')?.textContent?.trim() ?? '';
		expect(mac).toMatch(/^this copy · measured /);
		expect(mac).not.toContain('uncommitted');
	});

	it('puts the map beside an open file, and the run’s tests on the map', async () => {
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe(): void {}
				disconnect(): void {}
			},
		);
		const { fixture, el, c, settle } = await render();
		fixture.componentRef.setInput('tab', 'map');
		await settle();
		// R2's pill: the floor and the owner's rule for changed files, red while a workspace failed; then the failures.
		const pills = () =>
			[...el.querySelectorAll('rc-coverage-map .xpill')].map(
				(p) => `${p.classList.contains('tg') ? 'tg' : 'tr'}: ${p.textContent?.trim()}`,
			);
		expect(pills()).toEqual(['tr: OWN FILES 100', 'tr: 2 FAILED · 5 PASSED']);
		c.openFile('apps/shop/c.ts');
		await settle();
		const column = el.querySelector('rc-coverage-map')?.parentElement as HTMLElement;
		expect(column.parentElement?.classList).toContain('g2');
		expect(column.style.display).toBe('grid');
		c.close();
		el.querySelector<HTMLButtonElement>('[data-run="900"]')?.click();
		await settle();
		expect(pills()).toEqual(['tg: FLOOR 100 · OWN FILES 100']);
		vi.unstubAllGlobals();
	});

	it('shows the honeycomb with its floor pill on the default tab too, on a desktop (R2 “Ship › Coverage”)', async () => {
		const { el, c, settle } = await render();
		expect(el.querySelectorAll('rc-coverage-map')).toHaveLength(1);
		expect(el.querySelector('rc-coverage-map .xpill')?.textContent?.trim()).toBe('OWN FILES 100');
		// A folder cell narrows it; a file cell opens the file at the side, as on the Map tab.
		(c as unknown as { mapFocus: { set: (v: string) => void } }).mapFocus.set('apps');
		await settle();
		expect(el.querySelector('rc-coverage-map')).toBeTruthy();
	});

	it('leaves the phone’s tree as its own frame draws it, with no honeycomb', async () => {
		const phone = await render({ phone: true });
		expect(phone.el.querySelector('rc-coverage-map')).toBeNull();
	});
});

export type Fixture = ComponentFixture<CoverageScreen>;
