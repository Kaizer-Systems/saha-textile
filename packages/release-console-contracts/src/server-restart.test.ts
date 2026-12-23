import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
	RESTART_JOB,
	RESTART_STEPS,
	type ServerRestartRun,
	restartFailureOf,
	restartPartSchema,
	restartRunTitle,
	restartState,
	reviewServerRestartSchema,
	serverRestartQuerySchema,
	serverRestartStartedSchema,
	serverRestartViewSchema,
	startServerRestartSchema,
} from './server-restart.js';

const workflow = readFileSync(join(process.cwd(), '../../.github/workflows/deploy.yml'), 'utf8');
const run = (over: Partial<ServerRestartRun> = {}): ServerRestartRun => ({
	id: 9,
	url: 'https://github.com/o/r/actions/runs/9',
	status: 'in_progress',
	conclusion: null,
	createdAt: '2026-12-07T10:00:00Z',
	waiting: [],
	job: null,
	failure: null,
	...over,
});

describe('restarting a container on a server', () => {
	it('names the job, its steps and the run as deploy.yml does', () => {
		expect(workflow).toContain(`    name: ${RESTART_JOB} \${{ inputs.environment }}\n`);
		for (const s of RESTART_STEPS) expect(workflow, s).toContain(`- name: ${s}\n`);
		expect(workflow).toContain("inputs.action == 'restart' && 'Restart' || 'Deploy' }}");
		expect(workflow).toContain("format(' · {0} on {1} · {2}', inputs.container, inputs.server, inputs.request)");
		expect(workflow).toContain('options: [deploy, rollback, move, undo-move, remove-old-copy, restart]');
		expect(restartRunTitle('production', 'worker-1', 'app-1', '0123456789ab')).toBe(
			'Restart production · worker-1 on app-1 · 0123456789ab · ',
		);
	});

	it('takes a part and a server by name only, and the device check', () => {
		expect(restartPartSchema.safeParse('api-2').success).toBe(true);
		for (const bad of ['Api', '-api', 'api;id', 'api 2', '', 'a'.repeat(64)])
			expect(restartPartSchema.safeParse(bad).success, bad).toBe(false);
		expect(startServerRestartSchema.safeParse({ pin: '482913', server: 'app-1', part: 'worker-1' }).success).toBe(
			true,
		);
		expect(startServerRestartSchema.safeParse({ pin: '1', server: 'app-1', part: 'worker' }).success).toBe(false);
		expect(startServerRestartSchema.safeParse({ pin: '482913', server: '../x', part: 'worker' }).success).toBe(
			false,
		);
		expect(
			serverRestartQuerySchema.safeParse({ server: 'app-1', part: 'api', request: '0123456789ab' }).success,
		).toBe(true);
		expect(serverRestartQuerySchema.safeParse({ server: 'app-1', part: 'api', request: 'now' }).success).toBe(
			false,
		);
		expect(serverRestartStartedSchema.parse({ request: '0123456789ab' })).toEqual({ request: '0123456789ab' });
		const review = {
			pin: '482913',
			runId: 9,
			approve: true,
			server: 'app-1',
			part: 'api',
			request: '0123456789ab',
		};
		expect(reviewServerRestartSchema.safeParse(review).success).toBe(true);
		expect(reviewServerRestartSchema.safeParse({ ...review, runId: 0 }).success).toBe(false);
		// R1 #9: the approval names the restart the device check showed.
		expect(reviewServerRestartSchema.safeParse({ pin: '482913', runId: 9, approve: true }).success).toBe(false);
		expect(serverRestartViewSchema.parse({ run: null })).toEqual({ run: null });
	});

	it('says where a run stands', () => {
		expect(restartState(null)).toBe('starting');
		expect(restartState(run({ status: 'waiting', waiting: [4] }))).toBe('waiting');
		expect(restartState(run())).toBe('restarting');
		expect(restartState(run({ status: 'completed', conclusion: 'success' }))).toBe('done');
		expect(restartState(run({ status: 'completed', conclusion: 'failure' }))).toBe('failed');
		expect(restartState(run({ status: 'completed', conclusion: 'cancelled' }))).toBe('failed');
	});

	it('reads the last FAILED line of a job log, without its time stamp', () => {
		expect(
			restartFailureOf(
				'2026-12-07T10:00:01Z Restarting api-2 on app-1\n2026-12-07T10:00:02Z FAILED: api-2 did not restart.\n2026-12-07T10:00:02Z FAILED: app-1 did not restart api-2.\n',
			),
		).toBe('app-1 did not restart api-2.');
		expect(restartFailureOf('all good\n')).toBeNull();
	});
});
