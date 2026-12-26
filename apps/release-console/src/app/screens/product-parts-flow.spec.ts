import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import {
	ProductFormPart,
	ProductJobPart,
	ProductJobsPart,
	ProductMonitorPart,
	ProductViewPart,
	productTone,
} from './product-parts';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { PageAction } from '../kit/page-action';

import type {
	ProductField,
	ProductFieldValue,
	ProductForm,
	ProductJob,
	ProductRow,
	ProductTable,
	Tone,
} from '@saha-textile/release-console-contracts';

/** The parts' members these tests use (protected on the components). */
interface Blocks {
	blocks: () => Array<{
		k: string;
		title?: string;
		chips?: Array<{ t: string; tone?: string; run?: () => void }>;
		items?: Array<{
			k: string;
			rows?: Array<{ id: string; sel?: boolean; cells: Array<{ pill?: string }> }>;
			open?: (r: { id: string }) => void;
		}>;
		buttons?: unknown[];
	}>;
}
interface Chart {
	name: string;
	colour: string;
	last: number | string;
	min: number | string;
	max: number | string;
	from: string;
	to: string;
}
interface Form {
	values: () => Record<string, ProductFieldValue | null>;
	confirming: { set(v: boolean): void; (): boolean };
	typed: { set(v: string): void };
	pin: { set(v: string): void };
	busy: () => boolean;
	error: () => string;
	job: () => ProductJob | null;
	set(key: string, v: ProductFieldValue): void;
	has(key: string, v: string): boolean;
	flip(key: string, v: string): void;
	send(): Promise<void>;
}

const job = (state: ProductJob['state'], id = 'job_1', steps: ProductJob['steps'] = []): ProductJob => ({
	id,
	screen: 'droplets',
	form: 'create',
	target: 'web-1',
	startedAt: '2026-11-24T04:00:00.000Z',
	finishedAt: null,
	state,
	message: '',
	productId: null,
	steps,
});
const field = (key: string, type: ProductField['type'], value: ProductFieldValue | null): ProductField => ({
	key,
	label: key,
	type,
	options: [],
	value,
	help: '',
	required: false,
	min: null,
	max: null,
	calendar: null,
	readOnly: false,
});
const FORM: ProductForm = {
	key: 'create',
	title: 'Create a droplet',
	submit: 'Create',
	fields: [
		field('name', 'text', 'web-1'),
		field('tags', 'multi', ['a']),
		field('token', 'secret', 'xyz'),
		field('size', 'select', null),
	],
	cost: null,
	notes: [],
	confirmName: null,
	danger: false,
	blocked: null,
};

let client: QueryClient;
function setUp(api: Record<string, unknown>, ids = true) {
	client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(client),
			{ provide: ConsoleApi, useValue: api },
			{
				provide: ConsoleContext,
				useValue: { projectId: () => (ids ? 'proj_1' : null), repoId: () => (ids ? 'shop' : null) },
			},
		],
	});
}

