import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { type DeployRun, type ServerDeployView, repositorySchema } from '@saha-textile/release-console-contracts';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ShipCards } from './ship-cards';
import { ConsoleApi } from '../data/console-api';
import { ConsoleState } from '../data/console-state';
import { Viewport } from '../kit/viewport';

const repo = repositorySchema.parse({
	id: 'shop',
	name: 'saha-textile',
	sourceCode: { vendor: 'github', repository: 'o/r', keyId: 'gh' },
	environments: [
		{ name: 'local', label: 'Local' },
		{ name: 'staging', label: 'Staging', cloudId: 'digitalocean' },
		{ name: 'production', label: 'Production', cloudId: 'digitalocean' },
		{ name: 'qa', label: 'QA', cloudId: 'digitalocean' },
	],
	cloud: [{ id: 'digitalocean', vendor: 'digitalocean' }],
});
const AT = { project: { id: 'proj_1', name: 'Saha Textile' }, repo } as never;

const step = (name: string, status = 'completed', conclusion: string | null = 'success') => ({
	name,
	status,
	conclusion,
	startedAt: '2026-12-07T10:00:00Z',
	completedAt: conclusion ? '2026-12-07T10:00:30Z' : null,
});
const job = (name: string, status = 'completed', conclusion: string | null = 'success', steps = [] as unknown[]) => ({
	...step(name, status, conclusion),
	steps,
});
/** The deploy job, signed in and pulling: its release folder written, the way to the server opening. */
const deploying = (env: string) =>
	job(`Deploy to ${env}`, 'in_progress', null, [
		step('Write the release folder'),
		step('Install cloudflared', 'in_progress', null),
	]);
const run = (over: Partial<DeployRun> = {}): DeployRun => ({
	id: 5,
	url: 'https://github.com/o/r/actions/runs/5',
	branch: 'main',
	commit: 'c71d03a',
	status: 'in_progress',
	conclusion: null,
	createdAt: '2026-12-07T10:00:00Z',
	waiting: [],
	jobs: [],
	...over,
});
const view = (environment: string, over: Partial<ServerDeployView> = {}): ServerDeployView => ({
	environment,
	target: null,
	branch: null,
	setup: { environmentExists: true, missingVariables: [], missingSecrets: [], workflowOnBranch: true },
	run: null,
	recent: [],
	failure: null,
	tags: [],
	...over,
});
const TAGS = [
	{ name: 'production-20261206-120000-4b1c9e2a', commit: '4b1c9e2', at: '2026-12-06T12:00:00Z' },
	{ name: 'production-20261201-120000-0123abcd', commit: '0123abc', at: '2026-12-01T12:00:00Z' },
];

function draw(options: { at?: unknown; passkey?: boolean; answers?: Record<string, unknown>; compare?: unknown } = {}) {
	localStorage.clear();
	if (options.passkey)
		localStorage.setItem(
			'release-console-device',
			JSON.stringify({ id: 'd'.repeat(22), passkey: true, word: 'Face ID' }),
		);
	const answers: Record<string, unknown> = options.answers ?? {
		staging: {
			state: 'ok',
			readAt: 'x',
			data: view('staging', {
				run: run({ jobs: [job('Images for this commit'), deploying('staging')] }),
				waves: [
					{ number: 1, words: 'data servers', state: 'done', servers: [{ name: 'db-1', state: 'done' }] },
					{ number: 2, words: 'release steps', state: 'done', servers: [{ name: 'app-1', state: 'done' }] },
					{
						number: 3,
						words: 'apps',
						state: 'now',
						servers: [
							{ name: 'app-1', state: 'done' },
							{ name: 'api-2', state: 'now' },
						],
					},
					{ number: 4, words: 'edges', state: 'todo', servers: [{ name: 'web-1', state: 'todo' }] },
				],
			}),
		},
		production: {
			state: 'ok',
			readAt: 'x',
			data: view('production', { run: run({ status: 'waiting', waiting: [41] }), tags: TAGS }),
		},
	};
	const api = {
		serverDeploy: vi.fn(async (_p: string, _r: string, env: string) => {
			const a = answers[env];
			if (a instanceof Error) throw a;
			return a ?? { state: 'not-connected', message: 'No.' };
		}),
		codeCompare: vi.fn(
			async () =>
				options.compare ?? {
					state: 'ok',
					readAt: 'x',
					data: {
						ahead: 6,
						files: {
							files: [
								{ path: 'apps/api/src/main.ts', previous: null },
								{ path: 'docker/production/layouts/production.yaml', previous: null },
							],
						},
					},
				},
		),
		reviewServerDeploy: vi.fn(async () => ({ ok: true })),
		checkOptions: vi.fn(async () => ({ ticket: 't'.repeat(20), options: {} })),
	};
	const router = { navigate: vi.fn(async () => true) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
		],
	});
	TestBed.inject(Viewport).phone.set(true);
	const f = TestBed.createComponent(ShipCards);
	f.componentRef.setInput('place', options.at === undefined ? AT : options.at);
	const render = () => {
		f.detectChanges();
		TestBed.inject(ApplicationRef).tick();
	};
	render();
	const el = f.nativeElement as HTMLElement;
	const text = () => (el.textContent ?? '').replace(/\s+/g, ' ');
	return { f, api, router, el, render, text };
}

