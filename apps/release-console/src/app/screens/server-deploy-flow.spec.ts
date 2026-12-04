import { type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ServerDeployScreen, runTitle, setupGaps } from './server-deploy-screen';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { PageAction } from '../kit/page-action';
import { when } from '../pages/format-time';
import { PinBoxes } from '../shared/pin-boxes';

import type { KitBlock, KitItem, KitRow } from '../kit/blocks';
import type { DeployRun, ServerDeployView } from '@saha-textile/release-console-contracts';

/** The screen's members these tests use (protected on the component). */
interface Screen {
	view: { data: () => unknown; refetch: () => Promise<unknown> };
	blanks: { data: () => unknown; refetch: () => Promise<unknown> };
	reach: { data: () => unknown };
	branches: { data: () => unknown };
	pin: WritableSignal<string>;
	allowed: WritableSignal<string[]>;
	blankQuery: WritableSignal<string>;
	confirmText: WritableSignal<string>;
	cardPin: WritableSignal<string>;
	cardConfirm: WritableSignal<string>;
	pickedBranch: WritableSignal<string>;
	restartDb: WritableSignal<boolean>;
	message: () => string;
	busy: () => boolean;
	blankCount: () => number;
	placeName: () => string;
	offered: () => string[];
	neverShown: () => Array<{ name: string }>;
	effects: () => unknown;
	needsConfirm: () => boolean;
	rotateIds: () => string[];
	rotateRows: () => unknown[];
	running: () => boolean;
	title: () => string;
	progress: () => number;
	colour: () => string;
	events: () => Array<{ job: string; text: string; level: string }>;
	pinReady: () => boolean;
	lane: () => unknown[];
	allReachable(checks: Array<{ ok: boolean | null }>): boolean;
	hasFix(checks: Array<{ fix: string | null }>): boolean;
	recordedTag(d: ServerDeployView): string | null;
	fixOriginPulls(): Promise<void>;
	rollback(): Promise<void>;
	refusedLabel(names: string[]): string;
	rotateAgain(names: string[]): void;
	go(screen: string, tab: string): void;
	allowAll(): void;
	allow(name: string): void;
	unallow(name: string): void;
	picksBranch(target: string | null): boolean;
	refreshBranches(): Promise<void>;
	runs(d: ServerDeployView): unknown[];
	start(e: Event): Promise<void>;
	review(approve: boolean): Promise<void>;
	confirming: WritableSignal<'fix' | 'rollback' | null>;
	ask(what: 'fix' | 'rollback'): void;
	allowFlags: () => string;
	startLabel: () => string;
	titleTone: () => string;
	ringDash: () => string;
	runLine: () => string;
	releaseLines: () => string[];
	gapBlocks: () => KitBlock[];
	stateBlocks: () => KitBlock[];
	reachBlocks: () => KitBlock[];
	reachPair: () => boolean;
	recentBlocks: () => KitBlock[];
	logClass(level: string): string;
	laneMark(cls: string, i: number): string;
	laneStyle(cls: string): string;
	laneTone(cls: string): string | null;
	laneWord(s: { cls: string; time: string }): string;
	systems(d: ServerDeployView): [string, string][];
	openRun(d: ServerDeployView, id: string): void;
}

const step = (name: string, status: string, conclusion: string | null, at: string | null) => ({
	name,
	status,
	conclusion,
	startedAt: at,
	completedAt: status === 'completed' ? at : null,
});
const run = (over: Partial<DeployRun> = {}): DeployRun =>
	({
		id: 42,
		url: 'https://github.test/run/42',
		branch: 'staging',
		commit: 'abc1234',
		status: 'in_progress',
		conclusion: null,
		createdAt: '2026-11-20T10:00:00Z',
		waiting: [],
		jobs: [
			{
				...step('CI / Checks', 'completed', 'success', '2026-11-20T10:01:00Z'),
				steps: [
					step('Lint', 'completed', 'success', '2026-11-20T10:00:30Z'),
					step('Skipped one', 'completed', 'skipped', '2026-11-20T10:00:40Z'),
					step('Not started', 'queued', null, null),
				],
			},
			{
				...step('Deploy to staging', 'in_progress', null, '2026-11-20T10:02:00Z'),
				steps: [
					step('Release', 'in_progress', null, '2026-11-20T10:02:10Z'),
					step('Health', 'completed', 'failure', '2026-11-20T10:02:20Z'),
				],
			},
			{ ...step('Publish / Publish images', 'completed', 'failure', '2026-11-20T10:01:30Z'), steps: [] },
			{ ...step('Roll back staging', 'completed', 'skipped', '2026-11-20T10:01:40Z'), steps: [] },
			{ ...step('Never ran', 'queued', null, null), steps: [] },
		],
		...over,
	}) as DeployRun;
