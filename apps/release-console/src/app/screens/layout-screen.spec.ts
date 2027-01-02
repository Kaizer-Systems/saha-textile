import { type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LayoutAccept, LayoutCheck, LayoutMove, LayoutMoveTo } from './layout-dialogs';
import { acceptedLayout, type PartChip } from './layout-model';
import { PhoneTop } from './layout-phone-top';
import { LayoutScreen, shortWhen, stepTime } from './layout-screen';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { PageAction } from '../kit/page-action';
import { Viewport } from '../kit/viewport';

import type { TitleButton } from './screen-page';
import type {
	LayoutWatch,
	LayoutFile,
	LayoutFinding,
	LayoutMoveRun,
	LayoutPlan,
	LayoutPlanAnswer,
	LayoutView,
} from '@saha-textile/release-console-contracts';

/** The screen's members these tests use (protected on the component). */
interface Screen {
	draft: WritableSignal<LayoutPlanAnswer | null>;
	said: () => { tone: string; t: string; url: string | null } | null;
	refused: () => string | null;
	accepting: WritableSignal<boolean>;
	moving: WritableSignal<{ server: string; part: string | null } | null>;
	movingTo: WritableSignal<{ part: string; server: string } | null>;
	check: () => { title: string; run: (pin: string) => Promise<unknown>; cloud?: unknown } | null;
	canSave: () => boolean;
	changes: () => string[];
	checksChip: () => { t: string; tone: string };
	moveChip: () => string;
	serverChoices: () => { name: string; sub: string }[];
	targetsOf: (part: string) => { name: string; sub: string; off: string | null }[];
	refusalOf: (part: string, to: string) => string | null;
	startMove: (part: string, to: string, when: 'now' | 'quiet', pin: string) => Promise<void>;
	acceptAndSave: (layout: LayoutFile, pin: string) => Promise<void>;
	runCheck: (pin: string) => Promise<void>;
	partsOn(server: string): string[];
	wordsOf(key: string, part: string, from: string, to: string): string;
	timeOf(state: string, at: string | null): string;
	during: () => { words: string; alert: boolean };
	openUndoWatch(): void;
	watching: () => unknown;
	macOnly: () => string | null;
	ripe(at: string): boolean;
	removable(at: string): string;
	openLink(url: string): void;
	createServer(): void;
	tap(chip: PartChip, server: string): void;
	openMove(server: string): void;
	dragStart(event: DragEvent, part: string, from?: string): void;
	drop(event: DragEvent, server: string): void;
	place(part: string, server: string, from?: string): Promise<void>;
	startSave(): void;
	openStop(): void;
	openCopy(part: string, remove: boolean): void;
	planOnly(): Promise<void>;
	note: () => string;
	stats: () => unknown[];
	cards: () => unknown[];
	progress: () => unknown;
	checks: () => unknown[];
	links: () => unknown[];
	firewalls: () => unknown[];
	moveCount: () => number;
}

type ServerPlan = LayoutPlan['servers'][number];
const S = (name: string, parts: string[], more: Partial<ServerPlan> = {}): ServerPlan =>
	({
		name,
		region: 'blr1',
		size: 's-2vcpu-4gb',
		volume: null,
		parts,
		edge: false,
		link: true,
		leaving: false,
		forwards: [],
		services: [],
		outbound: [],
		inbound: [],
		aliases: {},
		certificate: [],
		secrets: [],
		images: [],
		env: {},
		dataVolume: null,
		...more,
	}) as ServerPlan;
const file = (servers: Record<string, string[]>): LayoutFile =>
	({
		version: 1,
		environment: 'production',
		servers: Object.fromEntries(
			Object.entries(servers).map(([n, parts]) => [n, { region: 'blr1', size: 's-2vcpu-4gb', parts }]),
		),
		copies: { api: 2, shop: 2 },
		accepted: [],
	}) as LayoutFile;
const finding = (check: string, wording: string, level: 'stop' | 'warn' = 'warn'): LayoutFinding =>
	({ check, level, wording, why: 'Rebuilding the server would lose its data.', accepted: null }) as LayoutFinding;
const LIVE = file({ 'web-1': ['shop', 'admin'], 'app-1': ['api', 'worker'], 'db-1': ['mongo', 'redis', 'search'] });
const DRAFT = file({
	'web-1': ['shop', 'admin'],
	'app-1': ['api', 'worker'],
	'db-1': ['mongo', 'redis'],
	'db-2': ['search'],
});
const plan = (findings: LayoutFinding[] = [], servers?: ServerPlan[]): LayoutPlan =>
	({
		environment: 'production',
		source: 'file',
		multi: true,
		servers: servers ?? [
			S('web-1', ['shop', 'admin'], {
				edge: true,
				outbound: [{ part: 'api', server: 'app-1', port: 4000, names: [] }],
			}),
			S('app-1', ['api', 'worker'], {
				edge: true,
				outbound: [{ part: 'search', server: 'db-2', port: 7700, names: [] }],
			}),
			S('db-1', ['mongo', 'redis']),
			S('db-2', ['search'], { inbound: [{ part: 'search', port: 7700, from: ['app-1'] }] }),
		],
		waves: [],
		changes: [],
		dns: [],
		findings,
		notes: [],
		verdict: 'go',
		searchKeyUid: null,
		moving: null,
	}) as LayoutPlan;
const answer = (over: Partial<LayoutPlanAnswer> = {}): LayoutPlanAnswer => ({
	environment: 'production',
	source: 'file',
	committed: DRAFT,
	layout: DRAFT,
	problems: [],
	previous: LIVE,
	plan: plan(),
	firewall: [
		{ server: 'db-2', name: 'n', tag: 't', inbound: [{ port: 7700, from: { servers: ['app-1'], tags: [] } }] },
	],
	text: 'version: 1\n',
	...over,
});
const steps = (at: number) =>
	(['check', 'backup', 'copy', 'verify', 'switch', 'watch', 'keep'] as const).map((key, i) => ({
		key,
		state: (i < at ? 'done' : i === at ? 'now' : 'todo') as 'done' | 'now' | 'todo',
		words: i === 0 ? 'Check: db-2 answers, has room, and runs the same version. redis moves db-1 → db-2.' : '',
		at: i <= at ? '2026-12-07T02:14:00Z' : null,
	}));
