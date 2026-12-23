import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { describe, expect, it, vi } from 'vitest';

import { CoverageFile, type CoverageJump, bandTone, jobChip } from './coverage-file';
import { ConsoleContext } from '../data/console-context';

import type { CoverageFileAnswer, VendorAnswer } from '@saha-textile/release-console-contracts';

const file = (over: Partial<CoverageFileAnswer> = {}): VendorAnswer<CoverageFileAnswer> => ({
	state: 'ok',
	readAt: '2026-11-24T03:00:00.000Z',
	data: {
		path: 'apps/admin/src/pick.ts',
		sha: 'abcdef12',
		counts: [3, 5, 1, 2, 1, 1, 3, 4],
		text: ['export function pick(a) {', "\tif (a) return 'x';", '\treturn null;', '}'],
		lines: [
			{ h: null, c: 'none', notes: [] },
			{
				h: 4,
				c: 'part',
				notes: [
					{ kind: 'branch', say: 'never false', code: 'a' },
					{ kind: 'statement', say: 'never ran: part of this line', code: null },
				],
			},
			{ h: 0, c: 'miss', notes: [] },
			{ h: 4, c: 'run', notes: [] },
		],
		gaps: [
			{ kind: 'part', from: 2, to: 2, say: 'never false', code: 'a' },
			{ kind: 'miss', from: 3, to: 3, say: 'never ran', code: 'return null;' },
			{ kind: 'function', from: 4, to: 4, say: 'never called', code: 'f()' },
		],
		specs: [
			{
				file: 'apps/admin/src/pick.spec.ts',
				tests: [
					{ name: 'pick > keeps', state: 'passed', ms: 3 },
					{ name: 'pick > sizes', state: 'failed', ms: 4 },
					{ name: 'pick > later', state: 'skipped', ms: 0 },
				],
			},
		],
		failures: [
			{
				file: 'apps/admin/src/pick.spec.ts',
				name: 'pick > sizes',
				error: {
					name: 'AssertionError',
					message: "expected 50 to be '50'",
					expected: '"50"',
					actual: '50',
					frames: [{ file: 'apps/admin/src/pick.ts', line: 2, column: 1 }],
				},
			},
			{
				file: 'apps/admin/src/other.spec.ts',
				name: 'other',
				error: { name: 'Error', message: 'boom', frames: [] },
			},
		],
		changed: [2],
		note: 'This copy had uncommitted changes when it was measured.',
		...over,
	},
});

function render(inputs: Record<string, unknown>) {
	TestBed.configureTestingModule({
		providers: [provideRouter([]), { provide: ConsoleContext, useValue: { projectId: () => 'p' } }],
	});
	const fixture = TestBed.createComponent(CoverageFile);
	for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
	fixture.detectChanges();
	const jumps: CoverageJump[] = [];
	fixture.componentInstance.goTo.subscribe((j) => jumps.push(j));
	const el = fixture.nativeElement as HTMLElement;
	return { fixture, el, c: fixture.componentInstance, jumps };
}

/** A kit chip's tone: its classes other than chipg. */
const tone = (x: Element | null | undefined) => [...(x?.classList ?? [])].filter((k) => k !== 'chipg').join(' ');
const figures = (el: HTMLElement) =>
	[...el.querySelectorAll('[data-figures] .chipg')].map((p) => p.textContent?.trim());

