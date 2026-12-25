import { ForbiddenException } from '@nestjs/common';
import { type AuditEntry, repositorySchema } from '@saha-textile/release-console-contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BalancingController } from './balancing.controller.js';
import { BalancingService, changesOf, copyWords, rotationAsk, trafficAsk } from './balancing.service.js';
import { NotReady } from '../layouts/layouts.service.js';
import { HelperError } from '../runner/runner-client.js';
import * as deploys from '../vendors/github-deploys.js';
import * as runs from '../vendors/github-actions-runs.js';
import { VendorError } from '../vendors/http.js';

vi.mock('../vendors/github-deploys.js', async (load) => ({
	...(await load<object>()),
	reviewServerDeploy: vi.fn(async () => undefined),
}));
vi.mock('../vendors/github-actions-runs.js', () => ({
	startWorkflow: vi.fn(async () => undefined),
	workflowRun: vi.fn(async () => null),
	workflowWaitingOn: vi.fn(async () => [41]),
}));

const req = { headers: { 'x-console-session': 's1' } } as never;
const repo = repositorySchema.parse({
	id: 'saha-textile',
	name: 'saha-textile',
	sourceCode: { vendor: 'github', repository: 'Kaizer-Systems/saha-textile', keyId: 'gh' },
	environments: [
		{ name: 'local', label: 'Local' },
		{ name: 'production', label: 'Production', cloudId: 'digitalocean', domains: ['sahatextile.com'] },
	],
	cloud: [{ id: 'digitalocean', vendor: 'digitalocean' }],
	edge: [{ id: 'cloudflare', vendor: 'cloudflare', zones: ['sahatextile.com'] }],
});
const context = (over: Record<string, unknown> = {}) => ({
	envName: 'production',
	label: 'Production',
	target: 'production',
	branch: 'main',
	project: { id: 'saha-textile' },
	zones: ['sahatextile.com'],
	domains: ['sahatextile.com', 'api.sahatextile.com', 'admin.sahatextile.com'],
	...over,
});
const reading = (over: Record<string, unknown> = {}) => ({
	context: context(),
	source: 'default',
	layout: {
		version: 1,
		environment: 'production',
		servers: {
			'saha-textile-production': {
				region: 'blr1',
				size: 's-4vcpu-8gb',
				parts: ['mongo', 'api', 'shop', 'admin'],
				neverLeads: true,
			},
		},
	},
	problems: [],
	addresses: { 'saha-textile-production': '203.0.113.11' },
	...over,
});
const records = [
	{ id: '1', type: 'A', name: 'sahatextile.com', content: '203.0.113.11', proxied: true, ttl: 1 },
	{ id: '2', type: 'AAAA', name: 'api.sahatextile.com', content: '2001:db8::1', proxied: true, ttl: 1 },
	{ id: '3', type: 'A', name: 'api.sahatextile.com', content: '203.0.113.11', proxied: true, ttl: 1 },
	{ id: '4', type: 'CNAME', name: 'admin.sahatextile.com', content: 'x', proxied: true, ttl: 1 },
	{ id: '5', type: 'A', name: 'www.sahatextile.com', content: '203.0.113.11', proxied: true, ttl: 1 },
];
const audit = (action: string, detail: string, at = '2026-12-16T10:00:00.000Z'): AuditEntry => ({
	who: null,
	at,
	projectId: 'saha-textile',
	action,
	detail,
});

function service(opts: { pinOk?: boolean; layouts?: () => Promise<unknown>; dns?: () => Promise<unknown> } = {}) {
	const projects = {
		repository: vi.fn(() => ({ project: { id: 'saha-textile', keys: [{ id: 'gh' }] }, repo })),
		valueOf: vi.fn(async () => 'github-key-not-real'),
	};
	const layouts = { reading: vi.fn(opts.layouts ?? (async () => reading())) };
	const reads = { records: vi.fn(opts.dns ?? (async () => ({ state: 'ok', readAt: 'x', data: records }))) };
	const lock = {
		confirm: vi.fn(() => {
			if (opts.pinOk === false) throw new ForbiddenException('Wrong PIN or password.');
		}),
	};
	const store = {
		audit: vi.fn(),
		auditEntries: vi.fn(() => [
			audit(
				'traffic-out-started',
				'saha-textile · Production · api-2 on saha-textile-production taken out of traffic by you · PIN · request 0123456789ab',
			),
		]),
	};
	const s = new BalancingService(projects as never, layouts as never, reads as never, lock as never, store as never);
	return { s, projects, layouts, reads, lock, store };
}