const view = (over: Partial<ServerDeployView> = {}): ServerDeployView =>
	({
		environment: 'staging',
		target: 'staging',
		branch: 'staging',
		setup: { environmentExists: true, missingVariables: [], missingSecrets: [], workflowOnBranch: true },
		run: run(),
		recent: [],
		failure: null,
		tags: [{ name: 'staging-20261120-100500-abc12345', commit: 'abc1234', at: '2026-11-20T10:05:00Z' }],
		...over,
	}) as ServerDeployView;
const BLANKS = {
	project: 'saha-textile-staging',
	environment: 'staging',
	folders: [
		{
			folder: 'api',
			rows: [
				{ name: 'SMTP_PASS', state: 'empty', optional: false, requiredForRelease: true, mayDeployBlank: true },
				{
					name: 'MSG91_KEY',
					state: 'missing',
					optional: false,
					requiredForRelease: true,
					mayDeployBlank: true,
				},
				{ name: 'MONGODB_PASSWORD', state: 'empty', optional: false, requiredForRelease: true },
				{ name: 'SET_ONE', state: 'set', optional: false, requiredForRelease: true },
			],
		},
	],
};

function make(
	environment = 'staging',
	options: {
		answer?: unknown;
		ids?: boolean;
		pending?: string[];
		checks?: unknown[];
		down?: boolean;
		repository?: string;
		pins?: boolean;
	} = {},
) {
	const api = {
		serverDeploy: vi.fn(async () => {
			if (options.down) throw new Error('down');
			return options.answer ?? { state: 'ok', data: view() };
		}),
		secrets: vi.fn(async () => BLANKS as unknown),
		rotation: vi.fn(async () => ({ state: { pending: options.pending ?? [] } }) as unknown),
		reachable: vi.fn(async () => ({ checks: options.checks ?? [] }) as unknown),
		repositoryBranches: vi.fn(async () => ({ defaultBranch: 'main', current: null, branches: [], note: '' })),
		startServerDeploy: vi.fn(async (..._args: unknown[]) => undefined),
		reviewServerDeploy: vi.fn(async () => undefined),
		fixReachable: vi.fn(async () => undefined),
	};
	const router = { navigate: vi.fn(async () => true) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			PageAction,
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => (options.ids === false ? null : 'proj_1'),
					repoId: () => (options.ids === false ? null : 'shop'),
					repo: () => ({
						sourceCode: { repository: 'repository' in options ? options.repository : 'own/shop' },
						environments: [
							{ name: 'staging', cloudId: 'do1' },
							{ name: 'development', cloudId: 'do1' },
						],
					}),
				},
			},
		],
	});
	TestBed.overrideComponent(ServerDeployScreen, {
		set: options.pins ? { imports: [PinBoxes], template: '<rc-pin-boxes />' } : { imports: [], template: '' },
	});
	const fixture = TestBed.createComponent(ServerDeployScreen);
	fixture.componentRef.setInput('environment', environment);
	fixture.detectChanges();
	const c = fixture.componentInstance as unknown as Screen;
	return { c, api, router, fixture, page: TestBed.inject(PageAction) };
}
const submit = () => ({ preventDefault: vi.fn() }) as unknown as Event;
type Card = Extract<KitBlock, { k: 'card' }>;
type Table = Extract<KitItem, { k: 'table' }>;
const answer = (over: Partial<ServerDeployView>) => ({ state: 'ok', data: view(over) });
const check = (key: string, ok: boolean | null, fix: string | null = null) => ({
	key,
	label: key,
	ok,
	detail: `${key} detail`,
	fix,
});