describe('the file at the side', () => {
	it('shows the four numbers, the gaps, the failures, the note and every line with its colour and words', () => {
		const { el } = render({ answer: file(), repository: 'Kaizer-Systems/saha-textile' });
		expect(el.querySelector('.card .ch')?.textContent).toContain('pick.ts');
		expect(figures(el)).toEqual([
			'● S 60.0%',
			'● B 50.0%',
			'● F 100%',
			'● L 75.0%',
			'● 3 gaps',
			'● 2 failed',
			'1 changed lines',
		]);
		expect([...el.querySelectorAll('[data-figures] .chipg')].map(tone)).toEqual([
			'r',
			'r',
			'g',
			'r',
			'a',
			'r',
			'c',
		]);
		expect(el.textContent).toContain('uncommitted changes');
		// the lines, as the kit log: never ran red, partly ran amber; each number and run count keeps its column
		const rows = [...el.querySelectorAll<HTMLElement>('.xlog [data-ln]')];
		expect(rows.map((r) => r.className)).toEqual(['', 'w', 'e', '']);
		expect(rows.map((r) => r.children[0]?.textContent)).toEqual(['1 ', '2 ', '3 ', '4 ']);
		expect(rows.map((r) => [r.children[1]?.textContent, r.children[1]?.className])).toEqual([
			['       ', 'lv-i'],
			['    4× ', 'lv-w'],
			['    0× ', 'lv-e'],
			['    4× ', 'k4'],
		]);
		const notes = el.querySelector('[data-notes="2"]') as HTMLElement;
		expect(notes.className).toBe('w');
		expect([...notes.querySelectorAll('span')].map((p) => [p.textContent?.trim(), p.className])).toEqual([
			['changed', 'k1'],
			['never false: a', 'lv-w'],
			['never ran: part of this line', 'lv-w'],
		]);
		expect(el.querySelector('[data-notes="3"]')).toBeNull();
		// the code keeps its colours, in the kit log's classes
		expect(el.querySelector('.xlog .k2')?.textContent).toBe('export');
		// where the gaps are: one heartbeat bar per line
		expect([...el.querySelectorAll('.xbeats i')].map((i) => i.className)).toEqual(['e', 'a', 'r', '']);
		expect(el.querySelector<HTMLAnchorElement>('a.btn')?.href).toBe(
			'https://github.com/Kaizer-Systems/saha-textile/blob/abcdef12/apps/admin/src/pick.ts',
		);
	});

	it('steps round the gaps, jumps to a pressed spot on the gap bars, and closes', () => {
		const { el, c, jumps, fixture } = render({ answer: file() });
		c.step(1);
		c.step(1);
		c.step(-1);
		c.step(-1);
		c.step(-1);
		expect(jumps.map((j) => j.line)).toEqual([2, 3, 2, 4, 3]);
		const strip = el.querySelector<HTMLButtonElement>('button.xbeats') as HTMLButtonElement;
		strip.getBoundingClientRect = () => ({ left: 100, width: 400 }) as DOMRect;
		strip.dispatchEvent(new MouseEvent('click', { clientX: 400, bubbles: true }));
		expect(jumps.at(-1)).toEqual({ path: 'apps/admin/src/pick.ts', line: 3, tab: 'lines' });
		strip.getBoundingClientRect = () => ({ left: 0, width: 0 }) as DOMRect;
		strip.dispatchEvent(new MouseEvent('click', { clientX: 10, bubbles: true }));
		expect(jumps).toHaveLength(6);
		const closed = vi.fn();
		c.closed.subscribe(closed);
		el.querySelector<HTMLButtonElement>('button[aria-label="Close the file"]')?.click();
		expect(closed).toHaveBeenCalled();
		// the tabs
		const tabs = vi.fn();
		c.tabChange.subscribe(tabs);
		const gapsTab = [...el.querySelectorAll<HTMLElement>('[role="tab"]')][1] as HTMLElement;
		expect(gapsTab.textContent?.replace(/\s+/g, ' ').trim()).toBe('Gaps 3');
		expect([...el.querySelectorAll<HTMLElement>('[role="tab"]')][2]?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
			'Tests 2 failed',
		);
		gapsTab.click();
		gapsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(tabs).toHaveBeenCalledWith('gaps');
		el.querySelector<HTMLButtonElement>('button[title="Next gap (n)"]')?.click();
		el.querySelector<HTMLButtonElement>('button[title="Previous gap (p)"]')?.click();
		expect(jumps).toHaveLength(8);
		fixture.detectChanges();
	});

	it('brings a line into view and lights its number, again for the same line', async () => {
		const { el, fixture } = render({ answer: file() });
		const lit = () => [...el.querySelectorAll('.xlog [data-ln] b.k1')].map((b) => b.textContent);
		expect(lit()).toEqual([]);
		fixture.componentRef.setInput('line', { n: 3 });
		fixture.detectChanges();
		await Promise.resolve();
		fixture.detectChanges();
		expect(lit()).toEqual(['3 ']);
		fixture.componentRef.setInput('line', { n: 2 });
		fixture.detectChanges();
		await Promise.resolve();
		fixture.detectChanges();
		expect(lit()).toEqual(['2 ']);
		fixture.componentInstance.show(40);
		fixture.detectChanges();
		expect(lit()).toEqual(['2 ']);
	});

	it('lists the gaps, each one a jump to its line', () => {
		const { el, jumps } = render({ answer: file(), tab: 'gaps' });
		const items = [...el.querySelectorAll<HTMLElement>('tbody tr[role="button"]')];
		expect(
			items.map((i) => [...i.children].map((x) => x.textContent?.replace(/\s+/g, ' ').trim()).join(' | ')),
		).toEqual([
			'● never false | a | line 2',
			'● never ran | return null; | line 3',
			'● never called | f() | line 4',
		]);
		expect(items.map((i) => tone(i.querySelector('.chipg')))).toEqual(['a', 'r', 'a']);
		items[1]?.click();
		items[2]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(jumps).toEqual([
			{ path: 'apps/admin/src/pick.ts', line: 3, tab: 'lines' },
			{ path: 'apps/admin/src/pick.ts', line: 4, tab: 'lines' },
		]);
	});

	it('shows each failure with expected and received and where it went, then the tests beside the file', () => {
		const { el, jumps } = render({ answer: file(), tab: 'tests' });
		expect(el.querySelector('.xlog .e')?.textContent?.trim()).toBe("expected 50 to be '50'");
		expect([...el.querySelectorAll('dl.xkv dd')].map((x) => [x.textContent?.trim(), x.className])).toEqual([
			['"50"', 'tg'],
			['50', 'tr'],
		]);
		el.querySelector<HTMLButtonElement>('button[data-frame]')?.click();
		expect(jumps).toEqual([{ path: 'apps/admin/src/pick.ts', line: 2, tab: 'lines' }]);
		expect(el.textContent).toContain('The report names no lines for this failure.');
		expect(el.textContent).toContain('apps/admin/src/pick.spec.ts · 3 tests');
		expect(
			[...el.querySelectorAll('tbody tr')].map((r) => [
				r.querySelector('b')?.textContent,
				tone(r.querySelector('.chipg')),
			]),
		).toEqual([
			['pick > keeps', 'g'],
			['pick > sizes', 'r'],
			['pick > later', 'm'],
		]);
	});

	it('runs a test file on this Mac with the PIN, and shows its output and any refusal', async () => {
		const { el, c, fixture } = render({ answer: file(), tab: 'tests' });
		const asked: { spec: string; pin: string }[] = [];
		c.runSpec.subscribe((r) => asked.push(r));
		const buttons = [...el.querySelectorAll<HTMLButtonElement>('button')].filter((b) =>
			b.textContent?.includes('on This Mac'),
		);
		expect(buttons.map((b) => b.textContent?.trim())).toEqual([
			'▶ Run pick.spec.ts on This Mac',
			'▶ Run other.spec.ts on This Mac',
		]);
		const pin = el.querySelector<HTMLInputElement>('.fld input[type="password"]') as HTMLInputElement;
		pin.value = '135790';
		buttons[0]?.click();
		expect(asked).toEqual([{ spec: 'apps/admin/src/pick.spec.ts', pin: '135790' }]);
		expect(pin.value).toBe('');
		const job = (status: string) => ({
			id: 'j1',
			kind: 'tests',
			label: 'Run apps/admin/src/pick.spec.ts',
			status,
			startedAt: '2026-11-24T03:00:00.000Z',
			finishedAt: null,
			exitCode: null,
			lines: [
				{ seq: 1, stream: 'out', text: '✓ pick > keeps' },
				{ seq: 2, stream: 'err', text: 'a warning' },
			],
		});
		const chip = () => {
			const x = el.querySelector('[data-job]') as HTMLElement;
			return [x.textContent?.trim(), tone(x)];
		};
		fixture.componentRef.setInput('job', job('running'));
		fixture.detectChanges();
		expect(el.textContent).toContain('Output · Run apps/admin/src/pick.spec.ts');
		expect(chip()).toEqual(['running', 'c']);
		expect(buttons[0]?.disabled).toBe(true);
		const out = el.querySelector('[data-output]') as HTMLElement;
		expect([...out.children].map((l) => [l.textContent, l.className])).toEqual([
			['✓ pick > keeps', ''],
			['a warning', 'w'],
		]);
		// the output follows its newest line
		Object.defineProperty(out, 'scrollHeight', { value: 480, configurable: true });
		fixture.componentRef.setInput('job', job('stopping'));
		fixture.detectChanges();
		await Promise.resolve();
		expect(out.scrollTop).toBe(480);
		expect(chip()).toEqual(['stopping', 'c']);
		fixture.componentRef.setInput('job', job('passed'));
		fixture.detectChanges();
		expect(chip()).toEqual(['● passed', 'g']);
		fixture.componentRef.setInput('job', job('failed'));
		fixture.componentRef.setInput('runMessage', 'Wrong PIN or password.');
		fixture.detectChanges();
		expect(chip()).toEqual(['● failed', 'r']);
		expect(el.querySelector('.fld .err')?.textContent).toBe('Wrong PIN or password.');
	});

	it('says when nothing sits beside a file, when a file has no gaps, and shows only one side of a failure', () => {
		const lone = render({
			answer: file({
				specs: [],
				failures: [
					{ file: 'a.spec.ts', name: 'a', error: { name: 'Error', message: 'x', actual: '1', frames: [] } },
				],
			}),
			tab: 'tests',
		});
		expect([...lone.el.querySelectorAll('dl.xkv dd')].map((x) => x.textContent?.trim())).toEqual(['—', '1']);
		expect(lone.el.textContent).not.toContain('No test file sits beside');
		TestBed.resetTestingModule();
		const empty = render({
			answer: file({ specs: [], failures: [], gaps: [], counts: null, changed: [], note: null }),
			tab: 'tests',
		});
		expect(empty.el.textContent).toContain('No test file sits beside this file');
		expect(figures(empty.el)).toEqual(['not measured', '● 0 gaps']);
		expect(empty.el.querySelector('.fld')).toBeNull();
		empty.c.step(1);
		expect(empty.jumps).toEqual([]);
		empty.fixture.componentRef.setInput('tab', 'gaps');
		empty.fixture.detectChanges();
		expect(empty.el.querySelector('tbody td[colspan="3"]')?.textContent?.trim()).toBe(
			'No gaps: every line, branch and function of this file ran.',
		);
		expect(empty.el.querySelector('a.btn')).toBeNull();
	});

	it('waits for its answer, and shows nothing of a file it could not read', () => {
		const { c, el } = render({ answer: { state: 'not-connected', message: 'No key.' } });
		expect(el.textContent).toContain('No key.');
		expect(c['rows']()).toEqual([]);
		expect(c['beats']()).toEqual([]);
		expect(c['shares']()).toEqual([]);
		expect(c['name']()).toBe('');
		expect(c['runnable']()).toEqual([]);
		const strip = {
			currentTarget: { getBoundingClientRect: () => ({ left: 0, width: 100 }) },
			clientX: 50,
		} as unknown as MouseEvent;
		c['stripAt'](strip);
		c.show(1);
		TestBed.resetTestingModule();
		const none = render({});
		expect(none.c['githubAt']()).toBeNull();
	});
});

describe('the kit pieces of the file', () => {
	it('gives each band and job state its kit tone', () => {
		expect([bandTone('ok'), bandTone('amber'), bandTone('red')]).toEqual(['g', 'a', 'r']);
		expect(['running', 'stopping', 'passed', 'failed', 'stopped'].map((s) => jobChip(s as never))).toEqual([
			{ t: 'running', tone: 'c' },
			{ t: 'stopping', tone: 'c' },
			{ t: '● passed', tone: 'g' },
			{ t: '● failed', tone: 'r' },
			{ t: '● stopped', tone: 'r' },
		]);
	});
});