describe('Run › Load balancing’s reading', () => {
	beforeEach(() => vi.clearAllMocks());

	it('joins the layout, the servers’ addresses, each name’s records in the zone and the changes', async () => {
		const { s, reads } = service();
		const answer = await s.view('saha-textile', 'saha-textile', 'production');
		expect(answer.state).toBe('ok');
		const view = answer.state === 'ok' ? answer.data : null;
		expect(reads.records).toHaveBeenCalledWith('saha-textile', 'saha-textile', 'cloudflare', 'sahatextile.com');
		expect(view).toMatchObject({
			environment: 'production',
			source: 'default',
			servers: [
				{
					name: 'saha-textile-production',
					parts: ['mongo', 'api', 'shop', 'admin'],
					address: '203.0.113.11',
					neverLeads: true,
				},
			],
			names: [
				{ part: 'shop', host: 'sahatextile.com', addresses: ['203.0.113.11'] },
				{ part: 'api', host: 'api.sahatextile.com', addresses: ['2001:db8::1', '203.0.113.11'] },
				{ part: 'admin', host: 'admin.sahatextile.com', addresses: [] },
			],
			zone: 'sahatextile.com',
			dns: { state: 'ok', message: '' },
			failover: null,
		});
		expect(view?.copies).toMatchObject({ shop: 2, api: 2, admin: 1, mongo: 1 });
		expect(view?.changes[0]?.text).toBe('api-2 on saha-textile-production taken out of traffic by you · PIN');
	});

	it('says why Cloudflare could not be read, and reads a server with no address or a broken layout', async () => {
		const failed = service({ dns: async () => ({ state: 'error', message: 'Cloudflare answered 403.' }) });
		const a = await failed.s.view('saha-textile', 'saha-textile', 'production');
		expect(a.state === 'ok' && a.data.dns).toEqual({ state: 'error', message: 'Cloudflare answered 403.' });
		expect(a.state === 'ok' && a.data.names.every((n) => n.addresses === null)).toBe(true);
		const noZone = service({
			layouts: async () =>
				reading({
					context: context({ zones: [], domains: ['shop.example.test'] }),
					layout: null,
					addresses: {},
				}),
		});
		const b = await noZone.s.view('saha-textile', 'saha-textile', 'production');
		expect(b.state === 'ok' && b.data).toMatchObject({
			servers: [],
			zone: null,
			dns: { state: 'not-connected', message: 'This repository has no Cloudflare zone.' },
			names: [
				{ part: 'shop', host: 'shop.example.test', addresses: null },
				{ part: 'api', host: null, addresses: null },
				{ part: 'admin', host: null, addresses: null },
			],
		});
		const otherZone = service({
			layouts: async () =>
				reading({
					context: context({ zones: ['other.test', 'sahatextile.com'], domains: ['api.sahatextile.com'] }),
					addresses: {},
				}),
		});
		const c = await otherZone.s.view('saha-textile', 'saha-textile', 'production');
		expect(c.state === 'ok' && c.data.zone).toBe('sahatextile.com');
		expect(c.state === 'ok' && c.data.servers[0]?.address).toBeNull();
		const firstZone = service({
			layouts: async () => reading({ context: context({ zones: ['other.test'], domains: [] }) }),
		});
		const d = await firstZone.s.view('saha-textile', 'saha-textile', 'production');
		expect(d.state === 'ok' && d.data.zone).toBe('other.test');
	});

	it('answers why an environment has no layout, and a vendor’s refusal', async () => {
		const local = service({ layouts: async () => Promise.reject(new NotReady('Local runs on this computer.')) });
		expect(await local.s.view('saha-textile', 'saha-textile', 'local')).toEqual({
			state: 'not-connected',
			message: 'Local runs on this computer.',
		});
		const vendor = service({ layouts: async () => Promise.reject(new VendorError('GitHub answered 500.', 500)) });
		expect(await vendor.s.view('saha-textile', 'saha-textile', 'production')).toEqual({
			state: 'error',
			message: 'GitHub answered 500.',
		});
		const helper = service({ layouts: async () => Promise.reject(new HelperError('planner', 502)) });
		expect((await helper.s.view('saha-textile', 'saha-textile', 'production')).state).toBe('error');
		const broken = service({ layouts: async () => Promise.reject(new Error('boom')) });
		await expect(broken.s.view('saha-textile', 'saha-textile', 'production')).rejects.toThrow('boom');
	});
});

