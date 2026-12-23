import { describe, expect, it } from 'vitest';

import {
	ROTATION_JOB,
	ROTATION_WORKFLOW,
	TRAFFIC_JOB,
	TRAFFIC_WORKFLOW,
	VISITOR_PARTS,
	balancingViewSchema,
	holdersOf,
	reviewRotationSchema,
	reviewTrafficSchema,
	rotationQuerySchema,
	rotationRunTitle,
	startRotationSchema,
	startTrafficSchema,
	trafficQuerySchema,
	trafficRunTitle,
	visitorPartsOf,
} from './balancing.js';

const view = balancingViewSchema.parse({
	environment: 'production',
	source: 'file',
	servers: [
		{ name: 'web-1', parts: ['shop', 'admin'], address: '203.0.113.21' },
		{ name: 'web-2', parts: ['shop'], address: '203.0.113.22' },
		{ name: 'app-1', parts: ['api', 'search'], address: '203.0.113.23' },
		{ name: 'data-1', parts: ['mongo', 'redis'], address: null },
	],
	copies: { shop: 2, api: 2 },
	names: [
		{ part: 'shop', host: 'sahatextile.com', addresses: ['203.0.113.21', '203.0.113.22', '198.51.100.9'] },
		{ part: 'api', host: 'api.sahatextile.com', addresses: ['203.0.113.23'] },
		{ part: 'admin', host: null, addresses: null },
	],
	zone: 'sahatextile.com',
	dns: { state: 'ok', message: '' },
	failover: null,
	changes: [{ at: '2026-12-16T10:00:00.000Z', text: 'api-2 taken out by you', tone: 'a', kind: 'traffic' }],
});

describe('load balancing’s shapes', () => {
	it('finds which servers hold each name, from the records and the servers’ addresses', () => {
		expect(holdersOf(view)).toEqual({ shop: ['web-1', 'web-2'], api: ['app-1'], admin: [] });
		expect(visitorPartsOf(view.servers[0] as { parts: ('shop' | 'admin')[] })).toEqual(['shop', 'admin']);
		expect(visitorPartsOf({ parts: ['mongo'] })).toEqual([]);
		expect(VISITOR_PARTS).toEqual(['shop', 'api', 'admin']);
	});

	it('names the two workflows and their runs', () => {
		expect([TRAFFIC_WORKFLOW, TRAFFIC_JOB, ROTATION_WORKFLOW, ROTATION_JOB]).toEqual([
			'traffic.yml',
			'Traffic on',
			'rotation.yml',
			'Rotation on',
		]);
		expect(
			trafficRunTitle('production', 'saha-textile-api-2', 'out', 'saha-textile-production', 'abcdef012345'),
		).toBe('Traffic production · saha-textile-api-2 out on saha-textile-production · request abcdef012345 · ');
		expect(rotationRunTitle('production', 'web-2', 'in', 'abcdef012345')).toBe(
			'Rotation production · web-2 in · request abcdef012345 · ',
		);
	});

	it('reads the start, follow and approval of each, and refuses what is not a copy or a server', () => {
		const traffic = { pin: '135790', server: 'app-1', copy: 'saha-textile-api-2', direction: 'out' };
		expect(startTrafficSchema.parse(traffic).copy).toBe('saha-textile-api-2');
		expect(startTrafficSchema.safeParse({ ...traffic, copy: '../x' }).success).toBe(false);
		expect(startTrafficSchema.safeParse({ ...traffic, direction: 'sideways' }).success).toBe(false);
		const q = trafficQuerySchema.parse({ ...traffic, request: 'abcdef012345' });
		expect('pin' in q).toBe(false);
		expect(
			reviewTrafficSchema.parse({ ...traffic, request: 'abcdef012345', runId: 3, approve: false }).approve,
		).toBe(false);
		const rotation = { pin: '135790', server: 'web-2', direction: 'in' };
		expect(startRotationSchema.parse(rotation).server).toBe('web-2');
		expect(rotationQuerySchema.safeParse({ ...rotation, request: 'nope' }).success).toBe(false);
		expect(
			reviewRotationSchema.parse({ ...rotation, request: 'abcdef012345', runId: 9, approve: true }).runId,
		).toBe(9);
	});
});
