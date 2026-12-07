import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DoJobsScreen } from './do-jobs';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';

import type { KitBlock, KitItem, KitRow } from '../kit/blocks';
import type { Droplet, DropletJob, DropletJobStep } from '@saha-textile/release-console-contracts';

/** The screen's members these tests use (protected on the component). */
interface Screen {
	job: { data: () => unknown };
	droplets: { data: () => unknown };
	tags: { isSuccess: () => boolean };
	removable: () => Droplet[];
	message: () => string;
	tagOf(j: DropletJob): string | null;
	askTag(j: DropletJob): boolean;
	ownServer(j: DropletJob): boolean;
	noDeploy(j: DropletJob): boolean;
	dismiss(j: DropletJob): void;
	destroy(d: Droplet): Promise<void>;
	fix(environment: string, kind: 'finish' | 'renew'): Promise<void>;
	addresses(j: DropletJob): string;
	jobs: { data: () => unknown };
	tokens: { data: () => unknown };
	picked: () => Droplet | null;
	fixing: () => { environment: string; kind: string; name: string } | null;
	pin: { set(v: string): void };
	destroyBlocks: () => KitBlock[];
	listBlocks: () => KitBlock[];
	ask(environment: string, kind: 'finish' | 'renew', name: string): void;
	stepMark(s: DropletJobStep, i: number): string;
	stepStyle(s: DropletJobStep): string;
	projectId: () => string;
	doing(j: DropletJob): string;
	kindLabel(j: DropletJob): string;
	firstDeploy(j: DropletJob): void;
	percent(j: DropletJob): number;
	current(j: DropletJob): string;
	secs(ms: number): string;
	took(j: DropletJob): string;
}
type Card = Extract<KitBlock, { k: 'card' }>;
type Table = Extract<KitItem, { k: 'table' }>;
const step = (state: DropletJobStep['state']) => ({ key: state, label: state, detail: '', state, ms: null });

const job = (over: Partial<DropletJob> = {}): DropletJob =>
	({
		id: 'job_1',
		kind: 'create',
		state: 'done',
		dropletId: 7,
		environment: 'staging',
		ipv4: null,
		ipv6: null,
		privateIp: null,
		steps: [],
		...over,
	}) as unknown as DropletJob;
const droplet = (id: number, name: string, tags: string[]) => ({ id, name, tags }) as unknown as Droplet;

function make(options: { tab?: string; jobId?: string; jobs?: DropletJob[]; tokens?: unknown[]; ids?: boolean } = {}) {
	const api = {
		dropletJob: vi.fn(async () => job()),
		dropletJobs: vi.fn(async () => options.jobs ?? []),
		droplets: vi.fn(async () => ({
			state: 'ok',
			data: [
				droplet(1, 'web-1', ['proj_1']),
				droplet(2, 'web-prod', ['proj_1']),
				droplet(3, 'web-3', ['proj_1', 'production']),
				droplet(4, 'other', ['proj_9']),
			],
		})),
		envTags: vi.fn(async () => ({ 'do:droplet:8': 'staging' })),
		deployTokens: vi.fn(async () => options.tokens ?? []),
		destroyDroplet: vi.fn(async () => job({ id: 'job_2' })),
		serverFix: vi.fn(async () => job({ id: 'job_3' })),
	};
	const router = { navigate: vi.fn(async () => true) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
			{
				provide: ActivatedRoute,
				useValue: { queryParamMap: of(convertToParamMap(options.jobId ? { job: options.jobId } : {})) },
			},
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => (options.ids === false ? null : 'proj_1'),
					repoId: () => (options.ids === false ? null : 'shop'),
					repo: () => (options.ids === false ? undefined : { cloud: [{ id: 'c1', vendor: 'digitalocean' }] }),
				},
			},
		],
	});
	TestBed.overrideComponent(DoJobsScreen, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(DoJobsScreen);
	if (options.tab) fixture.componentRef.setInput('tab', options.tab);
	fixture.detectChanges();
	return { c: fixture.componentInstance as unknown as Screen, api, router };
}

afterEach(() => {
	sessionStorage.clear();
});

