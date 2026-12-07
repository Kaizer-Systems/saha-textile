import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { DeployWaves, wavePercent, waveRow } from './deploy-waves';
import { ServerDeployScreen } from './server-deploy-screen';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { PageAction } from '../kit/page-action';

import type { DeployWave } from '@saha-textile/release-console-contracts';

/** P9's example: data and steps done, apps under way on its second server, edges to come. */
const WAVES: DeployWave[] = [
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
];

describe('the deploy waves card (brief A7, phone P9)', () => {
	it('words each wave as P9 draws it: ✓ done, ◐ under way with its server, ○ to come, ✗ failed', () => {
		expect(WAVES.map(waveRow)).toEqual([
			{ key: 1, mark: '✓', time: '', tone: '', dot: 'xdot', words: '1 · data servers' },
			{ key: 2, mark: '✓', time: '', tone: '', dot: 'xdot', words: '2 · release steps' },
			{ key: 3, mark: '◐', time: 'tc', tone: 'tc', dot: 'xdot xpulse', words: '3 · apps · api-2 starting' },
			{ key: 4, mark: '○', time: '', tone: 'tm', dot: 'xdot m', words: '4 · edges' },
		]);
		const between = { ...WAVES[2], servers: [{ name: 'app-1', state: 'done' }] } as DeployWave;
		expect(waveRow(between).words).toBe('3 · apps');
		const failed: DeployWave = {
			number: 3,
			words: 'apps',
			state: 'failed',
			servers: [{ name: 'web-1', state: 'failed' }],
		};
		expect(waveRow(failed)).toEqual({
			key: 3,
			mark: '✗',
			time: 'tr',
			tone: 'tr',
			dot: 'xdot r',
			words: '3 · apps · web-1 failed',
		});
		// P9's 62%: two waves done, the third half way.
		expect([wavePercent(WAVES), wavePercent([])]).toEqual([62, 0]);
		// From the job's steps, before the log names servers: done whole, under way half, to come empty.
		const live = (state: DeployWave['state']): DeployWave => ({
			number: 1,
			words: 'data servers',
			state,
			servers: [],
		});
		expect(wavePercent([live('done'), live('now'), live('todo'), live('failed')])).toBe(37);
	});

	it('writes a failed wave read from the job’s steps as its own line, never “undefined failed” (review R3 #8)', () => {
		expect(waveRow({ number: 3, words: 'apps', state: 'failed', servers: [] })).toEqual({
			key: 3,
			mark: '✗',
			time: 'tr',
			tone: 'tr',
			dot: 'xdot r',
			words: '3 · apps failed',
		});
	});

	it('draws the card with its heading, lines and meter, and nothing without waves', () => {
		TestBed.resetTestingModule();
		const fixture = TestBed.createComponent(DeployWaves);
		fixture.detectChanges();
		expect((fixture.nativeElement as HTMLElement).querySelector('.xp')).toBeNull();
		fixture.componentRef.setInput('waves', WAVES);
		fixture.componentRef.setInput('heading', 'Staging · live now');
		fixture.detectChanges();
		const el = fixture.nativeElement as HTMLElement;
		expect(el.querySelector('.xh')?.textContent).toBe('Staging · live now');
		const lines = [...el.querySelectorAll('.xev')];
		expect(lines.map((l) => l.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
			'✓1 · data servers',
			'✓2 · release steps',
			'◐3 · apps · api-2 starting',
			'○4 · edges',
		]);
		const busy = lines[2]?.querySelector('.xdot') as HTMLElement;
		expect([busy.className, busy.style.background]).toEqual(['xdot xpulse', 'var(--c)']);
		expect((lines[0]?.querySelector('.xdot') as HTMLElement).style.background).toBe('');
		expect((el.querySelector('.xmeter i') as HTMLElement).style.width).toBe('62%');
	});
});

describe('Live deploy shows the waves under its heading', () => {
	function screen(environment: string, run: unknown, environments: unknown[] | null) {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				PageAction,
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: Router, useValue: { navigate: vi.fn() } },
				{
					provide: ConsoleApi,
					useValue: {
						serverDeploy: vi.fn(async () => ({
							state: 'ok',
							data: {
								environment,
								target: 'staging',
								branch: 'staging',
								setup: {
									environmentExists: true,
									missingVariables: [],
									missingSecrets: [],
									workflowOnBranch: true,
								},
								run,
								recent: [],
								failure: null,
								waves: WAVES,
								tags: [],
							},
						})),
					},
				},
				{
					provide: ConsoleContext,
					useValue: {
						projectId: () => 'p',
						repoId: () => 'r',
						repo: () => (environments ? { environments, sourceCode: { repository: 'own/shop' } } : null),
					},
				},
			],
		});
		TestBed.overrideComponent(ServerDeployScreen, {
			set: {
				imports: [DeployWaves],
				template:
					'<rc-deploy-waves [waves]="$any(view.data())?.data?.waves ?? []" [heading]="wavesHeading()" />',
			},
		});
		const fixture = TestBed.createComponent(ServerDeployScreen);
		fixture.componentRef.setInput('environment', environment);
		fixture.detectChanges();
		return {
			fixture,
			heading: () => (fixture.componentInstance as unknown as { wavesHeading: () => string }).wavesHeading(),
		};
	}
	const run = (status: string, conclusion: string | null) => ({
		id: 1,
		url: '',
		branch: 'staging',
		commit: 'abc1234',
		status,
		conclusion,
		createdAt: '2026-12-07T10:00:00Z',
		waiting: [],
		jobs: [],
	});

	it('names the environment and how far the run is: live now, live, or put back', async () => {
		const going = screen('staging', run('in_progress', null), [{ name: 'staging', label: 'Staging' }]);
		await vi.waitFor(() => {
			going.fixture.detectChanges();
			expect((going.fixture.nativeElement as HTMLElement).querySelector('.xh')?.textContent).toBe(
				'Staging · live now',
			);
		});
		const live = screen('staging', run('completed', 'success'), [{ name: 'staging', label: 'Staging' }]);
		await vi.waitFor(() => expect(live.heading()).toBe('Staging · live'));
		const back = screen('staging', run('completed', 'failure'), [{ name: 'other', label: 'Other' }]);
		await vi.waitFor(() => expect(back.heading()).toBe('staging · put back'));
	});

	it('uses the environment’s name when the repository is not read yet', async () => {
		const bare = screen('production', run('completed', 'failure'), null);
		await vi.waitFor(() => expect(bare.heading()).toBe('production · put back'));
	});
});
