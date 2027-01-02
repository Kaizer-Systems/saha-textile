import { describe, expect, it, vi } from 'vitest';

import { type DoCatalog, serverDraftOf } from '@saha-textile/release-console-contracts';

import { DropletJobs, type JobDeps, TOOLS_STEPS } from './droplet-jobs.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { RunnerClient } from '../runner/runner-client.js';
import type { ConsoleStore } from '../store/console-store.js';

/** A made-up project and account: no real key, token, droplet, volume or GitHub environment in these tests. */
const project = {
	id: 'saha-textile',
	keys: [
		{ id: 'do', kind: 'do-change', envNames: ['X'], label: 'DO', state: 'ok' },
		{ id: 'cf', kind: 'cf-change', envNames: ['Y'], label: 'CF', state: 'ok' },
	],
};
const repo = (zones = ['example.com'], local = false) => ({
	id: 'saha-textile',
	sourceCode: { vendor: 'github', repository: 'example/shop', keyId: null },
	secrets: [{ id: 'inf', vendor: 'infisical' }],
	cloud: [{ id: 'do1', vendor: 'digitalocean', keyIds: ['do'] }],
	edge: [{ id: 'cf1', vendor: 'cloudflare', zones, keyIds: ['cf'] }],
	environments: [
		...(local
			? [{ name: 'local', label: 'Local', cloudId: null, secretsId: 'inf', secretsPath: 'example-local/dev' }]
			: []),
		{ name: 'staging', label: 'Staging', cloudId: 'do1', domains: ['staging.example.com'] },
	],
});
const catalog = { sizes: [{ slug: 's-1vcpu-1gb', priceMonthly: 6, priceHourly: 0.00893 }] } as unknown as DoCatalog;

interface Calls {
	created: Record<string, unknown>[];
	volumes: Record<string, unknown>[];
	firewalls: Record<string, unknown>[];
	helper: Array<[string, Record<string, unknown>]>;
	assigned: string[][];
	deleted: string[];
	apps: Record<string, unknown>[];
}

function setup(
	over: {
		volumes?: { id: string; region: string; dropletIds: number[] }[];
		droplets?: number[];
		tunnel?: { id: string; name: string } | null;
		accessOn?: boolean;
		zones?: string[];
		local?: boolean;
		statuses?: string[];
		links?: number[];
		firewalls?: string[];
		oldTokens?: string[];
		pointed?: 'created' | 'kept';
		codeAdded?: boolean;
		identity?: string | null;
		reviewers?: number;
		made?: boolean;
		deps?: Partial<JobDeps>;
	} = {},
) {
	const audit = vi.fn();
	const projects = {
		repository: () => ({ project, repo: repo(over.zones, over.local) }),
		valueOf: async (ref: { id: string }) => `example-${ref.id}-key`,
		setSshEmails: () => project,
	} as unknown as ProjectsService;
	const jobs = new DropletJobs(
		projects,
		{ audit, step: (work: () => unknown) => work() } as unknown as ConsoleStore,
		{} as RunnerClient,
	);
	const calls: Calls = { created: [], volumes: [], firewalls: [], helper: [], assigned: [], deleted: [], apps: [] };
	const statuses = [...(over.statuses ?? ['active'])];
	const links = [...(over.links ?? [2])];
	jobs.deps = {
		catalog: async () => catalog,
		do: {
			publicKey: async () => 'ssh-ed25519 AAAAexample admin',
			volumesNamed: async () => over.volumes ?? [],
			dropletsNamed: async () => over.droplets ?? [],
			createVolume: async (_k: string, body: Record<string, unknown>) => {
				calls.volumes.push(body);
				return 'vol-new';
			},
			createDroplet: async (_k: string, body: Record<string, unknown>) => {
				calls.created.push(body);
				return 51;
			},
			droplet: async () => ({
				id: 51,
				name: 'saha-textile-tools',
				status: statuses.length > 1 ? (statuses.shift() as string) : (statuses[0] as string),
				ipv4: '203.0.113.20',
				ipv6: null,
				privateIp: '10.0.0.9',
			}),
			assign: async (_k: string, _p: string, urns: string[]) => {
				calls.assigned.push(urns);
			},
			firewallsNamed: async () => over.firewalls ?? [],
			createFirewall: async (_k: string, body: Record<string, unknown>) => {
				calls.firewalls.push(body);
				return 'fw-9';
			},
		},
		cf: {
			zone: async () => ({ id: 'z1', name: 'example.com', accountId: 'a1' }),
			accessEnabled: async () => over.accessOn ?? true,
			tunnelNamed: async () => (over.tunnel === undefined ? null : over.tunnel),
			createTunnel: async () => ({ id: 't-new', name: 'saha-textile-tools' }),
			tunnelToken: async () => 'example-tools-tunnel-token',
			tunnelConnections: async () => (links.length > 1 ? (links.shift() as number) : (links[0] as number)),
			routeSsh: async () => undefined,
			pointTunnel: async () => over.pointed ?? 'created',
			serviceTokensNamed: async () => over.oldTokens ?? [],
			deleteServiceToken: async (_k: string, _a: string, id: string) => {
				calls.deleted.push(id);
			},
			serviceToken: async () => ({ id: 'st9', clientId: 'example-id', clientSecret: 'example-secret' }),
			emailCodeSignIn: async () => over.codeAdded ?? false,
			accessApp: async (_k: string, _a: string, app: Record<string, unknown>) => {
				calls.apps.push(app);
				return 'app9';
			},
		},
		helper: (async (path: string, body: Record<string, unknown>) => {
			calls.helper.push([path, body]);
			if (path === '/server/tools-first-boot') return { userData: '#cloud-config\n# tools\n' };
			if (path === '/github/environment')
				return { environmentMade: over.made ?? true, set: Object.keys({ ...(body['variables'] as object) }) };
			if (path === '/server/deploy-identity') return { identityId: over.identity ?? null };
			if (path === '/github/environment-rules') return { reviewers: over.reviewers ?? 1, set: [] };
			if (path === '/server/known-hosts') return { line: 'ssh-tools.example.com ssh-ed25519 AAAAhost' };
			return {};
		}) as JobDeps['helper'],
		sleep: async () => undefined,
		waits: { activeEvery: 1, activeFor: 60_000, tunnelEvery: 1, tunnelFor: 60_000 },
		...over.deps,
	} as unknown as JobDeps;
	return { jobs, audit, calls };
}