const run = (over: Partial<LayoutMoveRun> = {}): LayoutMoveRun => ({
	id: 9,
	url: 'https://github.test/run/9',
	action: 'move',
	part: 'redis',
	status: 'in_progress',
	conclusion: null,
	createdAt: '2026-12-07T02:14:00Z',
	waiting: true,
	from: 'db-1',
	to: 'db-2',
	steps: steps(2),
	failure: null,
	putBack: null,
	...over,
});
const view = (over: Partial<LayoutView> = {}): LayoutView => ({
	environment: 'production',
	label: 'Production',
	target: 'production',
	branch: 'main',
	live: { release: 'production-20261202-091200-4b1c9e2a', at: '2026-12-02T09:12:00Z' },
	plan: answer({
		plan: plan([finding('data-volume', 'search on db-2 would sit on a server with no attached volume.')]),
	}),
	servers: [
		{ name: 'web-1', droplet: true, privateIp: '10.0.0.11', cpu: 22, ram: 91, diskFreeGb: 40, running: [] },
		{ name: 'app-1', droplet: true, privateIp: null, cpu: 31, ram: null, diskFreeGb: null, running: [] },
		{ name: 'db-2', droplet: true, privateIp: '10.0.0.22', cpu: null, ram: null, diskFreeGb: 1, running: [] },
	],
	dataGb: { search: 1.1 },
	versions: { search: 'meilisearch v1.16.0' },
	moves: [],
	kept: [
		{
			part: 'search',
			from: 'db-1',
			to: 'db-2',
			movedAt: '2026-12-02T09:12:00Z',
			removableAt: '2999-12-09T09:12:00Z',
			sizeGb: 1.1,
		},
		{
			part: 'redis',
			from: 'cache-1',
			to: 'db-1',
			movedAt: '2026-11-24T03:00:00Z',
			removableAt: '2026-12-01T03:00:00Z',
			sizeGb: 0.0566,
		},
	],
	scheduled: [],
	quiet: { label: 'Tue 03:00', at: '2026-12-08T03:00:00.000Z' },
	shop: { shop: true, checkout: true },
	saved: null,
	watch: null,
	...over,
});
const done = { message: 'Pull request #42 opened', url: 'https://github.test/pull/42' };

async function make(
	options: {
		answer?: unknown;
		phone?: boolean;
		tab?: string;
		ids?: boolean;
		mode?: 'mac' | 'server';
		writes?: boolean;
	} = {},
) {
	const api = {
		layout: vi.fn(async () => options.answer ?? { state: 'ok', readAt: '2026-12-07T10:00:00Z', data: view() }),
		planLayout: vi.fn(async (..._a: unknown[]) => answer() as unknown),
		saveLayout: vi.fn(async (..._a: unknown[]) => done),
		planOnlyLayout: vi.fn(async () => ({ message: 'Planned', url: null }) as unknown),
		layoutAction: vi.fn(async (..._a: unknown[]) => done),
		// The PIN boxes ask once whether a phone's passkey is there (devices brief 2 · C).
		phonePasskey: vi.fn(async () => ({ available: false, name: null })),
		consoleMode: vi.fn(async () => ({
			mode: options.mode ?? 'mac',
			helper: options.mode !== 'server',
			infisical: false,
			infisicalWrites: !!options.writes,
			access: false,
			fleetFromServer: false,
		})),
		cloudChange: vi.fn(async () => ({ applies: false })),
	};
	const router = { navigate: vi.fn(async () => true) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			PageAction,
			PhoneTop,
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => (options.ids === false ? null : 'saha-textile'),
					repoId: () => (options.ids === false ? null : 'saha-textile'),
				},
			},
		],
	});
	TestBed.inject(Viewport).phone.set(!!options.phone);
	TestBed.inject(ConsoleState).setEnvironment('production');
	const fixture = TestBed.createComponent(LayoutScreen);
	fixture.componentRef.setInput('tab', options.tab ?? 'servers');
	fixture.detectChanges();
	const read = fixture.componentInstance as unknown as { view: { data: () => unknown } };
	if (options.ids !== false)
		await vi.waitFor(() => {
			if (!read.view.data()) throw new Error('not read yet');
		});
	await fixture.whenStable();
	fixture.detectChanges();
	const c = fixture.componentInstance as unknown as Screen;
	const render = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	const text = () => (fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ') ?? '';
	return { c, api, router, fixture, render, text, page: TestBed.inject(PageAction) };
}

afterEach(() => vi.restoreAllMocks());