afterEach(() => localStorage.clear());

describe('the phone’s Ship page (P9)', () => {
	it('draws the approved picture: the approval card, the live deploy, Roll back production', async () => {
		const { el, render, text, api } = draw();
		expect(el.querySelector('.xpb')?.getAttribute('style')).toContain('zoom: 1.41305');
		expect(el.querySelector('h1.xlt')?.textContent?.trim()).toBe('Ship');
		await vi.waitFor(() => {
			render();
			expect(el.querySelector('.xpill.tv')?.textContent).toBe('APPROVAL');
		});
		// Only the environments on a server whose name says a deploy target are read.
		expect(api.serverDeploy.mock.calls.map((c) => c[2])).toEqual(['staging', 'production']);
		await vi.waitFor(() => {
			render();
			expect(text()).toContain('production · 4b1c9e2 → c71d03a · 6 changes · layout changed');
		});
		expect(api.codeCompare).toHaveBeenCalledWith('proj_1', 'shop', '4b1c9e2', 'c71d03a');
		const card = el.querySelector('.xp') as HTMLElement;
		expect(card.getAttribute('style')).toContain('border-color: rgba(155, 123, 255, 0.6)');
		expect(card.querySelector('.xh')?.textContent).toContain('Waiting for you');
		expect(card.querySelector('.xbtn.p')?.textContent?.trim()).toBe('Approve with PIN');
		const live = [...el.querySelectorAll('.xp')][1] as HTMLElement;
		expect(live.querySelector('.xh')?.textContent?.trim()).toBe('Staging · live now');
		const rows = [...live.querySelectorAll('.xev')].map((r) => r.textContent?.replace(/\s+/g, ' ').trim());
		expect(rows).toEqual(['✓1 · data servers', '✓2 · release steps', '◐3 · apps · api-2 starting', '○4 · edges']);
		// The meter is the waves' own share done (deploy-waves.ts).
		expect((live.querySelector('.xmeter i') as HTMLElement).style.width).toMatch(/^\d+%$/);
		const back = [...el.querySelectorAll('span.xbtn')].at(-1) as HTMLElement;
		expect(back.textContent?.trim()).toBe('Roll back production · PIN');
	});

	it('approves with the device check, says why it was refused, and closes', async () => {
		const t = draw();
		await vi.waitFor(() => {
			t.render();
			expect(t.el.querySelector('.xbtn.p')).not.toBeNull();
		});
		(t.el.querySelector('.xbtn.p') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		t.render();
		expect(t.text()).toContain('Approve the deploy');
		expect(t.text()).toContain('production · 4b1c9e2 → c71d03a. The deploy job starts once you approve.');
		t.api.reviewServerDeploy.mockRejectedValueOnce(new Error('Wrong PIN or password.'));
		const type = () => {
			const first = t.el.querySelector('.pinbox input') as HTMLInputElement;
			first.value = '135790';
			first.dispatchEvent(new Event('input'));
		};
		type();
		await vi.waitFor(() => {
			t.render();
			expect(t.el.querySelector('.err')?.textContent).toBe('Wrong PIN or password.');
		});
		type();
		await vi.waitFor(() => expect(t.api.reviewServerDeploy).toHaveBeenCalledTimes(2));
		expect(t.api.reviewServerDeploy).toHaveBeenLastCalledWith('proj_1', 'shop', 'production', {
			pin: '135790',
			runId: 5,
			approve: true,
		});
		const busy = (t.f.componentInstance as unknown as { busy: () => boolean }).busy;
		await vi.waitFor(() => expect(busy()).toBe(false));
		t.render();
		expect(t.text()).not.toContain('Approve the deploy');
		// Cancel, by click or the keyboard, and Escape.
		(t.el.querySelector('.xbtn.p') as HTMLElement).click();
		t.render();
		const cancel = () => [...t.el.querySelectorAll('span.xbtn')].find((b) => b.textContent?.trim() === 'Cancel');
		(cancel() as HTMLElement).click();
		t.render();
		expect(cancel()).toBeUndefined();
		(t.el.querySelector('.xbtn.p') as HTMLElement).click();
		t.render();
		(cancel() as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		t.render();
		expect(cancel()).toBeUndefined();
	});

	it('sends nothing more while an approval is on its way', async () => {
		const t = draw();
		let done: () => void = () => undefined;
		t.api.reviewServerDeploy.mockImplementationOnce(() => new Promise((ok) => (done = () => ok({ ok: true }))));
		const c = t.f.componentInstance as unknown as { approve(w: unknown, pin: string): Promise<void> };
		const w = { env: { name: 'production' }, runId: 5 };
		const first = c.approve(w, '135790');
		await c.approve(w, '135790');
		expect(t.api.reviewServerDeploy).toHaveBeenCalledTimes(1);
		done();
		await first;
	});

	it('opens Ship › Release › Rollback on production, where its name is typed too', async () => {
		const t = draw({ passkey: true });
		await vi.waitFor(() => {
			t.render();
			expect(t.text()).toContain('Roll back production · Face ID');
		});
		expect(t.el.querySelector('.xbtn.p')?.textContent?.trim()).toBe('Approve with Face ID');
		const back = [...t.el.querySelectorAll('span.xbtn')].at(-1) as HTMLElement;
		back.click();
		expect(TestBed.inject(ConsoleState).environment()).toBe('production');
		expect(t.router.navigate).toHaveBeenCalledWith(['/p', 'proj_1', 'r', 'shop', 'rollback'], {
			queryParams: { tab: 'fast' },
		});
		back.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(t.router.navigate).toHaveBeenCalledTimes(2);
	});

	it('shows only the title without a repository, without server environments, or when nothing waits or runs', async () => {
		const none = draw({ at: null });
		expect(none.text().trim()).toBe('Ship');
		expect(none.api.serverDeploy).not.toHaveBeenCalled();
		const bare = draw({ at: { project: { id: 'p' }, repo: { ...repo, environments: [repo.environments[0]] } } });
		expect(bare.api.serverDeploy).not.toHaveBeenCalled();
		const quiet = draw({
			answers: {
				staging: new Error('The console API is not answering.'),
				production: {
					state: 'ok',
					readAt: 'x',
					data: view('production', {
						run: run({ status: 'completed', conclusion: 'success' }),
						tags: TAGS.slice(0, 1),
					}),
				},
			},
		});
		await vi.waitFor(() => expect(quiet.api.serverDeploy).toHaveBeenCalledTimes(2));
		quiet.render();
		expect(quiet.text().trim()).toBe('Ship');
	});

	it('names a first release by its commit alone, and a deploy without a changes read by its commits', async () => {
		const first = draw({
			answers: {
				production: {
					state: 'ok',
					readAt: 'x',
					data: view('production', { run: run({ status: 'waiting', waiting: [41] }) }),
				},
			},
		});
		await vi.waitFor(() => {
			first.render();
			expect(first.text()).toContain('production · c71d03a Approve');
		});
		expect(first.api.codeCompare).not.toHaveBeenCalled();
		const unread = draw({ compare: { state: 'error', message: 'No.' } });
		await vi.waitFor(() => expect(unread.api.codeCompare).toHaveBeenCalled());
		unread.render();
		expect(unread.text()).toContain('production · 4b1c9e2 → c71d03a Approve');
		const one = draw({
			compare: {
				state: 'ok',
				readAt: 'x',
				data: {
					ahead: 1,
					files: { files: [{ path: 'x.yaml', previous: 'docker/production/layouts/production.yaml' }] },
				},
			},
		});
		await vi.waitFor(() => {
			one.render();
			expect(one.text()).toContain('· 1 change · layout changed');
		});
		const same = draw({
			compare: {
				state: 'ok',
				readAt: 'x',
				data: { ahead: 2, files: { files: [{ path: 'a.ts', previous: null }] } },
			},
		});
		await vi.waitFor(() => {
			same.render();
			expect(same.text()).toContain('· 2 changes · layout unchanged');
		});
		// The read belongs to another pair of commits: no words until the right one is read.
		const c = same.f.componentInstance as unknown as { changesOf(w: { from: string; to: string }): string };
		expect(c.changesOf({ from: 'aaaaaaa', to: 'bbbbbbb' })).toBe('');
	});
});