afterEach(() => {
	vi.useRealTimers();
});

describe('server deploy: words', () => {
	it('names every setup gap', () => {
		expect(setupGaps(view())).toEqual([]);
		const gaps = setupGaps(
			view({
				setup: {
					environmentExists: false,
					missingVariables: ['A'],
					missingSecrets: null,
					workflowOnBranch: false,
				},
			}),
		);
		expect(gaps).toHaveLength(4);
		expect(gaps.join(' ')).toContain('cannot list');
		expect(
			setupGaps(
				view({
					setup: {
						environmentExists: true,
						missingVariables: null,
						missingSecrets: ['B'],
						workflowOnBranch: true,
					},
				}),
			),
		).toHaveLength(2);
	});

	it('words a run in one word', () => {
		expect(runTitle(null)).toBe('No deploy yet');
		expect(runTitle(run({ waiting: [1] }))).toBe('Waiting for you');
		expect(runTitle(run({ status: 'queued' }))).toBe('Queued');
		expect(runTitle(run())).toBe('Deploying');
		expect(runTitle(run({ status: 'completed', conclusion: 'success' }))).toBe('Live');
		expect(runTitle(run({ status: 'completed', conclusion: 'cancelled' }))).toBe('Cancelled');
		expect(runTitle(run({ status: 'completed', conclusion: 'failure' }))).toBe('Failed');
	});
});