describe('the product view', () => {
	it('maps every tone to the kit’s, and draws figures, notes, the facts card and tables that open rows', () => {
		const tones: Tone[] = ['ok', 'red', 'amber', 'muted', 'cy', null];
		expect(tones.map(productTone)).toEqual(['g', 'r', 'a', 'c', 'c', 'c']);
		TestBed.resetTestingModule();
		TestBed.overrideComponent(ProductViewPart, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(ProductViewPart);
		const row = (id: string, tone: Tone): ProductRow => ({ id, name: id, cells: { a: `cell ${id}` }, tone });
		const table = (opens: boolean, rows: ProductRow[]): ProductTable => ({
			title: 'Things',
			columns: [
				{ key: 'a', label: 'A', mono: false },
				{ key: 'b', label: 'B', mono: true },
			],
			rows,
			empty: 'None yet.',
			opens,
		});
		fixture.componentRef.setInput('noun', 'Droplet');
		fixture.componentRef.setInput('selected', 'd1');
		fixture.componentRef.setInput('view', {
			head: { name: 'web-1', status: 'active', tone: 'ok' },
			stats: [{ label: 'Up', value: '4', sub: '' }],
			notes: [{ tone: 'amber', text: 'Careful' }],
			facts: [['Region', 'blr1', null]],
			tables: [table(true, [row('d1', 'ok'), row('', null)]), table(false, [])],
			links: [],
			actions: [],
		});
		fixture.detectChanges();
		const opened = vi.fn();
		fixture.componentInstance.open.subscribe(opened);
		const blocks = (fixture.componentInstance as unknown as Blocks).blocks();
		expect(blocks.map((b) => b.k)).toEqual(['stat', 'banner', 'card', 'card', 'card']);
		expect(blocks[2]).toMatchObject({ title: 'Droplet · web-1', chips: [{ t: 'active', tone: 'g' }] });
		const first = blocks[3]?.items?.[0];
		expect(first?.rows?.map((r) => [r.id, r.sel, r.cells[0]?.pill])).toEqual([
			['d1', true, 'g'],
			['row-1', false, undefined],
		]);
		first?.open?.({ id: 'd1' });
		first?.open?.({ id: 'row-1' });
		expect(opened).toHaveBeenCalledTimes(1);
		expect(blocks[4]?.items?.[0]?.open).toBeUndefined();
		fixture.componentRef.setInput('noun', '');
		fixture.componentRef.setInput('view', {
			head: { name: 'web-2', status: '', tone: null },
			stats: [],
			notes: [],
			facts: [],
			tables: [],
			links: [],
			actions: [],
		});
		const plain = (fixture.componentInstance as unknown as Blocks).blocks();
		expect(plain[0]).toMatchObject({ title: 'web-2', chips: [], items: [] });
		fixture.componentRef.setInput('view', {
			head: null,
			stats: [],
			notes: [],
			facts: [],
			tables: [],
			links: [],
			actions: [],
		});
		expect((fixture.componentInstance as unknown as Blocks).blocks()).toEqual([]);
		fixture.componentRef.setInput('view', {
			head: null,
			stats: [],
			notes: [],
			facts: [['k', 'v', null]],
			tables: [],
			links: [],
			actions: [],
		});
		expect((fixture.componentInstance as unknown as Blocks).blocks()[0]?.title).toBe('');
		// A heading without facts puts its status on the first table's card, as the frames draw it.
		fixture.componentRef.setInput('view', {
			head: { name: 'Due', status: '21 due', tone: 'amber' },
			stats: [],
			notes: [],
			facts: [],
			tables: [table(false, [])],
			links: [],
			actions: [],
		});
		expect((fixture.componentInstance as unknown as Blocks).blocks()).toMatchObject([
			{ k: 'card', title: 'Things · 0', chips: [{ t: '21 due', tone: 'a' }] },
		]);
		// The screen's buttons go at the end of the first card, or on a card of their own.
		const go = { t: 'Go', run: () => undefined };
		fixture.componentRef.setInput('buttons', [go]);
		expect((fixture.componentInstance as unknown as Blocks).blocks()[0]?.buttons).toEqual([go]);
		fixture.componentRef.setInput('noun', 'Droplet');
		fixture.componentRef.setInput('view', {
			head: null,
			stats: [],
			notes: [{ tone: 'amber', text: 'Careful' }],
			facts: [],
			tables: [],
			links: [],
			actions: [],
		});
		expect((fixture.componentInstance as unknown as Blocks).blocks()[1]).toMatchObject({
			k: 'card',
			title: 'Droplet',
			buttons: [go],
		});
	});
});

describe('the product monitor', () => {
	it('draws each measure with its colour, now, low and high, and a measure with no points', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [PageAction] });
		TestBed.overrideComponent(ProductMonitorPart, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(ProductMonitorPart);
		const series = Array.from({ length: 7 }, (_, i) => ({
			name: `m${i}`,
			unit: '%',
			points: [
				[1_700_000_000, 12.345],
				[1_700_000_060, 250.6],
			] as Array<[number, number]>,
		}));
		series.push({ name: 'empty', unit: '', points: [] });
		fixture.componentRef.setInput('monitor', { series, notes: [] });
		fixture.detectChanges();
		const charts = (fixture.componentInstance as unknown as { charts: () => Chart[] }).charts();
		expect(charts[0]).toMatchObject({ last: 251, min: 12.3, max: 251 });
		expect(charts[6]?.colour).toBe(charts[0]?.colour);
		expect(charts[0]?.from).not.toBe('');
		expect(charts[7]).toMatchObject({ last: '—', min: '—', max: '—', from: '', to: '' });
		const picked = vi.fn();
		fixture.componentInstance.pickRange.subscribe(picked);
		const blocks = (fixture.componentInstance as unknown as Blocks).blocks();
		// The range rides on the first chart's heading; the span is the title's small line.
		TestBed.tick();
		expect(TestBed.inject(PageAction).note()).toBe('Last 24h · read from the vendor now');
		expect(blocks[0]?.title).toBe('m0');
		expect(blocks[0]?.chips?.map((c) => c.tone)).toEqual(['m', 'c', 'm', 'm', undefined]);
		blocks[0]?.chips?.[2]?.run?.();
		expect(picked).toHaveBeenCalledWith('7d');
		fixture.componentRef.setInput('monitor', { series: [], notes: [{ text: 'Late' }] });
		const bare = (fixture.componentInstance as unknown as Blocks).blocks();
		expect(bare.map((b) => b.k)).toEqual(['card', 'banner']);
		expect(bare[0]?.title).toBe('Last 24h · read from the vendor now');
		expect(bare[0]?.chips?.length).toBe(4);
	});
});

