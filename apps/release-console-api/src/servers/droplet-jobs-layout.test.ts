import { describe, expect, it, vi } from 'vitest';

import { type DoCatalog, layoutServerDraftOf } from '@saha-textile/release-console-contracts';

import { DropletJobs, type JobDeps, LAYOUT_STEPS } from './droplet-jobs.js';
import type { LayoutDeps, LayoutTarget } from './layout-server.js';
import type { LayoutPlanner } from '../layouts/layout-planner.js';
import type { LayoutsService } from '../layouts/layouts.service.js';
import type { ProjectsService } from '../projects/projects.service.js';
import { HelperError, type RunnerClient } from '../runner/runner-client.js';
import type { ConsoleStore } from '../store/console-store.js';

/** A made-up project, account and layout: no real key, token, droplet, volume or Infisical folder in these tests. */
const project = {
	id: 'saha-textile',
	keys: [
		{ id: 'do', kind: 'do-change', envNames: ['X'], label: 'DO', state: 'ok' },
		{ id: 'cf', kind: 'cf-change', envNames: ['Y'], label: 'CF', state: 'ok' },
	],
};
const repo = {
	id: 'saha-textile',
	sourceCode: { vendor: 'github', repository: 'example/shop', keyId: null },
	cloud: [{ id: 'do1', vendor: 'digitalocean', keyIds: ['do'] }],
	edge: [{ id: 'cf1', vendor: 'cloudflare', zones: ['example.com'], keyIds: ['cf'] }],
	environments: [
		{ name: 'production', label: 'Production', cloudId: 'do1', domains: ['example.com'] },
		{ name: 'local', label: 'Local', cloudId: null, domains: [] },
	],
};
const catalog = { sizes: [{ slug: 's-2vcpu-4gb', priceMonthly: 24, priceHourly: 0.036 }] } as unknown as DoCatalog;
const target = (over: Partial<LayoutTarget> = {}): LayoutTarget => ({
	target: 'production',
	branch: 'main',
	zone: 'example.com',
	text: 'version: 1\n',
	entry: { region: 'blr1', size: 's-2vcpu-4gb', volume: 40 },
	droplet: false,
	...over,
});

