import { describe, expect, it } from 'vitest';

import { deployRunSchema, deployWavesFromSteps, deployWavesOf, serverDeployViewSchema } from './server-deploy.js';

const T = '2026-12-07T10:00:00.1234567Z ';

describe('deployWavesOf (brief A7, P9: each server’s wave, from deploy-layout.sh’s markers)', () => {
	it('lists the waves to come, then ticks each server through', () => {
		const lines = [
			`${T}Sending db-1 its release`,
			`${T}Waves: 1 · data servers: db-1 | 2 · release steps: app-1 | 3 · apps: app-1, web-1 | 4 · edges: web-1`,
			`${T}Wave 1 · data servers · db-1: starting`,
			`${T}Wave 1 · data servers · db-1: done`,
			`${T}Wave 2 · release steps · app-1: starting`,
			`${T}Wave 2 · release steps · app-1: done`,
			`${T}Wave 3 · apps · app-1: starting`,
			`${T}Wave 3 · apps · app-1: done`,
			`${T}Wave 3 · apps · web-1: starting`,
		];
		expect(deployWavesOf(lines)).toEqual([
			{ number: 1, words: 'data servers', state: 'done', servers: [{ name: 'db-1', state: 'done' }] },
			{ number: 2, words: 'release steps', state: 'done', servers: [{ name: 'app-1', state: 'done' }] },
			{
				number: 3,
				words: 'apps',
				state: 'now',
				servers: [
					{ name: 'app-1', state: 'done' },
					{ name: 'web-1', state: 'now' },
				],
			},
			{ number: 4, words: 'edges', state: 'todo', servers: [{ name: 'web-1', state: 'todo' }] },
		]);
	});

	it('marks the wave that failed, and reads markers with no list before them', () => {
		const waves = deployWavesOf([
			'Wave 3 · apps · web-1: starting',
			'Wave 3 · apps · web-1: failed',
			'The web-1 (apps) wave failed: putting back the servers that changed, in reverse order.',
		]);
		expect(waves).toEqual([
			{ number: 3, words: 'apps', state: 'failed', servers: [{ name: 'web-1', state: 'failed' }] },
		]);
	});

	it('has none for a deploy to one server, and skips what it does not know', () => {
		expect(deployWavesOf(['Deploying to saha-textile-production', 'Wave 9 · x · y: done', 'Waves: none'])).toEqual(
			[],
		);
		expect(deployWavesOf(['Waves: 1 · data servers: db-1 | nonsense'])).toEqual([
			{ number: 1, words: 'data servers', state: 'todo', servers: [{ name: 'db-1', state: 'todo' }] },
		]);
	});

	it('reads the waves live from the running deploy job’s steps, one per wave (deploy.yml)', () => {
		const step = (name: string, status: string, conclusion: string | null) => ({
			name,
			status,
			conclusion,
			startedAt: null,
			completedAt: null,
		});
		const job = {
			...step('Deploy to staging', 'in_progress', null),
			steps: [
				step('Ship the release and deploy it on the server', 'completed', 'success'),
				step('Wave 1 · data servers', 'completed', 'success'),
				step('Wave 2 · release steps', 'completed', 'skipped'),
				step('Wave 3 · apps', 'in_progress', null),
				step('Wave 4 · edges', 'queued', null),
				step('Every server goes live', 'queued', null),
			],
		};
		expect(deployWavesFromSteps(job)).toEqual([
			{ number: 1, words: 'data servers', state: 'done', servers: [] },
			{ number: 3, words: 'apps', state: 'now', servers: [] },
			{ number: 4, words: 'edges', state: 'todo', servers: [] },
		]);
		const stopped = {
			...job,
			steps: [
				step('Wave 1 · data servers', 'completed', 'failure'),
				step('Wave 3 · apps', 'completed', 'cancelled'),
			],
		};
		expect(deployWavesFromSteps(stopped).map((w) => w.state)).toEqual(['failed', 'failed']);
		expect(deployWavesFromSteps(undefined)).toEqual([]);
	});

	it('shows no empty waves for a deploy to one server, or while the release ships (review #8)', () => {
		const step = (name: string, status: string, conclusion: string | null) => ({
			name,
			status,
			conclusion,
			startedAt: null,
			completedAt: null,
		});
		const waves = (ship: [string, string | null]) => [
			step('Ship the release and deploy it on the server', ...ship),
			step('Wave 1 · data servers', 'queued', null),
			step('Wave 2 · release steps', 'queued', null),
			step('Wave 3 · apps', 'queued', null),
			step('Wave 4 · edges', 'queued', null),
		];
		const running = (steps: ReturnType<typeof waves>) => ({
			...step('Deploy to staging', 'in_progress', null),
			steps,
		});
		// Shipping (the whole deploy on one server), then shipped with the wave steps not yet skipped: none.
		expect(deployWavesFromSteps(running(waves(['in_progress', null])))).toEqual([]);
		expect(deployWavesFromSteps(running(waves(['completed', 'success'])))).toEqual([]);
	});

	it('never shows a wave under way once the job has ended or was cancelled (review #7)', () => {
		const step = (name: string, status: string, conclusion: string | null) => ({
			name,
			status,
			conclusion,
			startedAt: null,
			completedAt: null,
		});
		const ended = {
			...step('Deploy to staging', 'completed', 'cancelled'),
			steps: [
				step('Wave 1 · data servers', 'completed', 'success'),
				step('Wave 2 · release steps', 'in_progress', null),
				step('Wave 3 · apps', 'queued', null),
			],
		};
		expect(deployWavesFromSteps(ended).map((w) => [w.number, w.state])).toEqual([
			[1, 'done'],
			[2, 'failed'],
		]);
		// From the log of an ended job: a server that started and never ended stopped there, and so did its wave.
		const log = [
			'Waves: 1 · data servers: db-1 | 3 · apps: app-1, web-1',
			'Wave 1 · data servers · db-1: starting',
			'Wave 1 · data servers · db-1: done',
			'Wave 3 · apps · app-1: starting',
		];
		expect(deployWavesOf(log).map((w) => w.state)).toEqual(['done', 'now']);
		expect(deployWavesOf(log, true)).toEqual([
			{ number: 1, words: 'data servers', state: 'done', servers: [{ name: 'db-1', state: 'done' }] },
			{
				number: 3,
				words: 'apps',
				state: 'failed',
				servers: [
					{ name: 'app-1', state: 'failed' },
					{ name: 'web-1', state: 'todo' },
				],
			},
		]);
		// Stopped between two servers of a wave: not under way either.
		const between = [...log.slice(0, 3), 'Wave 3 · apps · app-1: starting', 'Wave 3 · apps · app-1: done'];
		expect(deployWavesOf(between, true).map((w) => w.state)).toEqual(['done', 'failed']);
		expect(deployWavesOf(between.slice(0, 1), true).map((w) => w.state)).toEqual(['todo', 'todo']);
	});

	it('knows the run’s attempt, 1 when GitHub says none', () => {
		const run = {
			id: 1,
			url: '',
			branch: 'b',
			commit: 'c',
			status: 's',
			conclusion: null,
			createdAt: 't',
			waiting: [],
			jobs: [],
		};
		expect(deployRunSchema.parse(run).attempt).toBe(1);
		expect(deployRunSchema.parse({ ...run, attempt: 2 }).attempt).toBe(2);
	});

	it('is part of the Live deploy view, empty by default', () => {
		const view = serverDeployViewSchema.parse({
			environment: 'staging',
			target: 'staging',
			branch: 'staging',
			setup: { environmentExists: true, missingVariables: [], missingSecrets: [], workflowOnBranch: true },
			run: null,
			recent: [],
		});
		expect(view.waves).toEqual([]);
	});
});