describe('Run › Layout', () => {
	it('words the times of a move’s steps', () => {
		expect(stepTime('done', null, 0)).toBe('');
		const at = new Date('2026-12-07T02:16:00+05:30').toISOString();
		expect(stepTime('done', at, 0)).toBe('02:16');
		expect(stepTime('now', at, Date.parse(at) + 38_000)).toBe('0:38');
		expect(stepTime('now', at, Date.parse(at) - 5000)).toBe('0:00');
		expect(shortWhen(new Date('2026-12-02T09:05:00+05:30').toISOString())).toBe('2 Dec 09:05');
	});

	it('says why an environment has no layout, and waits while it reads', async () => {
		const local = await make({ answer: { state: 'not-connected', message: 'Local runs on this computer.' } });
		expect(local.text()).toContain('Local runs on this computer.');
		expect(local.page.actions()).toEqual([]);
		const broken = await make({ answer: { state: 'error', message: 'GitHub refused.' } });
		expect(broken.text()).toContain('GitHub refused.');
		const idle = await make({ ids: false });
		expect(idle.api.layout).not.toHaveBeenCalled();
		expect(idle.text()).toContain('Reading the layout');
	});

	it('draws the servers, their parts and figures, with Plan only and Save by the title (D1)', async () => {
		const { c, text, page, router, api, render } = await make();
		const t = text();
		expect(t).toContain('draft from the live release production-20261202-091200-4b1c9e2a');
		expect(t).toContain('7 of 7');
		expect(t).toContain('search → db-2');
		expect(t).toContain('The layout works, but worse than recommended.');
		expect(t).toContain('New: its first part arrives with this release.');
		expect(t).toContain('Its figures start once its agent sends.');
		expect(t).toContain('Move a part…');
		expect(t).toContain('Old copies kept');
		expect(t).toContain('Undo move · PIN');
		expect(t).toContain('Remove old copy · PIN');
		const titles = page.actions() as TitleButton[];
		expect(titles.map((a) => [a.t, a.icon, a.title, a.disabled])).toEqual([
			['Plan only', 'tabler/list-check', true, false],
			['Save layout · device check', undefined, true, false],
		]);
		titles[0]?.run();
		await render();
		expect(api.planOnlyLayout).toHaveBeenCalledWith('saha-textile', 'saha-textile', 'production');
		expect(c.said()).toEqual({ tone: 'g', t: 'Planned', url: null });
		titles[1]?.run();
		expect(c.accepting()).toBe(true);
		await render();
		expect(text()).toContain('Save layout · Production · 1 warning');
		c.createServer();
		expect(router.navigate).toHaveBeenCalledWith(['/p', 'saha-textile', 'r', 'saha-textile', 'droplets'], {
			queryParams: { tab: 'region' },
		});
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		c.openLink('https://github.test/pull/42');
		expect(open).toHaveBeenCalledWith('https://github.test/pull/42', '_blank', 'noopener');
		expect([c.moveChip(), c.checksChip()]).toEqual(['1 move', { t: '1 warning', tone: 'a' }]);
		expect(c.during()).toEqual({ words: '', alert: false });
		expect(c.watching()).toBeNull();
	});

	it('moves one server’s copy of a part on several servers, leaving the others and every server’s keys (R3-E d)', async () => {
		const { c, api, fixture, render } = await make();
		const spread = file({ 'web-1': ['shop', 'admin'], 'web-2': ['shop'], 'app-1': ['api', 'worker'] });
		spread.servers['web-1'] = { ...spread.servers['web-1'], neverLeads: true } as LayoutFile['servers'][string];
		c.draft.set(answer({ layout: spread, previous: spread }));
		api.planLayout.mockClear();
		// Picked up on web-2 and dropped on app-1: web-1 keeps the shop and its own keys.
		const event = { preventDefault: vi.fn(), dataTransfer: null } as unknown as DragEvent;
		c.dragStart(event, 'shop', 'web-2');
		c.drop(event, 'app-1');
		await render();
		const sent = api.planLayout.mock.calls.at(-1)?.[3] as LayoutFile;
		expect(sent.servers['web-1']).toMatchObject({ parts: ['shop', 'admin'], neverLeads: true });
		expect(sent.servers['app-1']?.parts).toEqual(['api', 'worker', 'shop']);
		expect(sent.servers['web-2']).toBeUndefined();
		// Onto a server that already runs it: nothing to plan.
		c.draft.set(answer({ layout: spread, previous: spread }));
		api.planLayout.mockClear();
		await c.place('shop', 'web-1', 'web-2');
		expect(api.planLayout).not.toHaveBeenCalled();
		// Move to… on the phone leaves the server it was opened on.
		c.movingTo.set({ part: 'shop', server: 'web-2' });
		await render();
		(fixture.debugElement.query(By.directive(LayoutMoveTo)).componentInstance as LayoutMoveTo).moved.emit('app-1');
		await render();
		expect((api.planLayout.mock.calls.at(-1)?.[3] as LayoutFile).servers['web-1']?.parts).toEqual([
			'shop',
			'admin',
		]);
	});

	it('moves an app part by dragging, refuses data parts and moves that stop the plan', async () => {
		const { c, api, render, text } = await make();
		const data = new Map<string, string>();
		const event = {
			preventDefault: vi.fn(),
			dataTransfer: {
				setData: (k: string, v: string) => data.set(k, v),
				getData: (k: string) => data.get(k) ?? '',
			},
		} as unknown as DragEvent;
		c.dragStart(event, 'search');
		c.drop(event, 'app-1');
		await render();
		expect(c.refused()).toBe('search holds data, so it moves only with Move a part… on db-1.');
		expect(text()).toContain('search holds data');
		// An app part joins the draft once its plan does not stop.
		data.clear();
		c.dragStart({ dataTransfer: null } as unknown as DragEvent, 'admin');
		c.drop({ preventDefault: vi.fn(), dataTransfer: null } as unknown as DragEvent, 'app-1');
		await render();
		expect(api.planLayout).toHaveBeenCalledWith(
			'saha-textile',
			'saha-textile',
			'production',
			expect.objectContaining({
				servers: expect.objectContaining({
					'app-1': expect.objectContaining({ parts: ['api', 'worker', 'admin'] }),
				}),
			}),
		);
		expect(c.refused()).toBeNull();
		expect(c.draft()).not.toBeNull();
		// Nothing dragged, the same server, a new stop, a broken plan, a refusal.
		c.drop({ preventDefault: vi.fn(), dataTransfer: null } as unknown as DragEvent, 'app-1');
		await c.place('shop', 'web-1');
		api.planLayout.mockResolvedValueOnce(
			answer({ plan: plan([finding('part-twice', 'shop is placed twice.', 'stop')]) }),
		);
		await c.place('shop', 'app-1');
		expect(c.refused()).toBe('shop is placed twice.');
		api.planLayout.mockResolvedValueOnce(
			answer({ layout: null, plan: null, problems: ['Server x: parts must list at least one part.'] }),
		);
		await c.place('shop', 'app-1');
		expect(c.refused()).toBe('Server x: parts must list at least one part.');
		api.planLayout.mockRejectedValueOnce(new Error('The Mac helper is not answering.'));
		await c.place('shop', 'app-1');
		expect(c.refused()).toBe('The Mac helper is not answering.');
		// A data part with no live layout points at the server that holds it now; none at all: "its server".
		c.draft.set(answer({ previous: null }));
		await c.place('mongo', 'web-1');
		expect(c.refused()).toMatch(/on db-1\.$/);
		c.draft.set(answer({ previous: null, layout: file({ a: ['shop'] }) }));
		await c.place('mongo', 'a');
		expect(c.refused()).toMatch(/on its server\.$/);
		// A stop already there does not refuse a move; a size that names no memory shows itself.
		const twice = finding('part-twice', 'shop is placed twice.', 'stop');
		c.draft.set(answer({ plan: plan([twice]) }));
		api.planLayout.mockResolvedValueOnce(answer({ plan: plan([twice]) }));
		await c.place('admin', 'db-1');
		expect(c.refused()).toBeNull();
		c.draft.set(answer({ layout: { ...DRAFT, servers: { x: { region: 'blr1', size: 'c-2', parts: ['shop'] } } } }));
		expect(c.serverChoices()).toEqual([{ name: 'x', sub: 'blr1 · c-2 · shop' }]);
		c.draft.set(answer({ layout: null }));
		await c.place('shop', 'app-1');
		expect(c.canSave()).toBe(false);
		c.startSave();
		expect(c.check()).toBeNull();
	});

	it('saves with the device check, and with the warnings accepted in writing (D4)', async () => {
		const { c, api, render, text } = await make({
			answer: { state: 'ok', readAt: '', data: view({ plan: answer() }) },
		});
		c.startSave();
		await render();
		expect(c.check()?.title).toBe('Save layout · Production');
		// On the console's server, Save waits 5 seconds bound to the layout it sends (owner, msg 64).
		expect(c.check()?.cloud).toEqual({
			method: 'POST',
			path: '/api/projects/saha-textile/repos/saha-textile/layout/production/save',
			body: { layout: DRAFT },
		});
		expect(text()).toContain("Writes each new server's names to Infisical");
		await c.runCheck('135790');
		await render();
		expect(api.saveLayout).toHaveBeenCalledWith('saha-textile', 'saha-textile', 'production', '135790', DRAFT);
		expect(c.said()).toEqual({ tone: 'g', t: done.message, url: done.url });
		expect(text()).toContain('Open ↗');
		// With a warning: the sheet, then the save with the acceptance in the owner's name.
		const warned = await make();
		const w = finding('data-volume', 'search on db-2 would sit on a server with no attached volume.');
		// The sheet sends the layout with its acceptances written in (acceptedLayout); Save passes it on as it is.
		const withIt = acceptedLayout(DRAFT, [{ finding: w, reason: 'Backups for now.' }], '2026-12-07');
		await warned.c.acceptAndSave(withIt, '135790');
		expect(warned.api.saveLayout).toHaveBeenCalledWith(
			'saha-textile',
			'saha-textile',
			'production',
			'135790',
			withIt,
		);
		expect(withIt.accepted).toEqual([
			{ check: 'data-volume', by: 'owner', date: '2026-12-07', reason: 'Backups for now.', warning: w.wording },
		]);
		// A layout file without its accepted list.
		const bare = { ...DRAFT, accepted: undefined } as unknown as LayoutFile;
		expect(acceptedLayout(bare, [{ finding: w, reason: 'Backups.' }], '2026-12-07').accepted).toHaveLength(1);
		warned.api.planOnlyLayout.mockRejectedValueOnce(new Error('deploy.yml does not take plan_only yet.'));
		await warned.c.planOnly();
		await warned.render();
		expect(warned.c.said()).toEqual({ tone: 'r', t: 'deploy.yml does not take plan_only yet.', url: null });
	});

	it('starts one plan when Plan only is pressed twice, and its button is off until GitHub answers', async () => {
		const { page, api, render } = await make();
		const plan = () => (page.actions() as TitleButton[])[0] as TitleButton;
		let answer = (): void => undefined;
		api.planOnlyLayout.mockImplementationOnce(
			() => new Promise((done) => (answer = () => done({ message: 'Planned', url: null }))),
		);
		plan().run();
		await render();
		expect(plan().disabled).toBe(true);
		plan().run();
		answer();
		// Its button comes back once the page has been read again.
		await vi.waitFor(async () => {
			await render();
			expect(plan().disabled).toBe(false);
		});
		expect(api.planOnlyLayout).toHaveBeenCalledOnce();
	});

	it('follows a move under way and stops it before its switch (D6)', async () => {
		const { c, api, text, render } = await make({
			answer: { state: 'ok', readAt: '', data: view({ moves: [run()] }) },
		});
		const t = text();
		expect(t).toContain('Moving redis → db-2');
		expect(t).toContain('step 3 of 7');
		expect(t).toContain('safe until step 5');
		expect(t).toContain('waiting for your approval');
		expect(t).toContain('Verify: the same keys on both');
		// D6: the shop's and checkout's state from the agents first.
		expect(t).toContain(
			'Shop up · checkout up · background jobs run until the switch (about 1 minute without them)',
		);
		expect(TestBed.inject(PhoneTop).bare()).toBe(false);
		c.openStop();
		await render();
		expect(c.check()?.title).toBe('Stop and put back · redis');
		await c.runCheck('135790');
		expect(api.layoutAction).toHaveBeenCalledWith('saha-textile', 'saha-textile', 'production', 'stop', {
			pin: '135790',
			runId: 9,
		});
		expect(c.timeOf('todo', null)).toBe('');
		expect(c.wordsOf('watch', 'redis', 'db-1', 'db-2')).toBe('Watch 30 minutes');
		// After the switch there is nothing to stop; a failed step is marked.
		const late = run({ waiting: false });
		late.steps = late.steps.map((s, i) => ({ ...s, state: i < 4 ? 'done' : i === 4 ? 'failed' : 'todo' }));
		const after = await make({ answer: { state: 'ok', readAt: '', data: view({ moves: [late] }) } });
		expect(after.text()).not.toContain('Stop and put back');
		expect(after.text()).toContain('✗');
		// A shop or checkout down says so; with no agent sending, only the part's own words.
		const down = await make({
			answer: { state: 'ok', readAt: '', data: view({ moves: [run()], shop: { shop: true, checkout: false } }) },
		});
		expect(down.text()).toContain('Shop up · checkout down · background jobs run');
		const quiet = await make({ answer: { state: 'ok', readAt: '', data: view({ moves: [run()], shop: null }) } });
		expect(quiet.text()).toContain('Background jobs run until the switch');
		expect(quiet.text()).not.toContain('Shop up');
	});

	it('undoes a kept move or removes its old copy, each after the device check (D7)', async () => {
		const { c, api, render, text } = await make();
		// Each old copy's size, from its server's agent.
		expect(text()).toContain('db-1 · stopped · 1.1 GB');
		expect(text()).toContain('cache-1 · stopped · 58 MB');
		c.openCopy('search', false);
		await render();
		expect(c.check()?.title).toBe('Undo move · search');
		await c.runCheck('135790');
		expect(api.layoutAction).toHaveBeenLastCalledWith('saha-textile', 'saha-textile', 'production', 'undo', {
			pin: '135790',
			part: 'search',
		});
		c.openCopy('redis', true);
		expect(c.check()?.title).toBe('Remove old copy · redis');
		await c.check()?.run('135790');
		expect(api.layoutAction).toHaveBeenLastCalledWith('saha-textile', 'saha-textile', 'production', 'remove-old', {
			pin: '135790',
			part: 'redis',
		});
		c.openCopy('mongo', false);
		expect(c.check()?.title).toBe('Remove old copy · redis');
		expect([c.ripe('2026-12-01T03:00:00Z'), c.removable('2026-12-01T03:00:00Z')]).toEqual([true, 'now']);
		expect(c.removable('2999-12-09T09:12:00Z')).toBe('from 9 Dec');
		c.openStop();
		expect(c.check()?.title).toBe('Remove old copy · redis'); // Each old copy's size on the phone too; an unmeasured one says none.
		const phone = await make({ phone: true });
		expect(phone.text()).toContain('1.1 GB · from 9 Dec');
		const unmeasured = view();
		unmeasured.kept = unmeasured.kept.map((k) => ({ ...k, sizeGb: null }));
		const none = await make({ answer: { state: 'ok', readAt: '', data: unmeasured } });
		expect(none.text()).toContain('db-1 · stopped from 9 Dec');
		const nonePhone = await make({ phone: true, answer: { state: 'ok', readAt: '', data: unmeasured } });
		expect(nonePhone.text()).toMatch(/db-1 → db-2 · 2 Dec \d\d:\d\d · from 9 Dec/);
	});

	it('offers Move… with its servers and refusals, and starts it (D5)', async () => {
		const { c, api, render, fixture } = await make();
		c.openMove('db-1');
		await render();
		expect(c.moving()).toEqual({ server: 'db-1', part: 'search' });
		expect(fixture.debugElement.query(By.directive(LayoutMove))).toBeTruthy();
		expect(c.partsOn('db-1')).toEqual(['mongo', 'redis', 'search']);
		expect(c.targetsOf('search')).toEqual([
			{ name: 'db-2', sub: '1 GB free · blr1 · meilisearch v1.16.0', off: 'no room for 1.5 × 1.1 GB' },
			{ name: 'web-1', sub: '40 GB free · blr1', off: null },
			{ name: 'app-1', sub: 'blr1', off: null },
		]);
		expect(c.refusalOf('search', 'db-2')).toBeNull();
		await c.startMove('search', 'db-2', 'now', '135790');
		expect(api.layoutAction).toHaveBeenCalledWith('saha-textile', 'saha-textile', 'production', 'move', {
			pin: '135790',
			part: 'search',
			to: 'db-2',
			when: 'now',
		});
		expect(c.moving()).toBeNull();
		c.openMove('web-1');
		expect(c.moving()).toEqual({ server: 'web-1', part: null });
		c.moving.set(null);
		expect(c.targetsOf('redis').map((t) => t.name)).toEqual(['db-1', 'web-1', 'app-1', 'db-2']);
		expect(c.serverChoices()[0]).toEqual({ name: 'web-1', sub: 'blr1 · 4 GB · shop, admin' });
	});

	it('shows the plan and the firewalls on both screens (D2, D3)', async () => {
		const desk = await make({ tab: 'plan' });
		expect(desk.text()).toContain('What this release changes');
		expect(desk.text()).toContain('Firewall db-2: 7700 open to app-1 only.');
		expect(desk.text()).toContain('app-1 lets in web-1');
		const fw = await make({ tab: 'firewall' });
		expect(fw.text()).toContain('Cloud Firewalls · from the layout');
		expect(fw.text()).toContain('SSH stays closed');
		const phonePlan = await make({ tab: 'plan', phone: true });
		expect(phonePlan.text()).toContain('Links between servers');
		expect(phonePlan.text()).toContain('! warns');
		const phoneFw = await make({ tab: 'firewall', phone: true });
		expect(phoneFw.text()).toContain('7700 · app-1');
		// One server: no links; nothing changes, or nothing live yet.
		const single = answer({
			layout: file({ one: ['shop'] }),
			previous: file({ one: ['shop'] }),
			plan: plan([], [S('one', ['shop'])]),
		});
		const alone = await make({ tab: 'plan', answer: { state: 'ok', readAt: '', data: view({ plan: single }) } });
		expect(alone.text()).toContain("Every part on one server: they reach each other inside Docker's own network.");
		expect(alone.c.changes()).toEqual(['Nothing changes from the live release.']);
		expect(alone.c.moveChip()).toBe('no move');
		alone.c.draft.set(answer({ previous: null, plan: { ...plan(), changes: [] } }));
		expect(alone.c.changes()).toEqual(['No live release yet: the whole layout is new.']);
		alone.c.draft.set(
			answer({ plan: plan([finding('part-twice', 'a', 'stop'), finding('part-twice', 'b', 'stop')]) }),
		);
		expect(alone.c.checksChip()).toEqual({ t: '2 stops', tone: 'r' });
		alone.c.draft.set(answer({ plan: plan([finding('part-twice', 'a', 'stop')]) }));
		expect(alone.c.checksChip()).toEqual({ t: '1 stop', tone: 'r' });
		alone.c.draft.set(answer({ plan: plan([finding('copies-one', 'a'), finding('data-volume', 'b')]) }));
		expect(alone.c.checksChip()).toEqual({ t: '2 warnings', tone: 'a' });
		alone.c.draft.set(
			answer({ layout: file({ a: ['shop'], b: ['admin'] }), previous: file({ b: ['shop'], a: ['admin'] }) }),
		);
		expect(alone.c.moveChip()).toBe('2 moves');
		const phoneAlone = await make({
			tab: 'firewall',
			phone: true,
			answer: { state: 'ok', readAt: '', data: view({ plan: single }) },
		});
		expect(phoneAlone.text()).toContain('Every part on one server');
		alone.c.draft.set(answer({ plan: null }));
		alone.c.draft.set(null);
		await alone.render();
	});

	it('lays the servers out as lists on the phone, with Move to… for a tapped part (P1, P2)', async () => {
		const { c, text, render, fixture } = await make({ phone: true });
		const t = text();
		expect(t).toContain('1 warning: search on db-2');
		expect(t).toContain('tap · Move to…');
		expect(t).toContain('added by the plan');
		expect(t).toContain('moves in this release');
		expect(t).toContain('Save layout · device check');
		expect(t).toContain('Remove old copy · PIN');
		c.tap({ part: 'admin', text: 'admin', kind: 'part' }, 'web-1');
		await render();
		expect(c.movingTo()).toEqual({ part: 'admin', server: 'web-1' });
		const moveTo = fixture.debugElement.query(By.directive(LayoutMoveTo));
		(moveTo.componentInstance as LayoutMoveTo).moved.emit('app-1');
		await render();
		expect(c.movingTo()).toBeNull();
		c.tap({ part: 'search', text: 'search → db-2', kind: 'away' }, 'db-1');
		expect(c.moving()).toEqual({ server: 'db-1', part: 'search' });
		c.moving.set(null);
		c.tap({ part: 'edge', text: 'edge', kind: 'plan' }, 'web-1');
		c.tap({ part: 'admin', text: 'admin', kind: 'moving' }, 'web-1');
		expect([c.moving(), c.movingTo()]).toEqual([null, null]);
		c.draft.set(answer({ previous: null }));
		c.tap({ part: 'search', text: 'search', kind: 'part' }, 'db-2');
		expect(c.moving()).toEqual({ server: 'db-2', part: 'search' });
		c.draft.set(answer({ previous: null, layout: null }));
		c.tap({ part: 'mongo', text: 'mongo', kind: 'part' }, 'x-1');
		expect(c.moving()).toEqual({ server: 'x-1', part: 'mongo' });
		const moving = await make({
			phone: true,
			answer: { state: 'ok', readAt: '', data: view({ moves: [run({ waiting: false })] }) },
		});
		expect(moving.text()).toContain('Moving redis → db-2 · step 3 of 7');
		expect(moving.text()).toContain('Shop up · checkout up · safe until step 5');
		// P3: the move has the phone's whole top, without the environment switch or the tabs.
		expect(TestBed.inject(PhoneTop).bare()).toBe(true);
		moving.fixture.destroy();
		expect(TestBed.inject(PhoneTop).bare()).toBe(false);
		const quietPhone = await make({
			phone: true,
			answer: { state: 'ok', readAt: '', data: view({ moves: [run({ waiting: false })], shop: null }) },
		});
		expect(quietPhone.text()).toContain(
			'Background jobs run until the switch (about 1 minute without them) · safe until step 5',
		);
		const failed = run();
		failed.steps = failed.steps.map((s, i) => ({ ...s, state: i < 4 ? 'done' : i === 4 ? 'failed' : 'todo' }));
		const stuck = await make({ phone: true, answer: { state: 'ok', readAt: '', data: view({ moves: [failed] }) } });
		expect(stuck.text()).toContain('failed');
		expect(stuck.text()).not.toContain('Stop and put back');
	});

	it('offers Create this server for a server with no droplet yet, on its card and in the phone’s list (layout-server brief L2, P3)', async () => {
		const bare = view();
		const answer = {
			state: 'ok',
			readAt: '2026-12-07T10:00:00Z',
			data: {
				...bare,
				servers: [
					...bare.servers.map((s) => (s.name === 'db-2' ? { ...s, droplet: false, privateIp: null } : s)),
					// db-1 holds a data part (Move a part…) and has no droplet either.
					{
						name: 'db-1',
						droplet: false,
						privateIp: null,
						cpu: null,
						ram: null,
						diskFreeGb: null,
						running: [],
					},
				],
			},
		};
		const to = { tab: 'region', layout: 'production:db-1' };
		const droplets = ['/p', 'saha-textile', 'r', 'saha-textile', 'droplets'];
		const { c, router, fixture, text } = await make({ answer });
		expect(text()).toContain('No droplet yet. Create this server makes it from the layout: BLR1,');
		expect(text()).toContain('no droplet');
		// L2: Create this server takes Move a part…'s place on a card with no droplet.
		const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')];
		expect(buttons.filter((b) => b.textContent?.includes('Create this server'))).toHaveLength(2);
		expect(buttons.filter((b) => b.textContent?.includes('Move a part'))).toHaveLength(0);
		const create = buttons.find((b) => b.textContent?.includes('Create this server')) as HTMLButtonElement;
		create.click();
		expect(router.navigate).toHaveBeenLastCalledWith(droplets, { queryParams: to });
		// Create a server opens on the first of the layout's servers with no droplet.
		c.createServer();
		expect(router.navigate).toHaveBeenLastCalledWith(droplets, { queryParams: to });
		// The phone: one more row at the end of db-2's list.
		const phone = await make({ phone: true, answer });
		expect(phone.text()).toContain('no droplet yet');
		const row = [...(phone.fixture.nativeElement as HTMLElement).querySelectorAll('.plist .li[role=button]')].find(
			(r) => r.textContent?.includes('Create this server'),
		) as HTMLElement;
		expect(row.textContent).toContain('from the layout · BLR1 ·');
		row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(phone.router.navigate).toHaveBeenLastCalledWith(droplets, { queryParams: to });
		phone.router.navigate.mockClear();
		row.click();
		expect(phone.router.navigate).toHaveBeenLastCalledWith(droplets, { queryParams: to });
	});

	it('closes its dialogs, and starts again from the branch for another environment', async () => {
		const { c, render, fixture } = await make();
		c.accepting.set(true);
		c.openMove('db-1');
		c.movingTo.set({ part: 'admin', server: 'web-1' });
		c.openCopy('search', false);
		await render();
		(fixture.debugElement.query(By.directive(LayoutAccept)).componentInstance as LayoutAccept).closed.emit();
		(fixture.debugElement.query(By.directive(LayoutMove)).componentInstance as LayoutMove).closed.emit();
		(fixture.debugElement.query(By.directive(LayoutMoveTo)).componentInstance as LayoutMoveTo).closed.emit();
		(fixture.debugElement.query(By.directive(LayoutCheck)).componentInstance as LayoutCheck).closed.emit();
		await render();
		expect([c.accepting(), c.moving(), c.movingTo(), c.check()]).toEqual([false, null, null, null]);
		c.draft.set(answer());
		TestBed.inject(ConsoleState).setEnvironment('staging');
		await render();
		expect(c.draft()).toBeNull();
		// Nothing read yet: no targets, no refusal, no words of its environment.
		const idle = await make({ ids: false });
		expect(idle.c.targetsOf('search')).toEqual([]);
		expect(idle.c.refusalOf('search', 'db-2')).toBeNull();
		expect(idle.c.partsOn('db-1')).toEqual([]);
		expect(idle.c.wordsOf('switch', 'search', 'db-1', 'db-2')).toBe('Switch: search..internal points at db-2');
		expect(idle.c.serverChoices()).toEqual([]);
		expect([idle.c.note(), idle.c.stats(), idle.c.cards(), idle.c.progress(), idle.c.checks()]).toEqual([
			'',
			[],
			[],
			null,
			[],
		]);
		expect([idle.c.links(), idle.c.firewalls(), idle.c.moveCount(), idle.c.changes()]).toEqual([
			[],
			[],
			0,
			['No live release yet: the whole layout is new.'],
		]);
		idle.c.createServer();
		expect(idle.router.navigate).toHaveBeenCalledWith(['/p', '', 'r', '', 'droplets'], {
			queryParams: { tab: 'region' },
		});
		idle.c.openMove('db-1');
		expect(idle.c.moving()).toEqual({ server: 'db-1', part: null });
	});
});