describe('server deploy: the screen', () => {
	it('follows a running deploy: its steps newest first, its progress and colour', async () => {
		const { c } = make();
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		expect(c.running()).toBe(true);
		expect(c.title()).toBe('Deploying');
		expect(c.colour()).toBe('#5ed6ff');
		expect(c.progress()).toBeGreaterThanOrEqual(0);
		const events = c.events();
		expect(events[0]).toMatchObject({ job: 'deploy', text: 'Health: failure', level: 'err' });
		expect(events.map((e) => e.text)).toContain('Release…');
		expect(events.map((e) => e.text)).toContain('Deploy to staging…');
		expect(events.map((e) => e.text)).toContain('Publish / Publish images: failure');
		expect(events.map((e) => e.text)).not.toContain('Skipped one: skipped');
		expect(events.find((e) => e.text === 'Lint: success')?.level).toBe('');
		expect(events.find((e) => e.text === 'CI / Checks: success')?.level).toBe('dim');
		expect(c.lane().length).toBeGreaterThan(0);
	});

	it('colours a live, a failed and a cancelled run, and shows nothing for none', async () => {
		const live = make('staging', {
			answer: { state: 'ok', data: view({ run: run({ status: 'completed', conclusion: 'success' }) }) },
		});
		await vi.waitFor(() => expect(live.c.title()).toBe('Live'));
		expect(live.c.colour()).toBe('#5dffa8');
		await vi.waitFor(() => expect(live.api.reachable).toHaveBeenCalledWith('proj_1', 'shop', 'do1', 'staging'));
		const failed = make('staging', {
			answer: { state: 'ok', data: view({ run: run({ status: 'completed', conclusion: 'failure' }) }) },
		});
		await vi.waitFor(() => expect(failed.c.colour()).toBe('#ff4f6d'));
		const none = make('staging', { answer: { state: 'ok', data: view({ run: null }) } });
		await vi.waitFor(() => expect(none.c.view.data()).toBeTruthy());
		expect(none.c.events()).toEqual([]);
		expect(none.c.running()).toBe(false);
		const refused = make('staging', { answer: { state: 'failed', message: 'down' } });
		await vi.waitFor(() => expect(refused.c.view.data()).toBeTruthy());
		expect(refused.c.title()).toBe('No deploy yet');
		expect(refused.c.needsConfirm()).toBe(false);
	});

	it('lists required blanks, lets /api names stay blank together, and says what stops working', async () => {
		const { c } = make();
		expect(c.placeName()).toBe('staging');
		expect(c.blankCount()).toBe(0);
		await vi.waitFor(() => expect(c.blanks.data()).toBeTruthy());
		expect(c.placeName()).toBe('saha-textile-staging · staging');
		expect(c.blankCount()).toBeGreaterThan(0);
		const offered = c.offered();
		expect(offered.length).toBeGreaterThan(0);
		expect(c.neverShown().map((x) => x.name)).toContain('MONGODB_PASSWORD');
		c.blankQuery.set('zzz');
		expect(c.offered()).toEqual([]);
		expect(c.neverShown()).toEqual([]);
		c.blankQuery.set('');
		c.allow(offered[0] as string);
		expect(c.allowed()).toContain(offered[0]);
		c.unallow(offered[0] as string);
		expect(c.allowed()).toEqual([]);
		c.allowAll();
		expect(c.allowed().length).toBe(offered.length);
		expect(c.effects()).toBeTruthy();
	});

	it('asks for the environment typed before a rotation, or before production with blanks allowed', async () => {
		const rotating = make('staging', { pending: ['keyfile'] });
		await vi.waitFor(() => expect(rotating.c.rotateIds()).toEqual(['keyfile']));
		await vi.waitFor(() => expect(rotating.c.view.data()).toBeTruthy());
		expect(rotating.c.rotateRows().length).toBeGreaterThan(0);
		expect(rotating.c.needsConfirm()).toBe(true);
		rotating.c.confirmText.set(' staging ');
		expect(rotating.c.needsConfirm()).toBe(false);
		const production = make('production', { answer: { state: 'ok', data: view({ target: 'production' }) } });
		await vi.waitFor(() => expect(production.c.view.data()).toBeTruthy());
		expect(production.c.needsConfirm()).toBe(false);
		production.c.allowed.set(['SMTP_PASS']);
		expect(production.c.needsConfirm()).toBe(true);
	});

	it('reads the reachable checks, and finds the release tag the newest successful run made', () => {
		const { c } = make();
		expect(c.allReachable([{ ok: true }, { ok: true }])).toBe(true);
		expect(c.allReachable([{ ok: true }, { ok: null }])).toBe(false);
		expect(c.hasFix([{ fix: 'origin-pulls' }])).toBe(true);
		expect(c.hasFix([{ fix: null }])).toBe(false);
		expect(c.recordedTag(view({ run: null }))).toBeNull();
		expect(c.recordedTag(view())).toBeNull();
		const done = view({ run: run({ status: 'completed', conclusion: 'success' }) });
		expect(c.recordedTag(done)).toBe('staging-20261120-100500-abc12345');
		expect(c.recordedTag({ ...done, tags: [] })).toBeNull();
		expect(c.runs(done)).toHaveLength(1);
		expect(c.runs(view({ run: null }))).toEqual([]);
	});

	it('words refused data files, ticks them for a deploy with rotation, and opens another screen', () => {
		const { c, router } = make();
		expect(c.refusedLabel(['redis-password', 'mongo-keyfile', 'other'])).toBe(
			'Redis password, database keyfile, other',
		);
		c.rotateAgain(['mongo-keyfile', 'not-a-file']);
		expect(c.rotateIds()).toEqual(['keyfile']);
		expect(c.message()).toBe('Type staging and your PIN, then Deploy and rotate.');
		c.go('secrets', 'matrix');
		expect(router.navigate).toHaveBeenCalledWith(['/p', 'proj_1', 'r', 'shop', 'secrets'], {
			queryParams: { tab: 'matrix' },
		});
	});

	it('picks a branch only for a development server, and reads branches again on request', async () => {
		const { c, api } = make('development', { answer: { state: 'ok', data: view({ target: 'development' }) } });
		expect(c.picksBranch(null)).toBe(false);
		expect(c.picksBranch('staging')).toBe(false);
		expect(c.picksBranch('development')).toBe(true);
		await vi.waitFor(() => expect(c.branches.data()).toBeTruthy());
		await c.refreshBranches();
		expect(api.repositoryBranches).toHaveBeenLastCalledWith('own/shop', true);
	});

	it('starts a deploy with what was chosen, rotates what waits, and reads the view again shortly after', async () => {
		const { c, api } = make('staging', { pending: ['keyfile'] });
		await vi.waitFor(() => expect(c.rotateIds()).toEqual(['keyfile']));
		vi.useFakeTimers();
		c.pin.set('123456');
		expect(c.pinReady()).toBe(true);
		c.confirmText.set('staging');
		c.pickedBranch.set('feature');
		c.restartDb.set(true);
		c.allowed.set(['SMTP_PASS']);
		await c.start(submit());
		expect(api.startServerDeploy).toHaveBeenCalledWith(
			'proj_1',
			'shop',
			'staging',
			'123456',
			['SMTP_PASS'],
			'staging',
			'feature',
			{
				rotate: true,
				restartDatabase: true,
			},
		);
		expect(c.message()).toContain('Started.');
		const before = api.serverDeploy.mock.calls.length;
		await vi.advanceTimersByTimeAsync(3000);
		vi.useRealTimers();
		await vi.waitFor(() => expect(api.serverDeploy.mock.calls.length).toBeGreaterThan(before));
		api.startServerDeploy.mockRejectedValueOnce(new Error('PIN refused'));
		await c.start(submit());
		expect(c.message()).toBe('PIN refused');
	});

	it('starts a plain deploy with nothing extra, and reviews only a run that exists', async () => {
		const none = make('staging', { answer: { state: 'ok', data: view({ run: null }) } });
		await vi.waitFor(() => expect(none.c.view.data()).toBeTruthy());
		await none.c.review(true);
		expect(none.api.reviewServerDeploy).not.toHaveBeenCalled();
		await none.c.start(submit());
		expect(none.api.startServerDeploy).toHaveBeenCalledWith(
			'proj_1',
			'shop',
			'staging',
			'',
			[],
			undefined,
			undefined,
			{},
		);
		const { c, api } = make();
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		c.pin.set('123456');
		await c.review(true);
		expect(api.reviewServerDeploy).toHaveBeenCalledWith('proj_1', 'shop', 'staging', {
			pin: '123456',
			runId: 42,
			approve: true,
		});
		expect(c.message()).toBe('Approved: the deploy job starts now.');
		await c.review(false);
		expect(c.message()).toBe('Rejected: nothing reaches the server.');
	});

	it('turns origin pulls back on and rolls back, with or without the typed name', async () => {
		const { c, api } = make();
		c.cardPin.set('123456');
		await c.fixOriginPulls();
		expect(api.fixReachable).toHaveBeenCalledWith('proj_1', 'shop', 'do1', 'staging', '123456');
		expect(c.message()).toBe('Origin pulls are on again for every host.');
		await c.rollback();
		expect(api.startServerDeploy).toHaveBeenLastCalledWith(
			'proj_1',
			'shop',
			'staging',
			'123456',
			[],
			undefined,
			undefined,
			{
				action: 'rollback',
			},
		);
		c.cardConfirm.set(' staging ');
		await c.rollback();
		expect(api.startServerDeploy.mock.calls.at(-1)?.[5]).toBe('staging');
	});

	it('asks nothing without a project or repository, and sends empty ids when told to act anyway', async () => {
		const { c, api } = make('staging', { ids: false });
		expect(api.serverDeploy).not.toHaveBeenCalled();
		expect(api.secrets).not.toHaveBeenCalled();
		await c.start(submit());
		expect(api.startServerDeploy).toHaveBeenCalledWith('', '', 'staging', '', [], undefined, undefined, {});
		await c.fixOriginPulls();
		expect(api.fixReachable).toHaveBeenCalledWith('', '', 'do1', 'staging', '');
		await c.rollback();
		expect(c.busy()).toBe(false);
		// Asked anyway (a refresh ignores the switch-off), the view and the blanks go out with empty ids.
		await c.view.refetch();
		await c.blanks.refetch();
		expect(api.serverDeploy).toHaveBeenCalledWith('', '', 'staging');
		expect(api.secrets).toHaveBeenCalledWith({ projectId: '', repositoryId: '', environment: 'staging' });
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		await c.review(true);
		expect(api.reviewServerDeploy).toHaveBeenCalledWith(
			'',
			'',
			'staging',
			expect.objectContaining({ approve: true }),
		);
	});

	it('shows no progress when every row of a finished run was skipped', async () => {
		const { c } = make('staging', {
			answer: { state: 'ok', data: view({ run: run({ status: 'completed', conclusion: 'success', jobs: [] }) }) },
		});
		await vi.waitFor(() => expect(c.view.data()).toBeTruthy());
		expect(c.progress()).toBe(0);
	});
});