describe('the Changes panels’ lines from the audit trail', () => {
	it('keeps this environment’s traffic, rotation and scale lines, in their own words and tones', () => {
		const lead = 'saha-textile · Production · ';
		const lines = changesOf(
			[
				audit(
					'traffic-out-started',
					`${lead}api-2 on p taken out of traffic by you · PIN · request 0123456789ab`,
				),
				audit(
					'traffic-in-approved',
					`${lead}api-2 on p put back in traffic by you · PIN · run 7 · request 0123456789ab`,
				),
				audit(
					'rotation-out-rejected',
					`${lead}web-2 taken out of Cloudflare’s rotation by you · PIN · run 8 · request 0123456789ab`,
				),
				audit(
					'server-scale-started',
					`${lead}shop on p scaled to 3 by you · PIN · “Sale” · request 0123456789ab`,
				),
				audit('traffic-out-started', 'saha-textile · Staging · api-1 on s taken out · request 0123456789ab'),
				audit('server-restart-started', `${lead}restart worker`),
			],
			'saha-textile',
			'Production',
		);
		expect(lines).toEqual([
			{
				at: '2026-12-16T10:00:00.000Z',
				text: 'api-2 on p taken out of traffic by you · PIN',
				tone: 'a',
				kind: 'traffic',
			},
			{
				at: '2026-12-16T10:00:00.000Z',
				text: 'api-2 on p put back in traffic by you · PIN · approved on GitHub',
				tone: 'g',
				kind: 'traffic',
			},
			{
				at: '2026-12-16T10:00:00.000Z',
				text: 'web-2 taken out of Cloudflare’s rotation by you · PIN · rejected',
				tone: 'm',
				kind: 'rotation',
			},
			{
				at: '2026-12-16T10:00:00.000Z',
				text: 'shop on p scaled to 3 by you · PIN · “Sale”',
				tone: 'm',
				kind: 'scale',
			},
		]);
		const many = Array.from({ length: 60 }, () => audit('traffic-out-started', `${lead}x`));
		expect(changesOf(many, 'saha-textile', 'Production')).toHaveLength(50);
	});

	it('names copies short and builds each workflow’s change', () => {
		expect(copyWords('saha-textile-storefront-2')).toBe('storefront-2');
		expect(copyWords('saha-textile-api-11')).toBe('api-11');
		expect(copyWords('other')).toBe('other');
		const t = trafficAsk({ target: 'production' }, { server: 'p', copy: 'saha-textile-api-2', direction: 'in' });
		expect(t).toMatchObject({
			audit: 'traffic-in',
			what: 'put api-2 on p back in traffic',
			workflow: 'traffic.yml',
			inputs: { environment: 'production', server: 'p', copy: 'saha-textile-api-2', direction: 'in' },
		});
		expect(t.title('0123456789ab')).toBe(
			'Traffic production · saha-textile-api-2 in on p · request 0123456789ab · ',
		);
		const r = rotationAsk({ target: 'staging' }, { server: 'web-2', direction: 'out' });
		expect(r).toMatchObject({
			audit: 'rotation-out',
			what: 'take web-2 out of the rotation',
			workflow: 'rotation.yml',
		});
		expect(r.title('0123456789ab')).toBe('Rotation staging · web-2 out · request 0123456789ab · ');
		expect(rotationAsk({ target: 'staging' }, { server: 'web-2', direction: 'in' }).inputs['reason']).toBe(
			'Put back in the Release Console',
		);
	});
});