function setup(
	over: {
		layout?: LayoutTarget;
		droplets?: number[];
		accessOn?: boolean;
		tokens?: Record<string, string[]>;
		privateIp?: string | null;
		statuses?: string[];
		links?: number[];
		pointed?: 'created' | 'kept';
		tunnel?: { id: string; name: string } | null;
		codeAdded?: boolean;
		noLayouts?: boolean;
		deps?: Partial<JobDeps>;
	} = {},
) {
	const audit = vi.fn();
	const projects = {
		repository: () => ({ project, repo }),
		valueOf: async (ref: { id: string }) => `example-${ref.id}-key`,
		setSshEmails: () => project,
	} as unknown as ProjectsService;
	const jobs = new DropletJobs(
		projects,
		{ audit, step: (work: () => unknown) => work() } as unknown as ConsoleStore,
		{} as RunnerClient,
	);
	const calls = {
		helper: [] as Array<[string, Record<string, unknown>]>,
		layout: [] as unknown[][],
		volumes: [] as Record<string, unknown>[],
		created: [] as Record<string, unknown>[],
		apps: [] as Record<string, unknown>[],
		assigned: [] as string[][],
		firewalls: 0,
	};
	const statuses = [...(over.statuses ?? ['active'])];
	const links = [...(over.links ?? [1])];
	jobs.deps = {
		catalog: async () => catalog,
		do: {
			publicKey: async () => 'ssh-ed25519 AAAAexample admin',
			dropletsNamed: async () => over.droplets ?? [],
			createVolume: async (_k: string, body: Record<string, unknown>) => {
				calls.volumes.push(body);
				return 'vol-7';
			},
			createDroplet: async (_k: string, body: Record<string, unknown>) => {
				calls.created.push(body);
				return 61;
			},
			droplet: async () => ({
				id: 61,
				name: 'saha-textile-production-db-1',
				status: statuses.length > 1 ? (statuses.shift() as string) : (statuses[0] as string),
				ipv4: '203.0.113.30',
				ipv6: null,
				privateIp: over.privateIp === undefined ? '10.104.0.7' : over.privateIp,
			}),
			assign: async (_k: string, _p: string, urns: string[]) => {
				calls.assigned.push(urns);
			},
			createFirewall: async () => {
				calls.firewalls += 1;
				return 'fw';
			},
		},
		cf: {
			zone: async () => ({ id: 'z1', name: 'example.com', accountId: 'a1' }),
			accessEnabled: async () => over.accessOn ?? true,
			tunnelNamed: async () => (over.tunnel === undefined ? null : over.tunnel),
			createTunnel: async () => ({ id: 't-db', name: 'saha-textile-production-db-1' }),
			tunnelToken: async () => 'example-layout-tunnel-token',
			tunnelConnections: async () => (links.length > 1 ? (links.shift() as number) : (links[0] as number)),
			routeSsh: async () => undefined,
			pointTunnel: async () => over.pointed ?? 'created',
			serviceTokensNamed: async (_k: string, _a: string, name: string) => over.tokens?.[name] ?? [],
			emailCodeSignIn: async () => over.codeAdded ?? false,
			accessApp: async (_k: string, _a: string, app: Record<string, unknown>) => {
				calls.apps.push(app);
				return 'app';
			},
		},
		helper: (async (path: string, body: Record<string, unknown>) => {
			calls.helper.push([path, body]);
			return { userData: '#cloud-config\n# db-1\n', parts: ['mongo'] };
		}) as JobDeps['helper'],
		sleep: async () => undefined,
		waits: { activeEvery: 1, activeFor: 60_000, tunnelEvery: 1, tunnelFor: 60_000 },
		...(over.noLayouts
			? {}
			: {
					layout: {
						target: async () => over.layout ?? target(),
						keys: async (body: Record<string, unknown>) => {
							calls.layout.push(['keys', body]);
							return {
								folder: '/servers/db-1',
								saved: ['SSH_HOST', 'SSH_KNOWN_HOSTS', 'DEPLOY_SSH_KEY'],
								sshHost: 'ssh-production-db-1.example.com',
								knownHosts: 'ssh-production-db-1.example.com ssh-ed25519 AAAAhost',
								deployPublicKey: 'ssh-ed25519 AAAAdeploy',
								hostPublicKey: 'ssh-ed25519 AAAAhost',
							};
						},
						names: async (...args: unknown[]) => {
							calls.layout.push(['names', ...args]);
						},
					},
				}),
		...over.deps,
	} as unknown as JobDeps;
	return { jobs, audit, calls };
}

const draft = (over: Record<string, unknown> = {}) => ({
	...layoutServerDraftOf('saha-textile', 'production', 'db-1', { region: 'blr1', size: 's-2vcpu-4gb', volume: 40 }),
	sshKeyIds: [7],
	projectId: 'do-proj',
	...over,
});
const input = (over: Record<string, unknown> = {}, confirm = 'production') => ({
	pin: '135790',
	confirm,
	draft: draft(over),
	adminPassword: 'example only words',
	sshEmails: ['owner@example.com'],
});
const go = (jobs: DropletJobs, i = input()) => jobs.startCreate('saha-textile', 'saha-textile', 'do1', i);
async function done(jobs: DropletJobs, id: string) {
	await vi.waitFor(() => expect(jobs.get(id).state).not.toBe('running'));
	return jobs.get(id);
}
const detail = (job: { steps: { key: string; detail: string }[] }, key: string) =>
	job.steps.find((s) => s.key === key)?.detail;