describe('the droplet jobs screen', () => {
	it('follows the job in the address, and lists only this project’s droplets that are not production', async () => {
		const following = make({ jobId: 'job_1' });
		await vi.waitFor(() => expect(following.c.job.data()).toBeTruthy());
		expect(following.api.dropletJob).toHaveBeenCalledWith('proj_1', 'shop', 'c1', 'job_1');
		const destroy = make({ tab: 'destroy' });
		await vi.waitFor(() => expect(destroy.c.droplets.data()).toBeTruthy());
		expect(destroy.c.removable().map((d) => d.id)).toEqual([1]);
	});

	it('asks once for a finished create’s environment, unless tagged or cancelled, and remembers the cancel', async () => {
		const { c } = make();
		expect(c.tagOf(job({ dropletId: null as unknown as number }))).toBeNull();
		expect(c.askTag(job())).toBe(false);
		await vi.waitFor(() => expect(c.tags.isSuccess()).toBe(true));
		expect(c.tagOf(job({ dropletId: 8 }))).toBe('staging');
		expect(c.tagOf(job())).toBeNull();
		expect(c.askTag(job())).toBe(true);
		expect(c.askTag(job({ kind: 'destroy' }))).toBe(false);
		// The console's own server has no environment to tag (tools brief).
		expect(c.askTag(job({ environment: 'tools' }))).toBe(false);
		expect(c.ownServer(job({ environment: 'tools' }))).toBe(true);
		expect(c.ownServer(job())).toBe(false);
		// No First deploy or Finish setup for the console's own server or a layout's server (layout-server brief
		// LS3 A); a layout's server still belongs to its environment, so its tag is asked.
		expect(c.noDeploy(job({ environment: 'tools' }))).toBe(true);
		expect(c.noDeploy(job({ environment: 'production', layoutServer: 'db-2' }))).toBe(true);
		expect(c.noDeploy(job())).toBe(false);
		expect(c.askTag(job({ environment: 'production', layoutServer: 'db-2' }))).toBe(true);
		expect(c.askTag(job({ state: 'running' }))).toBe(false);
		expect(c.askTag(job({ dropletId: 8 }))).toBe(false);
		c.dismiss(job());
		expect(c.askTag(job())).toBe(false);
		expect(sessionStorage.getItem('rc-env-tag-dismissed')).toBe('["job_1"]');
	});

	it('reads back the cancels it kept, and starts afresh from anything else', () => {
		sessionStorage.setItem('rc-env-tag-dismissed', '["job_1", 3]');
		expect(make().c.askTag(job())).toBe(false);
		sessionStorage.setItem('rc-env-tag-dismissed', '{"job_1": true}');
		const notAList = make();
		sessionStorage.setItem('rc-env-tag-dismissed', 'not json');
		const broken = make();
		for (const c of [notAList.c, broken.c]) expect(c.tagOf(job())).toBeNull();
	});

	it('says why a destroy or a fix was refused, also when nothing answered', async () => {
		const { c, api, router } = make({ tab: 'destroy' });
		await c.destroy(droplet(1, 'web-1', []));
		expect(router.navigate).toHaveBeenCalledWith([], {
			queryParams: { tab: 'creating', job: 'job_2' },
			queryParamsHandling: 'merge',
		});
		api.destroyDroplet.mockRejectedValueOnce(new Error('Wrong PIN'));
		await c.destroy(droplet(1, 'web-1', []));
		expect(c.message()).toBe('Wrong PIN');
		api.destroyDroplet.mockRejectedValueOnce('down');
		await c.destroy(droplet(1, 'web-1', []));
		expect(c.message()).toBe('The console API did not answer.');
		api.serverFix.mockRejectedValueOnce('down');
		await c.fix('staging', 'renew');
		expect(c.message()).toBe('The console API did not answer.');
	});

	it('writes a server’s addresses, with the private one marked, or a dash for none', () => {
		const { c } = make();
		expect(c.addresses(job())).toBe('—');
		expect(c.addresses(job({ ipv4: '203.0.113.5', privateIp: '10.0.0.2' }))).toBe('203.0.113.5 · private 10.0.0.2');
	});

	it('lists the servers that may be destroyed as the approved frame, each opening the destroy question', async () => {
		const { c } = make({ tab: 'destroy' });
		const empty = (c.destroyBlocks()[0] as Card).items?.[0] as Table;
		expect(empty.empty).toBe('No staging or development droplet tagged proj_1.');
		await vi.waitFor(() => expect(c.removable()).toHaveLength(1));
		const table = (c.destroyBlocks()[0] as Card).items?.[0] as Table;
		expect(table.rows[0]?.sel).toBe(false);
		table.rows[0]?.cells[5]?.act?.();
		expect(c.picked()?.id).toBe(1);
		expect(((c.destroyBlocks()[0] as Card).items?.[0] as Table).rows[0]?.sel).toBe(true);
	});

	it('shows the jobs since the console started, or the frame’s empty state, and each deploy token to renew', async () => {
		const none = make();
		await vi.waitFor(() => expect(none.c.jobs.data()).toBeTruthy());
		expect((none.c.listBlocks()[0] as Card).empty).toEqual({
			title: 'No server is being created or destroyed.',
			text: 'Start from Create droplet.',
		});
		expect(none.c.listBlocks()).toHaveLength(1);
		const day = 86_400_000;
		const { c, router } = make({
			jobs: [job({ id: 'job_7', name: 'web-7', startedAt: new Date().toISOString() } as Partial<DropletJob>)],
			tokens: [
				{ environment: 'staging', name: 'web-7', expiresAt: new Date(Date.now() + 5 * day).toISOString() },
				{ environment: 'development', name: 'web-8', expiresAt: new Date(Date.now() + 90 * day).toISOString() },
				{ environment: 'development', name: 'web-9', expiresAt: null },
			],
		});
		await vi.waitFor(() => expect(c.listBlocks()).toHaveLength(2));
		const jobs = (c.listBlocks()[0] as Card).items?.[0] as Table;
		expect(jobs.rows[0]?.cells.map((x) => x.t).slice(0, 1)).toEqual(['Create web-7']);
		expect(jobs.rows[0]?.cells[2]?.pill).toBe('g');
		jobs.rows[0]?.cells[3]?.act?.();
		jobs.open?.(jobs.rows[0] as KitRow);
		expect(router.navigate).toHaveBeenCalledTimes(2);
		expect(router.navigate).toHaveBeenLastCalledWith([], {
			queryParams: { tab: 'creating', job: 'job_7' },
			queryParamsHandling: 'merge',
		});
		const tokens = (c.listBlocks()[1] as Card).items?.[0] as Table;
		expect(tokens.rows.map((r) => [r.cells[1]?.t.startsWith('ends '), r.cells[2]?.t, r.cells[2]?.pill])).toEqual([
			[true, 'renew it now', 'a'],
			[true, 'in date', 'g'],
			[false, 'no end date', 'g'],
		]);
		tokens.rows[0]?.cells[3]?.act?.();
		expect(c.fixing()).toEqual({ environment: 'staging', kind: 'renew', name: 'web-7' });
		await c.fix('staging', 'renew');
		expect(c.fixing()).toBeNull();
		expect(router.navigate).toHaveBeenLastCalledWith([], {
			queryParams: { tab: 'creating', job: 'job_3' },
			queryParamsHandling: 'merge',
		});
	});

	it('marks each step of a job: done, failed, running, queued and skipped', () => {
		const { c } = make();
		const states: DropletJobStep['state'][] = ['done', 'failed', 'running', 'queued', 'skipped'];
		expect(states.map((s, i) => c.stepMark(step(s), i))).toEqual(['✓', '!', '3', '4', '–']);
		expect(c.stepStyle(step('done'))).toBe('');
		expect(c.stepStyle(step('failed'))).toContain('var(--r)');
		c.ask('staging', 'finish', 'web-1');
		expect(c.fixing()).toEqual({ environment: 'staging', kind: 'finish', name: 'web-1' });
	});

	it('words a job: what it was doing, how far it got, the step now running, and how long it took', () => {
		const { c, router } = make();
		const kinds = ['create', 'destroy', 'finish', 'renew'] as const;
		expect(kinds.map((kind) => c.doing(job({ kind })))).toEqual([
			'Creating',
			'Destroying',
			'Finishing setup of',
			'Renewing the token of',
		]);
		expect(kinds.map((kind) => c.kindLabel(job({ kind })))).toEqual([
			'Create',
			'Destroy',
			'Finish setup',
			'Renew token',
		]);
		expect(c.percent(job())).toBe(0);
		const steps = [step('done'), step('skipped'), step('running'), step('queued')];
		expect(c.percent(job({ steps }))).toBe(50);
		expect(c.current(job({ steps }))).toBe('running');
		expect(c.current(job())).toBe('starting');
		expect([500, 5000, 125_000].map((ms) => c.secs(ms))).toEqual(['500 ms', '5 s', '2 min 5 s']);
		expect(
			c.took(
				job({ startedAt: '2026-11-20T10:00:00Z', finishedAt: '2026-11-20T10:00:05Z' } as Partial<DropletJob>),
			),
		).toBe('5 s');
		expect(c.took(job({ startedAt: new Date(Date.now() - 2000).toISOString(), finishedAt: null }))).toMatch(/ s$/);
		c.firstDeploy(job());
		expect(router.navigate).toHaveBeenCalledWith(['/p', 'proj_1', 'r', 'shop', 'deploy'], {
			queryParams: { tab: 'staging' },
		});
	});

	it('says a refused fix in the API’s words, and asks nothing without a project, repository or slot', async () => {
		const { c, api } = make();
		api.serverFix.mockRejectedValueOnce(new Error('Wrong PIN'));
		await c.fix('staging', 'finish');
		expect(c.message()).toBe('Wrong PIN');
		const bare = make({ ids: false });
		expect(bare.c.projectId()).toBe('');
		await bare.c.fix('staging', 'renew');
		expect(bare.api.serverFix).toHaveBeenCalledWith('', '', '', expect.objectContaining({ kind: 'renew' }));
		expect(bare.api.dropletJobs).not.toHaveBeenCalled();
	});
});