describe('taking a copy or a server out, and putting it back', () => {
	beforeEach(() => vi.clearAllMocks());

	it('starts traffic.yml after the device check, follows its run and approves it', async () => {
		const { s, lock, store } = service();
		const c = new BalancingController(s);
		const body = { pin: '135790', server: 'saha-textile-production', copy: 'saha-textile-api-2', direction: 'out' };
		const { request } = await c.startTraffic(req, 'saha-textile', 'saha-textile', 'production', body);
		expect(request).toMatch(/^[0-9a-f]{12}$/);
		expect(lock.confirm).toHaveBeenCalledWith(
			's1',
			'135790',
			'take api-2 on saha-textile-production out of traffic in production',
		);
		expect(runs.startWorkflow).toHaveBeenCalledWith(
			'Kaizer-Systems/saha-textile',
			'github-key-not-real',
			'main',
			{ workflow: 'traffic.yml', what: 'take api-2 on saha-textile-production out of traffic' },
			{
				environment: 'production',
				server: 'saha-textile-production',
				copy: 'saha-textile-api-2',
				direction: 'out',
				reason: 'Taken out in the Release Console',
				request,
			},
			expect.anything(),
		);
		expect(store.audit).toHaveBeenCalledWith(
			'saha-textile',
			'traffic-out-started',
			`saha-textile · Production · api-2 on saha-textile-production taken out of traffic by you · PIN · request ${request}`,
		);
		const q = { server: 'saha-textile-production', copy: 'saha-textile-api-2', direction: 'out', request };
		expect(await c.traffic('saha-textile', 'saha-textile', 'production', q)).toEqual({ run: null });
		expect(vi.mocked(runs.workflowRun).mock.calls.at(-1)?.[2]).toMatchObject({
			title: `Traffic production · saha-textile-api-2 out on saha-textile-production · request ${request} · `,
		});
		expect(
			await c.reviewTraffic(req, 'saha-textile', 'saha-textile', 'production', {
				...q,
				pin: '135790',
				runId: 7,
				approve: true,
			}),
		).toEqual({ ok: true });
		expect(deploys.reviewServerDeploy).toHaveBeenCalledWith(
			'Kaizer-Systems/saha-textile',
			7,
			[41],
			true,
			'github-key-not-real',
			expect.anything(),
		);
		expect(store.audit).toHaveBeenLastCalledWith(
			'saha-textile',
			'traffic-out-approved',
			`saha-textile · Production · api-2 on saha-textile-production taken out of traffic by you · PIN · run 7 · request ${request}`,
		);
	});

	it('starts rotation.yml the same way, and rejects one waiting', async () => {
		const { s, store } = service();
		const c = new BalancingController(s);
		const { request } = await c.startRotation(req, 'saha-textile', 'saha-textile', 'production', {
			pin: '135790',
			server: 'web-2',
			direction: 'in',
		});
		const q = { server: 'web-2', direction: 'in', request };
		expect(await c.rotation('saha-textile', 'saha-textile', 'production', q)).toEqual({ run: null });
		await c.reviewRotation(req, 'saha-textile', 'saha-textile', 'production', {
			...q,
			pin: '135790',
			runId: 9,
			approve: false,
		});
		expect(store.audit).toHaveBeenLastCalledWith(
			'saha-textile',
			'rotation-in-rejected',
			`saha-textile · Production · web-2 put back in Cloudflare’s rotation by you · PIN · run 9 · request ${request}`,
		);
		expect(await c.view('saha-textile', 'saha-textile', 'production')).toMatchObject({ state: 'ok' });
	});

	it('starts nothing on a wrong check or an environment on this computer, and says GitHub’s refusal', async () => {
		const wrong = service({ pinOk: false });
		const body = { pin: '135790', server: 'p', copy: 'saha-textile-api-2', direction: 'out' as const };
		await expect(wrong.s.startTraffic('s1', 'saha-textile', 'saha-textile', 'production', body)).rejects.toThrow(
			/Wrong PIN/,
		);
		expect(runs.startWorkflow).not.toHaveBeenCalled();
		const { s } = service();
		await expect(s.startTraffic('s1', 'saha-textile', 'saha-textile', 'local', body)).rejects.toMatchObject({
			status: 409,
		});
		vi.mocked(runs.startWorkflow).mockRejectedValueOnce(new VendorError('traffic.yml is not on main yet.', 409));
		await expect(s.startTraffic('s1', 'saha-textile', 'saha-textile', 'production', body)).rejects.toMatchObject({
			message: 'traffic.yml is not on main yet.',
			status: 409,
		});
		vi.mocked(runs.startWorkflow).mockRejectedValueOnce(new VendorError('odd', 0));
		await expect(s.startTraffic('s1', 'saha-textile', 'saha-textile', 'production', body)).rejects.toMatchObject({
			status: 502,
		});
		vi.mocked(runs.startWorkflow).mockRejectedValueOnce(new Error('network'));
		await expect(s.startTraffic('s1', 'saha-textile', 'saha-textile', 'production', body)).rejects.toThrow(
			'network',
		);
		const broken = service();
		broken.projects.repository.mockImplementationOnce(() => {
			throw new Error('no project');
		});
		await expect(
			broken.s.traffic('saha-textile', 'saha-textile', 'production', { ...body, request: '0123456789ab' }),
		).rejects.toThrow('no project');
	});
});