describe('Create droplet › one of a layout’s servers', () => {
	it('makes its keys, tunnel, SSH name, Access, first boot, volume and droplet, then saves PRIVATE_IP', async () => {
		const { jobs, calls, audit } = setup({
			tokens: { 'saha-textile-production deploy': ['st-deploy'], 'saha-textile-production observer': ['st-obs'] },
			statuses: ['new', 'active'],
			links: [0, 2],
		});
		const started = await go(jobs);
		expect(started.steps.map((s) => s.key)).toEqual(LAYOUT_STEPS.map(([k]) => k));
		expect(started.name).toBe('saha-textile-production-db-1');
		expect(started.layoutServer).toBe('db-1');
		expect(started.monthly).toBe(28);
		const job = await done(jobs, started.id);
		expect(job.error).toBeNull();
		expect(job.steps.map((s) => [s.key, s.state])).toEqual([
			['keys', 'done'],
			['tunnel', 'done'],
			['ssh-host', 'done'],
			['access', 'done'],
			['agent-access', 'skipped'],
			['first-boot', 'done'],
			['volume', 'done'],
			['droplet', 'done'],
			['active', 'done'],
			['project', 'done'],
			['firewall', 'skipped'],
			['dns', 'skipped'],
			['tunnel-up', 'done'],
			['private-ip', 'done'],
			['github', 'skipped'],
			['known-hosts', 'skipped'],
		]);
		expect(calls.layout).toEqual([
			['keys', { project: 'saha-textile', environment: 'production', server: 'db-1', zone: 'example.com' }],
			['names', 'production', 'db-1', { PRIVATE_IP: '10.104.0.7' }],
		]);
		expect(calls.helper).toEqual([
			[
				'/layout/first-boot',
				{
					project: 'saha-textile',
					environment: 'production',
					server: 'db-1',
					layout: 'version: 1\n',
					adminKey: 'ssh-ed25519 AAAAexample admin',
					password: 'example only words',
					tunnelToken: 'example-layout-tunnel-token',
				},
			],
		]);
		expect(detail(job, 'keys')).toContain('SSH_HOST, SSH_KNOWN_HOSTS, DEPLOY_SSH_KEY saved in /servers/db-1');
		expect(detail(job, 'tunnel')).toBe(
			'created tunnel saha-textile-production-db-1 · its token read for the first-boot file',
		);
		expect(detail(job, 'ssh-host')).toBe(
			'ssh-production-db-1.example.com → ssh://localhost:22 in the tunnel · DNS added',
		);
		expect(calls.apps).toEqual([
			{
				name: 'saha-textile-production-db-1 SSH',
				host: 'ssh-production-db-1.example.com',
				tokenId: 'st-deploy',
				observerTokenId: 'st-obs',
				emails: ['owner@example.com'],
			},
		]);
		expect(detail(job, 'access')).toBe(
			"ssh-production-db-1.example.com: production's deploy token and 1 person on the list",
		);
		expect(detail(job, 'first-boot')).toContain('db-1 runs mongo');
		expect(calls.volumes).toEqual([
			{
				size_gigabytes: 40,
				name: 'saha-textile-production-db-1-data',
				region: 'blr1',
				filesystem_type: 'ext4',
				tags: ['saha-textile', 'saha-textile-production', 'saha-textile-production-db-1'],
			},
		]);
		expect(calls.created[0]).toMatchObject({
			name: 'saha-textile-production-db-1',
			region: 'blr1',
			size: 's-2vcpu-4gb',
			user_data: '#cloud-config\n# db-1\n',
			volumes: ['vol-7'],
			tags: ['saha-textile', 'saha-textile-production', 'saha-textile-production-db-1'],
		});
		expect(calls.assigned).toEqual([['do:droplet:61', 'do:volume:vol-7']]);
		expect(calls.firewalls).toBe(0);
		expect(detail(job, 'firewall')).toContain('Run › Layout');
		expect(detail(job, 'tunnel-up')).toBe('cloudflared connected · 2 links');
		expect(detail(job, 'private-ip')).toBe(
			'10.104.0.7 saved as PRIVATE_IP in /servers/db-1: the deploy reaches it inside the VPC',
		);
		expect(job.sshHost).toBe('ssh-production-db-1.example.com');
		expect(job.left).toEqual([
			{
				text: "Run the layout's deploy on Ship › Live: db-1's parts, its Cloud Firewall and its public names come with it.",
				blocking: false,
			},
		]);
		expect(audit).toHaveBeenLastCalledWith(
			'saha-textile',
			'droplet-created',
			'saha-textile-production-db-1 (61) ready · db-1 of the production layout',
		);
	});

	it('makes a server with no volume, in the account default, and says when the environment has no deploy token yet', async () => {
		const { jobs, calls } = setup({
			tunnel: { id: 't-old', name: 'saha-textile-production-db-1' },
			pointed: 'kept',
			codeAdded: true,
			links: [1],
		});
		const job = await done(
			jobs,
			(
				await go(jobs, {
					...input({ volumeGb: 0, projectId: null }),
					sshEmails: ['a@example.com', 'b@example.com'],
				})
			).id,
		);
		expect(job.state).toBe('done');
		expect(detail(job, 'tunnel')).toContain('kept tunnel');
		expect(detail(job, 'ssh-host')).toContain('DNS already there');
		expect(detail(job, 'access')).toBe(
			"ssh-production-db-1.example.com: no production deploy token yet (Finish setup on production's server makes it) and 2 people on the list · sign-in by email code added",
		);
		expect(calls.apps[0]).toMatchObject({ tokenId: null, observerTokenId: null });
		expect(job.left.map((x) => [x.blocking, x.text.slice(0, 40)])).toEqual([
			[true, 'No production deploy token was found, so'],
			[false, "Run the layout's deploy on Ship › Live: "],
		]);
		expect(job.left[0]?.text).toContain("until db-1's Access application has it");
		expect(detail(job, 'volume')).toBe('the layout gives this server no volume');
		expect(calls.created[0]?.['volumes']).toBeUndefined();
		expect(detail(job, 'project')).toBe('the account default');
		expect(detail(job, 'tunnel-up')).toBe('cloudflared connected · 1 link');
		// A raw volume (no file system) when the draft asks for one.
		const raw = setup();
		const r = await done(raw.jobs, (await go(raw.jobs, input({ volumeFormat: 'none' }))).id);
		expect(r.state).toBe('done');
		expect(raw.calls.volumes[0]).not.toHaveProperty('filesystem_type');
		expect(raw.calls.assigned).toEqual([['do:droplet:61', 'do:volume:vol-7']]);
		// No volume, but a DigitalOcean project: the droplet alone moves into it.
		const lone = setup();
		const l = await done(lone.jobs, (await go(lone.jobs, input({ volumeGb: 0 }))).id);
		expect(detail(l, 'project')).toBe('POST /v2/projects/…/resources · 1 resource');
		expect(lone.calls.assigned).toEqual([['do:droplet:61']]);
	});

	it('stops when the droplet stays off, the tunnel never connects, or DigitalOcean gives no private address', async () => {
		const off = setup({
			statuses: ['new'],
			deps: { waits: { activeEvery: 1, activeFor: 0, tunnelEvery: 1, tunnelFor: 0 } },
		});
		expect((await done(off.jobs, (await go(off.jobs)).id)).error).toBe('Still new after 0 minutes.');
		const quiet = setup({
			links: [0],
			deps: { waits: { activeEvery: 1, activeFor: 60_000, tunnelEvery: 1, tunnelFor: 0 } },
		});
		expect((await done(quiet.jobs, (await go(quiet.jobs)).id)).error).toContain(
			'The tunnel has not connected yet.',
		);
		const noIp = setup({ privateIp: null });
		const n = await done(noIp.jobs, (await go(noIp.jobs)).id);
		expect(n.error).toBe('DigitalOcean gave the droplet no private address, so the other servers cannot reach it.');
		expect(noIp.calls.layout.map(([k]) => k)).toEqual(['keys']);
		// The console on its server: no Mac makes the keys, so the job stops at its first step with nothing made.
		const away = setup();
		const reader = away.jobs.deps.layout as LayoutDeps;
		reader.keys = async () =>
			Promise.reject(
				new HelperError(
					"A server's keys are made on the owner's Mac: open the console there (pnpm console:up) to make them.",
					409,
				),
			);
		const a = await done(away.jobs, (await go(away.jobs)).id);
		expect(a.error).toContain("A server's keys are made on the owner's Mac");
		expect(a.steps.find((s) => s.key === 'keys')?.state).toBe('failed');
		expect(away.calls.created).toEqual([]);
		expect(away.calls.volumes).toEqual([]);
	});

	it('makes one server when Create is pressed twice', async () => {
		const { jobs, calls } = setup();
		const [first, second] = await Promise.all([go(jobs), go(jobs)]);
		expect(second.id).toBe(first.id);
		await done(jobs, first.id);
		expect(calls.created).toHaveLength(1);
	});

	it('refuses before anything is made', async () => {
		const { jobs } = setup();
		await expect(go(jobs, input({ environment: 'local' }, 'local'))).rejects.toThrow(
			'local is not an environment on this DigitalOcean account.',
		);
		await expect(go(jobs, input({ environment: 'qa' }, 'qa'))).rejects.toThrow('qa is not an environment');
		await expect(go(jobs, input({}, 'staging'))).rejects.toThrow('Type production to confirm.');
		await expect(go(jobs, input({ quantity: 2, names: ['a', 'b'] }))).rejects.toThrow('one at a time');
		await expect(go(jobs, input({ sshKeyIds: [] }))).rejects.toThrow('Pick at least one SSH key.');
		await expect(go(jobs, input({ firstBoot: false }))).rejects.toThrow('db-1 needs its first-boot file');
		await expect(go(setup({ noLayouts: true }).jobs)).rejects.toThrow('cannot read layouts');
		await expect(go(jobs, input({ names: ['other-name'] }))).rejects.toThrow(
			"A layout's server is named saha-textile-production-db-1.",
		);
		await expect(go(jobs, input({ region: 'sgp1' }))).rejects.toThrow(
			"db-1's layout puts it in BLR1: the other servers reach it on the private network there. Change the region on Run › Layout first.",
		);
		await expect(go(setup({ layout: target({ droplet: true }) }).jobs)).rejects.toThrow(
			'db-1 has a droplet already',
		);
		await expect(go(setup({ accessOn: false }).jobs)).rejects.toThrow('Zero Trust is not switched on');
		await expect(go(setup({ droplets: [9] }).jobs)).rejects.toThrow(
			'A droplet named saha-textile-production-db-1 exists already; the console makes no second one.',
		);
	});

	it('reads the layout, makes the keys and writes the names through Run › Layout’s own pieces', async () => {
		const layouts = { context: vi.fn(async () => Promise.reject(new Error('Not here.'))), view: vi.fn() };
		const planner = {
			serverKeys: vi.fn(async () => ({
				folder: '/servers/db-1',
				saved: ['SSH_HOST'],
				sshHost: 'ssh-production-db-1.example.com',
				knownHosts: 'ssh-production-db-1.example.com ssh-ed25519 AAAAhost',
				deployPublicKey: 'ssh-ed25519 AAAAdeploy',
				hostPublicKey: 'ssh-ed25519 AAAAhost',
				extra: 'dropped',
			})),
			saveNames: vi.fn(async () => undefined),
		};
		const jobs = new DropletJobs(
			{} as ProjectsService,
			{} as ConsoleStore,
			{} as RunnerClient,
			layouts as unknown as LayoutsService,
			planner as unknown as LayoutPlanner,
		);
		const reader = jobs.deps.layout as LayoutDeps;
		await expect(reader.target('p', 'r', 'production', 'db-1')).rejects.toThrow('Not here.');
		const body = { project: 'saha-textile', environment: 'production', server: 'db-1', zone: 'example.com' };
		expect(await reader.keys(body)).not.toHaveProperty('extra');
		expect(planner.serverKeys).toHaveBeenCalledWith(body);
		await reader.names('production', 'db-1', { PRIVATE_IP: '10.104.0.7' });
		expect(planner.saveNames).toHaveBeenCalledWith('production', 'db-1', { PRIVATE_IP: '10.104.0.7' });
		// A keys answer that is not the keys route's shape is refused at the boundary.
		planner.serverKeys.mockResolvedValueOnce({ folder: 1 } as never);
		await expect(reader.keys(body)).rejects.toThrow();
		// Without the layout service or its planner, there is no layout reader.
		const bare = (l?: LayoutsService, p?: LayoutPlanner) =>
			new DropletJobs({} as ProjectsService, {} as ConsoleStore, {} as RunnerClient, l, p).deps.layout;
		expect(bare()).toBeUndefined();
		expect(bare(layouts as unknown as LayoutsService)).toBeUndefined();
	});
});
