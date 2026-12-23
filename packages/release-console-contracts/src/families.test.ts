import { describe, expect, it } from 'vitest';

import {
	dropletFiguresAnswerSchema,
	edgeHoursAnswerSchema,
	networkMapAnswerSchema,
	pipelinesViewAnswerSchema,
} from './families.js';

const at = '2026-12-07T04:00:00.000Z';

describe('screen family contracts (R2)', () => {
	it('read droplet figures, with nothing measured yet as null', () => {
		const ok = dropletFiguresAnswerSchema.parse({
			state: 'ok',
			readAt: at,
			data: [
				{ id: 1, environment: 'production', cpu: 22, ram: 41, from: 'agent', alerts: 0 },
				{ id: 2, environment: null, cpu: null, ram: null, from: null, alerts: 0 },
			],
		});
		expect(ok.state === 'ok' && ok.data[1]?.from).toBeNull();
		expect(dropletFiguresAnswerSchema.safeParse({ state: 'ok', readAt: at, data: [{ id: 1 }] }).success).toBe(
			false,
		);
	});

	it('read a VPC map with its boxes and lines', () => {
		const map = networkMapAnswerSchema.parse({
			state: 'ok',
			readAt: at,
			data: {
				vpcs: [
					{
						id: 'v1',
						name: 'saha-textile-production',
						region: 'blr1',
						range: '10.0.0.0/24',
						environment: 'production',
						firewall: { names: ['edge'], rules: 6 },
						nodes: [
							{
								key: 'lb:1',
								kind: 'balancer',
								name: 'lb',
								address: null,
								parts: [],
								data: false,
								hot: false,
								live: false,
							},
							{
								key: 'web-1',
								kind: 'server',
								name: 'web-1',
								address: '10.0.0.11',
								parts: ['shop'],
								data: false,
								hot: false,
								live: true,
							},
						],
						flows: [
							{ from: 'lb:1', to: 'web-1', kind: 'web', parts: [], connections: null, perSecond: 184 },
						],
						live: true,
					},
				],
			},
		});
		expect(map.state === 'ok' && map.data.vpcs[0]?.flows[0]?.perSecond).toBe(184);
		expect(networkMapAnswerSchema.parse({ state: 'not-connected', message: 'no key' }).state).toBe('not-connected');
	});

	it("read the domain's hours and the pipelines' lane", () => {
		const hours = edgeHoursAnswerSchema.parse({
			state: 'ok',
			readAt: at,
			data: { zone: 'sahatextile.com', hours: [{ t: 1, requests: 10, cached: 4, threats: 0, errors: 1 }] },
		});
		expect(hours.state).toBe('ok');
		const run = {
			id: 9,
			name: 'CI',
			branch: 'main',
			event: 'pull_request',
			status: 'in_progress',
			conclusion: null,
			pullRequest: 412,
			startedAt: at,
			updatedAt: at,
			url: 'https://github.com/o/r/actions/runs/9',
		};
		const view = pipelinesViewAnswerSchema.parse({
			state: 'ok',
			readAt: at,
			data: {
				runs: [run],
				lane: {
					run,
					jobs: [
						{
							name: 'Lint',
							status: 'completed',
							conclusion: 'success',
							startedAt: at,
							completedAt: at,
							steps: 4,
							stepsDone: 4,
						},
					],
				},
				defaultBranch: 'main',
			},
		});
		expect(view.state === 'ok' && view.data.lane?.run.pullRequest).toBe(412);
	});
});