describe('a followed change', () => {
	it('shows how far its steps have come, and nothing for a change without steps', () => {
		TestBed.resetTestingModule();
		TestBed.overrideComponent(ProductJobPart, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(ProductJobPart);
		const pct = () => (fixture.componentInstance as unknown as { pct: () => number }).pct();
		fixture.componentRef.setInput('job', job('running'));
		fixture.detectChanges();
		expect(pct()).toBe(0);
		fixture.componentRef.setInput(
			'job',
			job('running', 'job_1', [
				{ label: 'a', detail: '', state: 'done' },
				{ label: 'b', detail: '', state: 'running' },
			]),
		);
		expect(pct()).toBe(50);
		expect((fixture.componentInstance as unknown as { started: () => string }).started()).not.toBe('');
		const style = (st: string) =>
			(fixture.componentInstance as unknown as { stepStyle(s: string): string }).stepStyle(st);
		expect(style('done')).toBe('');
		expect(style('failed')).toContain('var(--r)');
		expect(style('running')).toContain('var(--c)');
		expect(style('queued')).toContain('var(--m)');
	});
});

describe('the changes sent from a screen', () => {
	it('reads them again every two seconds while one is running', async () => {
		const productJobs = vi.fn(async () => [job('running')]);
		setUp({ productJobs });
		TestBed.overrideComponent(ProductJobsPart, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(ProductJobsPart);
		fixture.componentRef.setInput('screen', 'droplets');
		fixture.detectChanges();
		await vi.waitFor(() => expect(productJobs.mock.calls.length).toBeGreaterThan(1), { timeout: 5000 });
		productJobs.mockResolvedValue([job('done')]);
		fixture.destroy();
	});
});

describe('a product form', () => {
	function make(api: Record<string, unknown>, ids = true, page = false) {
		setUp(api, ids);
		if (page) TestBed.configureTestingModule({ providers: [PageAction] });
		TestBed.overrideComponent(ProductFormPart, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(ProductFormPart);
		fixture.componentRef.setInput('screen', 'droplets');
		fixture.componentRef.setInput('form', FORM);
		fixture.detectChanges();
		const sent = vi.fn();
		fixture.componentInstance.sent.subscribe(sent);
		return { c: fixture.componentInstance as unknown as Form, fixture, sent };
	}

	it('waits for the start and the end a calendar’s field needs, inside its limits, before it can be sent', () => {
		const { c, fixture } = make({}, true, true);
		const off = () => {
			TestBed.tick();
			return TestBed.inject(PageAction).actions()[0]?.disabled;
		};
		const calendar = { today: '2026-12-26', first: '2026-12-26', last: null };
		const when = { ...field('when', 'times', null), required: true, calendar };
		fixture.componentRef.setInput('form', { ...FORM, fields: [when] });
		expect(off()).toBe(true);
		for (const [value, shut] of [
			[['2026-12-28T18:00'], true],
			[['2026-12-25T18:00', '2026-12-28T18:00'], true],
			[['2026-12-28T18:00', '2026-12-28T09:00'], true],
			[['2026-12-26T18:00', '2026-12-28T24:00'], false],
		] as const) {
			c.set('when', [...value]);
			expect(off()).toBe(shut);
		}
		fixture.componentRef.setInput('form', { ...FORM, fields: [{ ...when, required: false, calendar: null }] });
		expect(off()).toBe(false);
	});

	it('puts its button by the title on the screen, never in a dialog, and says what blocks it, costs and notes', () => {
		const { fixture } = make({}, true, true);
		const page = TestBed.inject(PageAction);
		TestBed.tick();
		expect((fixture.componentInstance as unknown as { notes: () => unknown[] }).notes()).toEqual([]);
		expect(page.actions().map((a) => [a.t, a.primary, a.tone])).toEqual([['Create', true, undefined]]);
		page.actions()[0]?.run();
		expect((fixture.componentInstance as unknown as Form).confirming()).toBe(true);
		fixture.componentRef.setInput('form', {
			...FORM,
			danger: true,
			blocked: 'Not yet',
			cost: '$4',
			notes: [{ tone: 'red', text: 'Gone for good' }, { text: 'Plain' }],
		});
		TestBed.tick();
		expect(page.actions()[0]).toMatchObject({ primary: false, tone: 'd', disabled: true });
		const notes = (
			fixture.componentInstance as unknown as { notes: () => Array<{ cls: string; t: string }> }
		).notes();
		expect(notes.map((n) => [n.cls, n.t])).toEqual([
			['t ta', 'Not yet'],
			['t ta', 'Costs money: $4'],
			['t tr', 'Gone for good'],
			['t m', 'Plain'],
		]);
		fixture.componentRef.setInput('inPage', false);
		TestBed.tick();
		expect(page.actions()).toEqual([]);
		const pick = (on: boolean) =>
			(fixture.componentInstance as unknown as { pickStyle(o: boolean): string }).pickStyle(on);
		expect(pick(true)).toContain('var(--c)');
		expect(pick(false)).toContain('var(--ln)');
	});

	it('ticks and unticks choices, and starts a list on a field that has none', () => {
		const { c } = make({});
		expect(c.has('tags', 'a')).toBe(true);
		expect(c.has('name', 'a')).toBe(false);
		c.flip('tags', 'b');
		c.flip('tags', 'a');
		expect(c.values()['tags']).toEqual(['b']);
		c.flip('name', 'x');
		expect(c.values()['name']).toEqual(['x']);
		c.set('size', 's-1');
		expect(c.values()['size']).toBe('s-1');
	});

	it('sends the values it has, forgets the secret, follows the change and reads the lists again once it ends', async () => {
		const running = job('running', 'job_2');
		const productJobs = vi.fn(async () => [job('running', 'job_0')]);
		const sendProductForm = vi.fn(async () => running);
		const { c, sent, fixture } = make({ productJobs, sendProductForm });
		client.setQueryData(['product-jobs', 'proj_1', 'shop', 'droplets'], [job('done', 'job_0'), running]);
		c.pin.set('123456');
		c.typed.set('web-1');
		c.confirming.set(true);
		await c.send();
		const values = (sendProductForm.mock.calls[0] as unknown[])[4] as { values: Record<string, unknown> };
		expect(values.values).toEqual({ name: 'web-1', tags: ['a'], token: 'xyz' });
		expect(c.values()['token']).toBe('');
		expect(c.confirming()).toBe(false);
		expect(sent).toHaveBeenCalledWith(running);
		const invalidate = vi.spyOn(client, 'invalidateQueries');
		productJobs.mockResolvedValue([job('done', 'job_2')]);
		await client.refetchQueries({ queryKey: ['product-jobs'] });
		fixture.detectChanges();
		await vi.waitFor(() => expect(c.job()?.state).toBe('done'));
		fixture.detectChanges();
		expect(invalidate).toHaveBeenCalled();
	});

	it('sends a form without secrets onto an empty list, and says why it was refused', async () => {
		const sendProductForm = vi.fn(async () => job('running', 'job_3'));
		const { c, fixture } = make({ productJobs: vi.fn(async () => []), sendProductForm }, false);
		fixture.componentRef.setInput('form', { ...FORM, fields: [field('name', 'text', 'web-2')] });
		fixture.detectChanges();
		await c.send();
		expect(c.values()).toEqual({ name: 'web-2' });
		sendProductForm.mockRejectedValueOnce(new Error('Wrong PIN'));
		await c.send();
		expect(c.error()).toBe('Wrong PIN');
		sendProductForm.mockRejectedValueOnce('down');
		await c.send();
		expect(c.error()).toBe('The console API did not answer.');
		expect(c.busy()).toBe(false);
	});
});