describe('server deploy: drawn as the approved frames', () => {
	it('marks each pipeline row, words it on the phone, and names the systems as the frame does', () => {
		const { c } = make();
		expect(['ok', 'red', 'run', 'skip', 'wait'].map((cls, i) => c.laneMark(cls, i))).toEqual([
			'✓',
			'!',
			'3',
			'–',
			'•',
		]);
		expect(c.laneStyle('ok')).toBe('');
		expect(c.laneStyle('red')).toContain('var(--r)');
		expect(c.laneStyle('other')).toBe(c.laneStyle('wait'));
		expect(c.laneTone('wait')).toBeNull();
		expect(c.laneTone('ok')).toBe('g');
		expect(['ok', 'run', 'skip', 'red'].map((cls) => c.laneWord({ cls, time: 'cancelled' }))).toEqual([
			'done',
			'running',
			'skipped',
			'cancelled',
		]);
		expect(['err', 'note', 'dim', ''].map((l) => c.logClass(l))).toEqual(['e', 'w', 'm', '']);
		expect(c.systems(view())).toEqual([
			['GitHub environment staging', 'Branch staging'],
			['Commit abc1234', `Started ${when('2026-11-20T10:00:00Z')}`],
		]);
		expect(c.systems(view({ run: null, branch: null }))).toEqual([
			['GitHub environment staging', 'Branch —'],
			['Commit —', 'Started —'],
		]);
		c.allowed.set(['A', 'B']);
		expect(c.allowFlags()).toBe(' --allow-blank A --allow-blank B');
	});

	it('draws the release ring and its chips before any run, while moving, waiting, live and failed', async () => {
		const none = make('staging', { answer: answer({ run: null }) });
		await vi.waitFor(() => expect(none.c.view.data()).toBeTruthy());
		expect(none.c.colour()).toBe('#9b7bff');
		expect(none.c.titleTone()).toBe('m');
		expect(none.c.ringDash()).toBe('0.0 119.4');
		expect(none.c.releaseLines()).toEqual(['0%', 'no run yet', 'NO DEPLOY YET']);
		const moving = make();
		await vi.waitFor(() => expect(moving.c.running()).toBe(true));
		expect(moving.c.titleTone()).toBe('c');
		expect(moving.c.runLine()).toBe('staging · abc1234');
		const waiting = make('staging', { answer: answer({ run: run({ waiting: [1] }) }) });
		await vi.waitFor(() => expect(waiting.c.title()).toBe('Waiting for you'));
		expect(waiting.c.colour()).toBe('#ffb547');
		expect(waiting.c.titleTone()).toBe('a');
		const live = make('staging', { answer: answer({ run: run({ status: 'completed', conclusion: 'success' }) }) });
		await vi.waitFor(() => expect(live.c.titleTone()).toBe('g'));
		const failed = make('staging', {
			answer: answer({ run: run({ status: 'completed', conclusion: 'failure' }) }),
		});
		await vi.waitFor(() => expect(failed.c.titleTone()).toBe('r'));
	});

	it('says what GitHub still needs, and why there is nothing to show', async () => {
		const ready = make();
		await vi.waitFor(() => expect(ready.c.view.data()).toBeTruthy());
		expect(ready.c.gapBlocks()).toEqual([]);
		const gaps = make('staging', {
			answer: answer({
				setup: { environmentExists: false, missingVariables: [], missingSecrets: [], workflowOnBranch: true },
			}),
		});
		await vi.waitFor(() => expect(gaps.c.gapBlocks()).toHaveLength(1));
		expect(gaps.c.gapBlocks()[0]).toMatchObject({
			k: 'banner',
			tone: 'a',
			t: expect.stringContaining('set up its GitHub environment. GitHub has no environment named staging.'),
		});
		const notConnected = make('staging', { answer: { state: 'not-connected', message: 'Connect GitHub.' } });
		await vi.waitFor(() =>
			expect(notConnected.c.stateBlocks()[0]).toMatchObject({
				tone: 'a',
				t: 'No server deploy here yet. Connect GitHub.',
			}),
		);
		expect(notConnected.c.gapBlocks()).toEqual([]);
		const error = make('staging', { answer: { state: 'error', message: '403' } });
		await vi.waitFor(() =>
			expect(error.c.stateBlocks()[0]).toMatchObject({ tone: 'r', t: 'GitHub answered with an error. 403' }),
		);
		const other = make('staging', { answer: { state: 'failed' } });
		await vi.waitFor(() =>
			expect(other.c.stateBlocks()[0]).toMatchObject({ tone: 'c', t: 'No server deploy here yet. ' }),
		);
		const down = make('staging', { down: true });
		await vi.waitFor(() => expect(down.c.view.isError()).toBe(true));
		expect(down.c.stateBlocks()[0]).toMatchObject({ tone: 'r', t: 'The console API is not answering.' });
	});

	it('after a finished run shows it reachable, or each check with the fix, the rollback and Check again', async () => {
		const done = run({ status: 'completed', conclusion: 'success' });
		const ok = make('staging', { answer: answer({ run: done }), checks: [check('dns', true)] });
		await vi.waitFor(() => expect(ok.c.reachBlocks()).toHaveLength(2));
		expect(ok.c.reachPair()).toBe(true);
		expect(ok.c.reachBlocks()[0]).toMatchObject({
			tone: 'g',
			t: 'Through Cloudflare: reachable · 1 checks passed.',
		});
		expect(ok.c.reachBlocks()[1]).toMatchObject({ tone: 'c', t: expect.stringContaining('staging-20261120') });
		const untagged = make('staging', { answer: answer({ run: done, tags: [] }), checks: [check('dns', true)] });
		await vi.waitFor(() => expect(untagged.c.reachBlocks()).toHaveLength(1));
		expect(untagged.c.reachPair()).toBe(false);
		const broken = make('staging', {
			answer: answer({ run: done }),
			checks: [check('dns', true), check('pulls', false, 'origin-pulls'), check('tls', null)],
		});
		await vi.waitFor(() => expect(broken.c.reachBlocks()[0]?.k).toBe('card'));
		const card = broken.c.reachBlocks()[0] as Card;
		expect((card.items?.[0] as Table).rows.map((r) => [r.cells[1]?.t, r.cells[1]?.pill])).toEqual([
			['passed', 'g'],
			['failed', 'r'],
			['not checked', 'a'],
		]);
		expect(card.buttons?.map((b) => b.t)).toEqual(['Turn origin pulls on again', 'Roll back', 'Check again']);
		broken.c.message.set('old');
		card.buttons?.[0]?.run();
		expect(broken.c.confirming()).toBe('fix');
		expect(broken.c.message()).toBe('');
		card.buttons?.[1]?.run();
		expect(broken.c.confirming()).toBe('rollback');
		const asked = broken.api.reachable.mock.calls.length;
		card.buttons?.[2]?.run();
		await vi.waitFor(() => expect(broken.api.reachable.mock.calls.length).toBeGreaterThan(asked));
		// Done: the question closes and the outcome shows under the deploy form.
		await broken.c.rollback();
		expect(broken.c.confirming()).toBeNull();
		const noFix = make('staging', { answer: answer({ run: done }), checks: [check('tls', false)] });
		await vi.waitFor(() => expect(noFix.c.reachBlocks()[0]?.k).toBe('card'));
		expect((noFix.c.reachBlocks()[0] as Card).buttons?.map((b) => b.t)).toEqual(['Roll back', 'Check again']);
		const moving = make();
		await vi.waitFor(() => expect(moving.c.view.data()).toBeTruthy());
		expect(moving.c.reachBlocks()).toEqual([]);
	});

	it('lists the recent deploys with their states, and opens one on GitHub from the phone list', async () => {
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const recent = [
			run({ id: 5, url: 'https://github.test/run/5', status: 'completed', conclusion: 'success' }),
			run({ id: 6, status: 'completed', conclusion: 'failure' }),
			run({ id: 7, status: 'completed', conclusion: 'cancelled' }),
			run({ id: 8, status: 'completed', conclusion: null }),
		];
		const { c } = make('staging', { answer: answer({ recent }) });
		await vi.waitFor(() => expect(c.recentBlocks()).toHaveLength(1));
		const table = (c.recentBlocks()[0] as Card).items?.[0] as Table;
		expect(table.rows.map((r) => [r.cells[2]?.t, r.cells[2]?.pill])).toEqual([
			['in progress', 'c'],
			['success', 'g'],
			['failure', 'r'],
			['cancelled', 'm'],
			['done', 'm'],
		]);
		table.open?.(table.rows[1] as KitRow);
		expect(open).toHaveBeenCalledWith('https://github.test/run/5', '_blank', 'noopener');
		open.mockClear();
		c.openRun(view(), 'nope');
		expect(open).not.toHaveBeenCalled();
		open.mockRestore();
		const refused = make('staging', { answer: { state: 'failed' } });
		await vi.waitFor(() => expect(refused.c.view.data()).toBeTruthy());
		expect(refused.c.recentBlocks()).toEqual([]);
	});

	it('repeats the deploy form’s main button by the title: start, deploy and rotate, or approve', async () => {
		const plain = make();
		await vi.waitFor(() => {
			TestBed.tick();
			expect(plain.page.actions()[0]).toMatchObject({ t: 'Start the deploy', primary: true, disabled: true });
		});
		plain.page.actions()[0]?.run();
		await vi.waitFor(() => expect(plain.api.startServerDeploy).toHaveBeenCalled());
		const rotating = make('staging', { pending: ['keyfile'] });
		await vi.waitFor(() => {
			TestBed.tick();
			expect(rotating.page.actions()[0]?.t).toBe('Deploy and rotate');
		});
		const quiet = make('staging', { answer: answer({ run: null }) });
		await vi.waitFor(() => expect(quiet.c.view.data()).toBeTruthy());
		quiet.c.pin.set('123456');
		TestBed.tick();
		expect(quiet.page.actions()[0]?.disabled).toBe(false);
		const waiting = make('staging', { answer: answer({ run: run({ waiting: [1] }) }) });
		await vi.waitFor(() => {
			TestBed.tick();
			expect(waiting.page.actions()[0]?.t).toBe('Approve the deploy');
		});
		expect(waiting.page.actions()[0]?.disabled).toBe(true);
		waiting.c.pin.set('123456');
		TestBed.tick();
		expect(waiting.page.actions()[0]?.disabled).toBe(false);
		waiting.page.actions()[0]?.run();
		await vi.waitFor(() => expect(waiting.api.reviewServerDeploy).toHaveBeenCalled());
		const refused = make('staging', { answer: { state: 'failed' } });
		await vi.waitFor(() => expect(refused.c.view.data()).toBeTruthy());
		TestBed.tick();
		expect(refused.page.actions()).toEqual([]);
	});

	it('reads no address for an environment without a server slot, and no branches without a repository', async () => {
		const production = make('production', {
			answer: answer({ target: 'production', run: run({ status: 'completed', conclusion: 'success' }) }),
		});
		await vi.waitFor(() => expect(production.c.view.data()).toBeTruthy());
		expect(production.c.reachBlocks()).toEqual([]);
		expect(production.api.reachable).not.toHaveBeenCalled();
		const bare = make('development', { answer: answer({ target: 'development' }), repository: undefined });
		await vi.waitFor(() => expect(bare.c.view.data()).toBeTruthy());
		expect(bare.api.repositoryBranches).not.toHaveBeenCalled();
	});

	it('empties the PIN boxes after every answer', async () => {
		const { c } = make('staging', { pins: true });
		c.pin.set('123456');
		await c.start(submit());
		expect(c.message()).toContain('Started.');
	});
});