const tools = (over: Record<string, unknown> = {}) => ({
	pin: '135790',
	confirm: 'tools',
	draft: { ...serverDraftOf('saha-textile', 'tools'), sshKeyIds: [7], projectId: 'do-proj', ...over },
	adminPassword: 'example only words',
	sshEmails: ['owner@example.com'],
});
async function done(jobs: DropletJobs, id: string) {
	await vi.waitFor(() => expect(jobs.get(id).state).not.toBe('running'));
	return jobs.get(id);
}
const go = (jobs: DropletJobs, input = tools()) => jobs.startCreate('saha-textile', 'saha-textile', 'do1', input);
const detail = (job: { steps: { key: string; detail: string }[] }, key: string) =>
	job.steps.find((s) => s.key === key)?.detail;

describe('Create droplet › the console’s own server (tools brief)', () => {
	it('makes its tunnel, first-boot file, volume, droplet and a firewall letting nothing in, then Server ready, then fills the tools GitHub environment', async () => {
		const { jobs, calls, audit } = setup({
			statuses: ['new', 'active'],
			links: [0, 1],
			local: true,
			identity: 'example-tools-identity',
		});
		const started = await go(jobs);
		expect(started.steps.map((s) => s.key)).toEqual(TOOLS_STEPS.map(([k]) => k));
		expect(started.monthly).toBe(7);
		const job = await done(jobs, started.id);
		expect(job.error).toBeNull();
		expect(job.state).toBe('done');
		expect(job.steps.map((s) => [s.key, s.state])).toEqual([
			['tunnel', 'done'],
			['first-boot', 'done'],
			['volume', 'done'],
			['droplet', 'done'],
			['firewall', 'done'],
			['tunnel-up', 'done'],
			['ssh-host', 'done'],
			['access', 'done'],
			['github', 'done'],
			['identity', 'done'],
			['known-hosts', 'done'],
			['deploy-tools', 'skipped'],
		]);
		expect(detail(job, 'tunnel')).toContain('created tunnel saha-textile-tools');
		expect(calls.helper.map(([p]) => p)).toEqual([
			'/server/tools-first-boot',
			'/github/environment',
			'/server/deploy-identity',
			'/github/environment',
			'/github/environment-rules',
			'/server/known-hosts',
			'/github/environment',
		]);
		expect(calls.helper[0]?.[1]).toEqual({
			adminKey: 'ssh-ed25519 AAAAexample admin',
			password: 'example only words',
			tunnelToken: 'example-tools-tunnel-token',
			volume: 'saha-textile-release-console-data',
		});
		// The GitHub environment the workflow Deploy tools runs in, filled as a staging or production create fills its own.
		expect(calls.helper[1]?.[1]).toEqual({
			repository: 'example/shop',
			environment: 'tools',
			variables: { SERVER_SSH_HOST: 'ssh-tools.example.com' },
			secrets: { CF_ACCESS_CLIENT_ID: 'example-id', CF_ACCESS_CLIENT_SECRET: 'example-secret' },
			deployKeyOf: { project: 'saha-textile', environment: 'tools' },
		});
		// The tools deploy's identity is the tools project's (saha-textile-tools), not this computer's place.
		expect(calls.helper[2]?.[1]).toEqual({ project: 'saha-textile-tools', environment: 'prod' });
		expect(calls.helper[3]?.[1]).toMatchObject({ variables: { INFISICAL_IDENTITY_ID: 'example-tools-identity' } });
		expect(calls.helper[4]?.[1]).toEqual({ repository: 'example/shop', environment: 'tools', branch: 'main' });
		expect(calls.helper[5]?.[1]).toEqual({
			host: 'ssh-tools.example.com',
			tokenId: 'example-id',
			tokenSecret: 'example-secret',
		});
		expect(calls.helper[6]?.[1]).toEqual({
			repository: 'example/shop',
			environment: 'tools',
			variables: { SERVER_SSH_KNOWN_HOSTS: 'ssh-tools.example.com ssh-ed25519 AAAAhost' },
		});
		expect(calls.apps).toEqual([
			{
				name: 'saha-textile-tools SSH',
				host: 'ssh-tools.example.com',
				tokenId: 'st9',
				observerTokenId: null,
				emails: ['owner@example.com'],
			},
		]);
		expect(calls.volumes).toEqual([
			{
				size_gigabytes: 10,
				name: 'saha-textile-release-console-data',
				region: 'blr1',
				filesystem_type: 'ext4',
				tags: ['saha-textile', 'saha-textile-tools'],
			},
		]);
		expect(calls.created[0]).toMatchObject({
			name: 'saha-textile-tools',
			size: 's-1vcpu-1gb',
			region: 'blr1',
			user_data: '#cloud-config\n# tools\n',
			volumes: ['vol-new'],
		});
		expect(calls.assigned).toEqual([['do:droplet:51', 'do:volume:vol-new']]);
		expect(calls.firewalls[0]).toMatchObject({ name: 'saha-textile-tools', inbound_rules: [], droplet_ids: [51] });
		// Out to anywhere, so also to its time servers: UDP 123, and TCP 4460 for their keys.
		for (const protocol of ['tcp', 'udp'])
			expect(calls.firewalls[0]?.['outbound_rules']).toContainEqual({
				protocol,
				ports: 'all',
				destinations: { addresses: ['0.0.0.0/0', '::/0'] },
			});
		expect(detail(job, 'tunnel-up')).toBe('cloudflared connected · 1 link · Server ready');
		expect(detail(job, 'ssh-host')).toBe('ssh-tools.example.com → ssh://localhost:22 in the tunnel · DNS added');
		expect(detail(job, 'access')).toBe(
			"ssh-tools.example.com: the deploy job's new service token and 1 person on the list",
		);
		expect(detail(job, 'github')).toBe('example/shop · environment tools (made) · set SERVER_SSH_HOST');
		expect(detail(job, 'identity')).toBe(
			'INFISICAL_IDENTITY_ID set from the name list · branch main and tags tools-* allowed · 1 required reviewer',
		);
		expect(detail(job, 'known-hosts')).toBe('ssh-tools.example.com ssh-ed25519 · saved as SERVER_SSH_KNOWN_HOSTS');
		expect(detail(job, 'deploy-tools')).toContain('Deploy tools');
		expect(job.sshHost).toBe('ssh-tools.example.com');
		expect(job.ipv4).toBe('203.0.113.20');
		expect(job.left).toEqual([]);
		expect(audit).toHaveBeenLastCalledWith(
			'saha-textile',
			'droplet-created',
			expect.stringContaining("the console's own server"),
		);
	});

	it('leaves on the card what it cannot make: the deploy identity and a required reviewer, with the reason', async () => {
		const { jobs, calls } = setup({
			volumes: [{ id: 'vol-1', region: 'blr1', dropletIds: [] }],
			tunnel: { id: 't-old', name: 'saha-textile-tools' },
			links: [3],
			oldTokens: ['st-old'],
			pointed: 'kept',
			codeAdded: true,
			reviewers: 0,
			made: false,
		});
		const started = await go(jobs, {
			...tools({ projectId: null }),
			sshEmails: ['a@example.com', 'b@example.com'],
		});
		expect(started.monthly).toBe(6);
		const job = await done(jobs, started.id);
		expect(job.state).toBe('done');
		expect(detail(job, 'tunnel')).toContain('kept tunnel');
		expect(detail(job, 'volume')).toBe(
			'saha-textile-release-console-data found in BLR1 · attached; nothing is made',
		);
		expect(calls.volumes).toEqual([]);
		expect(calls.created[0]?.['volumes']).toEqual(['vol-1']);
		expect(calls.assigned).toEqual([]);
		expect(detail(job, 'droplet')).not.toContain('project');
		expect(detail(job, 'tunnel-up')).toContain('3 links');
		expect(detail(job, 'ssh-host')).toContain('DNS already there');
		expect(calls.deleted).toEqual(['st-old']);
		expect(detail(job, 'access')).toContain('2 people on the list · sign-in by email code added');
		expect(detail(job, 'github')).toBe('example/shop · environment tools · set SERVER_SSH_HOST');
		// The tools project (saha-textile-tools) is asked for its deploy identity whatever the repository's places;
		// the name list has none here, so the reason is on the card.
		expect(calls.helper.find(([p]) => p === '/server/deploy-identity')?.[1]).toEqual({
			project: 'saha-textile-tools',
			environment: 'prod',
		});
		expect(job.left).toEqual([
			{
				text: 'tools has no deploy identity in docker/infisical/variable-names.json yet, so INFISICAL_IDENTITY_ID is not set: the deploy cannot sign in to Infisical.',
				blocking: true,
			},
			{
				text: 'GitHub’s tools environment has no required reviewer, so a deploy would go out without your approval. Add yourself under the repository’s Settings › Environments › tools › Required reviewers, before you run Deploy tools.',
				blocking: true,
			},
		]);
	});

	it('stops at the volume when it is in another region or on another droplet', async () => {
		const away = setup({ volumes: [{ id: 'vol-1', region: 'sgp1', dropletIds: [] }] });
		const a = await done(away.jobs, (await go(away.jobs)).id);
		expect(a.state).toBe('failed');
		expect(a.error).toBe(
			'saha-textile-release-console-data is in SGP1; a volume cannot change region. Pick SGP1 or make the server there.',
		);
		expect(away.calls.created).toEqual([]);
		const busy = setup({ volumes: [{ id: 'vol-1', region: 'blr1', dropletIds: [9] }] });
		const b = await done(busy.jobs, (await go(busy.jobs)).id);
		expect(b.error).toBe('saha-textile-release-console-data is attached to another droplet.');
	});

	it('stops when the droplet stays off, a firewall of that name exists, or the tunnel never connects', async () => {
		const off = setup({
			statuses: ['new'],
			deps: { waits: { activeEvery: 1, activeFor: 0, tunnelEvery: 1, tunnelFor: 0 } },
		});
		const o = await done(off.jobs, (await go(off.jobs)).id);
		expect(o.error).toBe('Still new after 0 minutes.');
		const wall = setup({ firewalls: ['fw-old'] });
		const w = await done(wall.jobs, (await go(wall.jobs)).id);
		expect(w.error).toBe('A Cloud Firewall named saha-textile-tools exists already; remove it first.');
		const quiet = setup({
			links: [0],
			deps: { waits: { activeEvery: 1, activeFor: 60_000, tunnelEvery: 1, tunnelFor: 0 } },
		});
		const q = await done(quiet.jobs, (await go(quiet.jobs)).id);
		expect(q.error).toContain('The tunnel has not connected yet.');
		expect(quiet.calls.created).toHaveLength(1);
		expect(quiet.calls.helper.map(([p]) => p)).toEqual(['/server/tools-first-boot']);
	});

	it('refuses before anything is made: the typed name, one server, a key, its first boot and volume, Cloudflare, a second one', async () => {
		const { jobs } = setup();
		await expect(go(jobs, { ...tools(), confirm: 'staging' })).rejects.toThrow('Type tools to confirm.');
		await expect(go(jobs, tools({ quantity: 2, names: ['a', 'b'] }))).rejects.toThrow('one server of its own');
		await expect(go(jobs, tools({ sshKeyIds: [] }))).rejects.toThrow('Pick at least one SSH key.');
		await expect(go(jobs, tools({ firstBoot: false }))).rejects.toThrow('needs its first-boot file and its volume');
		await expect(go(jobs, tools({ volumeName: null }))).rejects.toThrow('needs its first-boot file and its volume');
		await expect(go(setup({ zones: [] }).jobs)).rejects.toThrow('names no Cloudflare zone');
		await expect(go(setup({ accessOn: false }).jobs)).rejects.toThrow('Zero Trust is not switched on');
		await expect(go(setup({ droplets: [77] }).jobs)).rejects.toThrow(
			'A droplet named saha-textile-tools exists already; the console makes no second one.',
		);
	});

	it('makes one server when Create is pressed twice', async () => {
		const { jobs, calls } = setup();
		const [first, second] = await Promise.all([go(jobs), go(jobs)]);
		expect(second.id).toBe(first.id);
		await done(jobs, first.id);
		expect(calls.created).toHaveLength(1);
	});
});