describe('Run › Layout, round 7 (accepted warnings, the move watch, On the Mac only)', () => {
	const VOL = 'mongo, redis and search on db-1 would sit on a server with no attached volume.';
	const accepted = (): LayoutFinding =>
		({
			check: 'data-volume',
			level: 'warn',
			wording: VOL,
			why: 'Rebuilding the server would lose its data.',
			accepted: {
				check: 'data-volume',
				by: 'owner',
				date: '2026-12-07',
				reason: 'Staging keeps its data on the droplet until launch.',
				warning: VOL,
			},
		}) as LayoutFinding;
	const ONE = file({ 'db-1': ['mongo', 'redis', 'search', 'api', 'worker', 'shop', 'admin'] });

	it('keeps an accepted warning in sight on its server’s card, with the file’s saved date (B-D1)', async () => {
		const data = view({
			live: null,
			saved: '2026-12-07T05:00:00Z',
			kept: [],
			plan: answer({ committed: ONE, layout: ONE, previous: null, plan: plan([accepted()], [S('db-1', [])]) }),
		});
		const { text, fixture } = await make({ answer: { state: 'ok', readAt: '', data } });
		const t = text();
		expect(t).toContain(
			'layouts/production.yaml · saved 7 Dec · names only go to git; addresses stay in Infisical',
		);
		expect(t).toContain('all met');
		expect(t).toContain('1 accepted in writing');
		expect(t).toContain(
			'Accepted in writing on 7 Dec: mongo, redis and search sit on the server’s own disk, with no attached volume. Reason: “Staging keeps its data on the droplet until launch.” It ends on its own once a volume is attached.',
		);
		expect(t).not.toContain('New: its first part arrives');
		const chip = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.card.hot .ch .chipg')].find((e) =>
			e.textContent?.includes('accepted warning'),
		);
		expect([...(chip?.classList ?? [])].sort()).toEqual(['a', 'chipg']);
		expect(chip?.getAttribute('title')).toBe('mongo, redis and search with no attached volume · accepted 7 Dec');
		expect(t).not.toContain('Accept…');
	});

	it('marks Save layout On the Mac only on the console’s server when a server is new (E-D3), not for moves', async () => {
		const server = await make({ mode: 'server' });
		await vi.waitFor(() => {
			server.fixture.detectChanges();
			if (!server.c.macOnly()) throw new Error('mode not read yet');
		});
		await server.render();
		expect(server.text()).toContain(
			'On the Mac only: db-2 is new. Its SSH keys and its four names in Infisical (SSH_HOST, SSH_KNOWN_HOSTS, PRIVATE_IP, DEPLOY_SSH_KEY) are made on the Mac. Moving parts between servers that already exist saves from here, with your device check.',
		);
		const save = (server.page.actions() as TitleButton[])[1];
		expect([save?.disabled, save?.mark]).toEqual([true, 'On the Mac only']);
		server.c.startSave();
		expect(server.c.accepting()).toBe(false);
		// Two new servers.
		const two = await make({
			mode: 'server',
			answer: {
				state: 'ok',
				readAt: '',
				data: view({
					plan: answer({
						layout: { ...DRAFT, servers: { ...DRAFT.servers, 'db-3': DRAFT.servers['db-2'] as never } },
					}),
				}),
			},
		});
		await vi.waitFor(() => {
			if (!two.c.macOnly()) throw new Error('mode not read yet');
		});
		expect(two.c.macOnly()).toMatch(/^db-2 and db-3 are new\. Their SSH keys and their four names/);
		// The phone: the chip and its line in a card above the dimmed button (E-P1's way).
		const phone = await make({ mode: 'server', phone: true });
		await vi.waitFor(() => {
			phone.fixture.detectChanges();
			if (!phone.c.macOnly()) throw new Error('mode not read yet');
		});
		await phone.render();
		expect(phone.text()).toContain('On the Mac only db-2 is new.');
		const button = [...(phone.fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) =>
			b.textContent?.includes('Save layout · device check'),
		);
		expect(button?.disabled).toBe(true);
		// Writes to /servers from the server, the Mac, or no new server: Save as before.
		const writes = await make({ mode: 'server', writes: true });
		await writes.render();
		expect(writes.c.macOnly()).toBeNull();
		const mac = await make();
		await mac.render();
		expect(mac.c.macOnly()).toBeNull();
		const moves = await make({
			mode: 'server',
			answer: { state: 'ok', readAt: '', data: view({ plan: answer({ layout: LIVE, committed: LIVE }) }) },
		});
		await moves.render();
		expect(moves.c.macOnly()).toBeNull();
		expect(((moves.page.actions() as TitleButton[])[1] as TitleButton).mark).toBeUndefined();
	});

	/** A move in its watch: steps 1-5 done, step 6 since `minutes` ago. */
	const watched = (minutes: number, over: Partial<LayoutMoveRun> = {}) => {
		const since = new Date(Date.now() - minutes * 60_000 - 5_000).toISOString();
		return run({
			waiting: false,
			steps: steps(5).map((s) => (s.key === 'watch' ? { ...s, at: since } : s)),
			...over,
		});
	};
	const WATCH = (worse: string | null): LayoutWatch => ({
		runId: 9,
		since: '2026-12-07T05:06:00Z',
		done: 12,
		left: 18,
		lines: [
			{
				key: 'errors' as const,
				name: 'Errors (5xx)',
				since: '0.04%',
				before: '0.05%',
				verdict: 'same' as const,
				hover: null,
				few: false,
			},
			{
				key: 'slow' as const,
				name: 'Slow queries (over 100 ms)',
				since: '2',
				before: '3 per half hour',
				verdict: 'same' as const,
				hover: null,
				few: false,
			},
			{
				key: 'failures' as const,
				name: 'Job failures',
				since: worse ? '7 of 88' : '0 of 96',
				before: '1 of 210 per half hour',
				verdict: worse ? ('worse' as const) : ('same' as const),
				hover: 'Counted from media; documents left out: its finished jobs are not kept long enough to count.',
				few: false,
			},
			{
				key: 'waiting' as const,
				name: 'Jobs waiting',
				since: worse ? '41' : '3',
				before: '4 on average',
				verdict: worse ? ('higher' as const) : ('same' as const),
				hover: null,
				few: false,
			},
		],
		readAt: '2026-12-07T05:18:00Z',
		worse,
		putBackAt: worse ? new Date(Date.now() - 21_000).toISOString() : null,
	});

	it('watches the move for 30 minutes after its switch, with Undo move at hand (C-D1)', async () => {
		const data = view({ moves: [watched(12)], watch: WATCH(null) });
		const { c, api, text, render, fixture } = await make({ answer: { state: 'ok', readAt: '', data } });
		const t = text();
		expect(t).toContain('layouts/production.yaml · redis moves to db-2 in this release');
		expect(t).toContain('step 6 of 7');
		expect(t).toContain('watching · 18 min left');
		expect(t).toContain('Watch 30 minutes 12 of 30 min');
		expect(t).toContain(
			'Watching the shop since the switch, against the hour before it. Clearly worse on any line, and the console puts redis back on its own.',
		);
		expect(t).toContain('Since the switchThe hour before');
		expect(t).toContain('Errors (5xx)0.04%0.05%same');
		expect(t).toContain('Slow queries (over 100 ms)23 per half hoursame');
		expect(t).toContain('Job failures0 of 961 of 210 per half hoursame');
		const failuresRow = [...(fixture.nativeElement as HTMLElement).querySelectorAll('table.tb tr')].find((r) =>
			r.textContent?.includes('Job failures'),
		);
		expect(failuresRow?.getAttribute('title')).toBe(
			'Counted from media; documents left out: its finished jobs are not kept long enough to count.',
		);
		expect(t).toContain('Jobs waiting34 on averagesame');
		expect(t).toContain('Shop up · checkout up · background jobs running');
		expect(t).not.toContain('Stop and put back');
		expect(t).not.toContain('safe until step 5');
		const undo = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find(
			(b) => b.textContent?.trim() === 'Undo move · PIN',
		) as HTMLButtonElement;
		undo.click();
		await render();
		expect(c.check()?.title).toBe('Undo move · redis');
		expect(text()).toContain(
			'Stops the move during its watch: redis goes back on db-1 as it was, losing nothing, and the copy on db-2 is stopped.',
		);
		await c.runCheck('135790');
		expect(api.layoutAction).toHaveBeenLastCalledWith('saha-textile', 'saha-textile', 'production', 'undo', {
			pin: '135790',
			part: 'redis',
		});
		// Before the watch's first minute of figures: the four lines with the kit's "—".
		const first = await make({ answer: { state: 'ok', readAt: '', data: view({ moves: [watched(0)] }) } });
		expect(first.text()).toContain('Errors (5xx)———');
		expect(first.text()).toContain('watching · 30 min left');
	});

	it('puts a worse move back on its own and says so (C-D2)', async () => {
		const back = watched(13, { putBack: { state: 'now', at: new Date(Date.now() - 21_000).toISOString() } });
		back.steps = back.steps.map((s) => (s.key === 'watch' ? { ...s, state: 'failed' } : s));
		const data = view({ moves: [back], watch: WATCH('job failures up'), kept: [] });
		const { text, fixture } = await make({ answer: { state: 'ok', readAt: '', data } });
		const t = text();
		expect(t).toContain('putting it back');
		expect(t).not.toContain('step 6 of 7');
		expect(t).toContain('Watch 30 minutes: job failures up · putting it back');
		expect(t).toContain(
			'The watch found job failures up: the console puts redis back on db-1 on its own (Undo move), as the move promised.',
		);
		expect(t).toContain('Job failures7 of 881 of 210 per half hourworse');
		expect(t).toContain('Jobs waiting414 on averagehigher');
		expect(t).toMatch(/Shop up · checkout up · background jobs paused 0:2\d while redis goes back/);
		expect(t).not.toContain('Undo move · PIN');
		const el = fixture.nativeElement as HTMLElement;
		expect(el.querySelector('.xmeter.a')).not.toBeNull();
		expect(el.querySelector('.card .card .ic.r')).not.toBeNull();
	});

	it('shows the watch on the phone as P3’s move list with its four rows (C-P1)', async () => {
		const data = view({ moves: [watched(12)], watch: WATCH(null) });
		const { text, fixture, c, render } = await make({ phone: true, answer: { state: 'ok', readAt: '', data } });
		const t = text();
		expect(t).toContain('Moving redis → db-2 ');
		expect(t).not.toContain('step 6 of 7');
		expect(t).toContain('✓ Switch');
		expect(t).toContain('◐ Watch 30 minutes · 12 done, 18 left now');
		expect(t).toContain('Keep the old copy on db-1 for 7 days');
		expect(t).not.toContain('Check:');
		expect(t).toContain('Since the switch, against the hour before');
		expect(t).toContain('Errors (5xx)0.04% · before 0.05%same');
		expect(t).toContain('Job failures0 of 96 · before 1 of 210 per half hoursame');
		expect(
			[...(fixture.nativeElement as HTMLElement).querySelectorAll('.plist .li')]
				.find((r) => r.textContent?.includes('Job failures'))
				?.getAttribute('title'),
		).toMatch(/^Counted from media; documents left out/);
		expect(t).toContain('Clearly worse on any line, and the console puts redis back on its own.');
		expect(t).not.toContain('Shop up');
		const undo = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find(
			(b) => b.textContent?.trim() === 'Undo move · PIN',
		) as HTMLButtonElement;
		expect(undo.style.width).toBe('100%');
		undo.click();
		await render();
		expect(c.check()?.title).toBe('Undo move · redis');
		// Put back: the watch row fails, no Undo.
		const back = watched(13);
		back.steps = back.steps.map((s) => (s.key === 'watch' ? { ...s, state: 'failed' } : s));
		const worse = await make({
			phone: true,
			answer: {
				state: 'ok',
				readAt: '',
				data: view({ moves: [back], watch: WATCH('job failures up'), kept: [] }),
			},
		});
		expect(worse.text()).toContain('✗ Watch job failures up · putting it back failed');
		expect(worse.text()).toContain('The watch found job failures up: the console puts redis back on its own.');
		expect(worse.text()).not.toContain('Undo move · PIN');
	});

	it('counts the paused background jobs while Redis switches (A6)', async () => {
		const switching = run({
			waiting: false,
			steps: steps(4).map((s) =>
				s.key === 'switch' ? { ...s, at: new Date(Date.now() - 38_000).toISOString() } : s,
			),
		});
		const { text } = await make({ answer: { state: 'ok', readAt: '', data: view({ moves: [switching] }) } });
		expect(text()).toMatch(/Shop up · checkout up · background jobs paused 0:3\d/);
	});
});
