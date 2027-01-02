import { randomBytes } from 'node:crypto';
import { resolveNs } from 'node:dns/promises';
import { Socket } from 'node:net';

import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
	AGENT_ACCESS_STEP,
	CLOSED_PORTS,
	CREATE_STEPS,
	type DeployToken,
	type ReachCheck,
	type Reachable,
	DESTROY_STEPS,
	FINISH_STEPS,
	RENEW_STEPS,
	SERVER_TARGETS,
	TOOLS_ENVIRONMENT,
	TOOLS_INFISICAL,
	TOOLS_VOLUME,
	type LeftItem,
	type DoCatalog,
	type DropletDraft,
	type DropletJob,
	type DropletJobStep,
	type KeyKind,
	type Project,
	type Repository,
	type StartDropletCreate,
	dropletCost,
	dropletRequestOf,
	secretsSourceOf,
	serverTargetOf,
	sshHostOf,
	layoutSshHostOf,
} from '@saha-textile/release-console-contracts';

import { agentDepsOf } from './agent-access.js';
import { type LayoutDeps, layoutDepsOf, type LayoutTarget } from './layout-server.js';
import { LayoutPlanner } from '../layouts/layout-planner.js';
import { LayoutsService } from '../layouts/layouts.service.js';
import { india } from '../products/kit.js';
import { ProjectsService } from '../projects/projects.service.js';
import { RunnerClient } from '../runner/runner-client.js';
import { PublicAddress } from '../server-mode/public-address.js';
import { ConsoleStore } from '../store/console-store.js';
import { AGENTS_APP, AGENTS_PATH, type AgentsApp, cfWrites, zoneFor } from '../vendors/cf-writes.js';
import { digitalOceanAdapter } from '../vendors/digitalocean.adapter.js';
import { cloudflareRanges, doWrites, firewallBody } from '../vendors/do-writes.js';
import { VendorError } from '../vendors/http.js';

/**
 * The Release Console's own server (tools brief, approved 7 Dec 2026, its step table): its own tunnel and first-boot
 * file, its volume found or made, the droplet, a firewall letting nothing in, the tunnel up. Then (owner, 7 Dec: "let
 * Create fill the tools GitHub environment too") the same SSH host, Access, GitHub environment, identity and host-key
 * steps a staging or production create ends with, for the `tools` environment deploy-tools.yml runs in. Deploy tools
 * itself stays apart.
 */
export const TOOLS_STEPS: readonly (readonly [string, string])[] = [
	['tunnel', 'Tunnel: the tools server’s own SSH tunnel'],
	['first-boot', 'First-boot file: tools-first-boot.mjs on this machine'],
	['volume', 'Volume: the console’s, found or made'],
	['droplet', 'Droplet: made and switched on'],
	['firewall', 'Cloud firewall: nothing comes in'],
	['tunnel-up', 'Tunnel up: Server ready'],
	['ssh-host', 'SSH host name through the tunnel'],
	['access', 'Cloudflare Access: the deploy job and the people on the list'],
	['github', 'GitHub environment: variables and secrets'],
	['identity', 'Identity and approval: INFISICAL_IDENTITY_ID, a required reviewer, branch and tag rules'],
	['known-hosts', 'The server’s SSH host key, read through the tunnel'],
	['deploy-tools', 'Deploy tools: not run here'],
];
/** Everything out, nothing in (the console is reached only through its tunnel and Cloudflare Access). */
const ALL_OUT = { addresses: ['0.0.0.0/0', '::/0'] };
/** tools-first-boot.mjs keeps the tools server's deploy key pair in ~/.release-console/servers/saha-textile-tools/. */
const TOOLS_KEY_OF = { project: 'saha-textile', environment: TOOLS_ENVIRONMENT };
/**
 * One of a layout's servers (the lead's 7 Dec follow-up; layouts brief A8): its own keys and tunnel, its SSH name, the
 * environment's Access, its first boot from the layout, volume, droplet, tunnel up, then PRIVATE_IP in /servers.
 */
export const LAYOUT_STEPS: readonly (readonly [string, string])[] = [
	['keys', 'Keys made on this machine: deploy key and host key, saved in Infisical /servers'],
	['tunnel', 'Cloudflare tunnel for the server'],
	['ssh-host', 'SSH host name through the tunnel'],
	['access', 'Cloudflare Access: the deploy job and the people on the list'],
	['agent-access', AGENT_ACCESS_STEP],
	['first-boot', 'First-boot file filled in on this machine, from the layout'],
	['volume', 'Block storage volume'],
	['droplet', 'Request accepted by DigitalOcean'],
	['active', 'Server built and switched on'],
	['project', 'Moved into the DigitalOcean project'],
	['firewall', 'Cloud Firewall attached'],
	['dns', 'DNS records at Cloudflare, or DigitalOcean for a domain delegated there'],
	['tunnel-up', 'First boot done: the tunnel is up'],
	['private-ip', 'PRIVATE_IP saved in Infisical /servers'],
	['github', 'GitHub environment: variables and secrets'],
	['known-hosts', 'The server’s SSH host key, read through the tunnel'],
];

/** The four certificate files a server's /infrastructure holds (render.mjs, deploy.sh). */
const CERT_FILES = ['origin.pem', 'origin.key', 'origin-ca.pem', 'cloudflare-client-ca.pem'];

/** What a job calls; the tests pass made-up vendors and a made-up helper. */
export interface JobDeps {
	catalog: (key: string) => Promise<DoCatalog>;
	do: typeof doWrites;
	cf: typeof cfWrites;
	ranges: () => Promise<string[]>;
	/** The helper on the console's machine (first-boot file, certificates, GitHub, host key). */
	helper: <T>(path: string, body: Record<string, unknown>) => Promise<T>;
	/** Which of `names` are set in an Infisical place's folder (names only). */
	infisicalSet: (
		place: { project: string; environment: string },
		folder: string,
		names: string[],
	) => Promise<Set<string>>;
	sleep: (ms: number) => Promise<void>;
	waits: { activeEvery: number; activeFor: number; tunnelEvery: number; tunnelFor: number };
	/** A domain's nameservers, to tell a domain delegated to DigitalOcean (Release Path brief C15). */
	nameservers: (domain: string) => Promise<string[]>;
	/** Whether a TCP port answers on a public address, from this machine (the outside check, C16). */
	probe: (host: string, port: number) => Promise<boolean>;
	/** The HTTP status of an address through Cloudflare (0 when nothing answers), for the reachable card. */
	health: (url: string) => Promise<number>;
	/** A layout server's create: Run › Layout's reading of the layout, its keys and its /servers names. */
	layout?: LayoutDeps;
	/** Each server's agent Access token: the console's public host, and where the agents' AUD tag is saved. */
	agents?: AgentDeps;
}

/**
 * A server agent's Access service token's name: its project, its environment and its droplet, so two environments'
 * `db-1`, or a second droplet of an environment, never share one (`saha-textile · staging · saha-textile-staging-db-1
 * agent`). Every match is on this whole name.
 */
export const agentTokenName = (projectId: string, environment: string, droplet: string): string =>
	`${projectId} · ${environment} · ${droplet} agent`;

/** What the agent-access step needs beside Cloudflare: where the agents send, and the /tools write. */
export interface AgentDeps {
	/** The console's public host (console.sahatextile.com), or null while it has none. */
	host: () => string | null;
	/** Saves the agents' Access application's AUD tag in the tools project's /tools; false when it could not. */
	saveAud: (aud: string) => Promise<boolean>;
}

/** A TCP connect with a short wait: true when the port answers. */
function probeTcp(host: string, port: number, ms = 4000): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = new Socket();
		const done = (open: boolean) => {
			socket.destroy();
			resolve(open);
		};
		socket.setTimeout(ms, () => done(false));
		socket.once('connect', () => done(true));
		socket.once('error', () => done(false));
		socket.connect(port, host);
	});
}

interface Keys {
	doKey: string;
	cfKey: string;
	zones: string[];
}

/** What the later steps need from the earlier ones; never shown, never stored. */
interface Carry {
	zone: { id: string; name: string; accountId: string } | null;
	tunnel: { id: string; accountId: string } | null;
	tunnelToken: string;
	sshHost: string;
	token: { clientId: string; clientSecret: string } | null;
	aop: { certId: string } | null;
	userData: string;
	volumeId: string | null;
	/** Hosts whose records live on DigitalOcean DNS (a domain delegated there), with that domain. */
	doHosts: Map<string, string>;
	/** What is left for the owner, for the ready card. */
	left: LeftItem[];
}

interface CreateInput {
	d: DropletDraft;
	domains: string[];
	keys: Keys;
	password: string;
	emails: string[];
	projectId: string;
	repository: string;
	target: string;
	place: { project: string; environment: string } | null;
	/** The branch the GitHub environment deploys from (its branch rule). */
	branch: string;
}

class Stop extends Error {}

/**
 * DigitalOcean › Droplets: creates a server step by step after the PIN (brief v7, Creating; plan §5
 * and §9; owner 21 Nov), and destroys a staging or development one in reverse. Jobs live in memory
 * while the console runs; the audit log keeps who did what. Production is never destroyed here.
 */
@Injectable()
export class DropletJobs {
	private readonly jobs = new Map<string, DropletJob & { projectId: string; repoId: string }>();
	deps: JobDeps;

	constructor(
		private readonly projects: ProjectsService,
		private readonly store: ConsoleStore,
		private readonly runner: RunnerClient,
		@Optional() @Inject(LayoutsService) layouts?: LayoutsService,
		@Optional() @Inject(LayoutPlanner) planner?: LayoutPlanner,
		@Optional() @Inject(PublicAddress) address?: PublicAddress,
	) {
		this.deps = {
			catalog: (key) => digitalOceanAdapter.catalog(key),
			do: doWrites,
			cf: cfWrites,
			ranges: cloudflareRanges,
			helper: (path, body) => runner.call('POST', path, body, 240_000),
			infisicalSet: async (place, folder, names) => {
				const q = new URLSearchParams({
					project: place.project,
					environment: place.environment,
					folder,
					fresh: '1',
				});
				const answer = await runner.call<{ folders?: { rows?: { name: string; state: string }[] }[] }>(
					'GET',
					`/secrets?${q.toString()}`,
					undefined,
					120_000,
				);
				const rows = (answer.folders ?? []).flatMap((f) => f.rows ?? []);
				return new Set(rows.filter((r) => names.includes(r.name) && r.state === 'set').map((r) => r.name));
			},
			sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
			waits: { activeEvery: 5_000, activeFor: 300_000, tunnelEvery: 10_000, tunnelFor: 900_000 },
			nameservers: (domain) => resolveNs(domain).catch(() => []),
			probe: (host, port) => probeTcp(host, port),
			health: (url) =>
				fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'manual' })
					.then((r) => r.status)
					.catch(() => 0),
			...(layouts && planner ? { layout: layoutDepsOf(layouts, planner) } : {}),
			...(address
				? { agents: agentDepsOf(address, (path, body) => runner.call('POST', path, body, 240_000)) }
				: {}),
		};
	}

	/**
	 * On the console's server, Create, Finish setup and Renew token are On the Mac only: each needs the Mac helper (the
	 * first-boot file, the GitHub environment), so it is refused before its first cloud write (review R5 F1).
	 */
	refuseOnServer(kind: 'create' | 'finish' | 'renew'): void {
		this.runner.refuseOnServer(
			kind === 'create'
				? 'Create fills in the droplet’s first-boot file on the Mac, with the Mac’s own Infisical sign-in. Open the console on the Mac to create it.'
				: 'Finish setup and Renew token save the server’s deploy token in GitHub through the Mac helper. Open the console on the Mac to run them.',
		);
	}

	list(projectId: string, repoId: string): DropletJob[] {
		return [...this.jobs.values()]
			.filter((j) => j.projectId === projectId && j.repoId === repoId)
			.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
			.map((j) => this.view(j));
	}

	get(id: string): DropletJob {
		const j = this.jobs.get(id);
		if (!j) throw new NotFoundException('No such job: the console may have restarted since.');
		return this.view(j);
	}

	/** The write keys for this repository's DigitalOcean and Cloudflare slots. */
	private async keys(project: Project, repo: Repository, slotId: string): Promise<Keys> {
		const slot = repo.cloud.find((c) => c.id === slotId && c.vendor === 'digitalocean');
		if (!slot) throw new BadRequestException('This repository has no such DigitalOcean slot.');
		const value = async (keyIds: string[], kind: KeyKind) => {
			const ref = project.keys.find((k) => keyIds.includes(k.id) && k.kind === kind);
			return ref ? this.projects.valueOf(ref) : null;
		};
		const doKey = await value(slot.keyIds, 'do-change');
		if (!doKey)
			throw new BadRequestException(
				'Creating needs the DigitalOcean full-access key: link it on the Connections screen.',
			);
		const edge = repo.edge.find((e) => e.vendor === 'cloudflare');
		const cfKey = edge ? await value(edge.keyIds, 'cf-change') : null;
		if (!edge || !cfKey)
			throw new BadRequestException(
				'Creating needs the Cloudflare full-access key for the tunnel, Access and DNS: link it on the Connections screen.',
			);
		return { doKey, cfKey, zones: edge.zones };
	}

	async startCreate(
		projectId: string,
		repoId: string,
		slotId: string,
		input: StartDropletCreate,
	): Promise<DropletJob> {
		const { project, repo } = this.projects.repository(projectId, repoId);
		const d = input.draft;
		if (d.environment === TOOLS_ENVIRONMENT) return this.startTools(projectId, repoId, slotId, input);
		if (d.layoutServer) return this.startLayout(projectId, repoId, slotId, input);
		const env = repo.environments.find((e) => e.name === d.environment);
		if (!env || env.cloudId !== slotId)
			throw new BadRequestException(`${d.environment} is not an environment on this DigitalOcean account.`);
		if (input.confirm.trim() !== d.environment) throw new BadRequestException(`Type ${d.environment} to confirm.`);
		if (d.quantity !== 1 || d.names.length !== 1)
			throw new BadRequestException('The console creates one server per environment at a time.');
		if (!d.sshKeyIds.length) throw new BadRequestException('Pick at least one SSH key.');
		const target = serverTargetOf(env.name);
		if (d.firstBoot && !target)
			throw new BadRequestException(
				`${env.label} is neither development, staging nor production, so deploy.yml has no place for it.`,
			);
		const keys = await this.keys(project, repo, slotId);
		// One name, checked above.
		const name = d.names[0] as string;
		// Asked again after it was made (the first job has ended, or the console has restarted since): a second droplet of
		// that name would cost as much again, and making it would end the first one's deploy token.
		if (!this.going(projectId, 'create', name) && (await this.deps.do.dropletsNamed(keys.doKey, name)).length)
			throw new BadRequestException(`A droplet named ${name} exists already; the console makes no second one.`);
		if (d.firstBoot) {
			// Checked before anything is made: SSH goes through Cloudflare Access (plan §5).
			const zoneName = zoneFor(env.domains[0] ?? '', keys.zones) ?? keys.zones[0];
			if (!zoneName) throw new BadRequestException('The repository names no Cloudflare zone for the tunnel.');
			const zone = await this.deps.cf.zone(keys.cfKey, zoneName);
			if (!(await this.deps.cf.accessEnabled(keys.cfKey, zone.accountId)))
				throw new BadRequestException(
					'Cloudflare Zero Trust is not switched on for this account, and the server’s SSH goes through it. In Cloudflare, open Zero Trust, choose a team name and the Free plan, then create again.',
				);
		}
		const size = (await this.deps.catalog(keys.doKey)).sizes.find((s) => s.slug === d.size);
		const cost = dropletCost(d, size);
		const going = this.going(projectId, 'create', name);
		if (going) return going;
		this.startedWith(
			projectId,
			input.sshEmails,
			`${name}: ${d.size} in ${d.region} (${d.image}), $${cost.total.toFixed(2)} a month, started with the PIN`,
		);
		const job = this.newJob(projectId, repoId, 'create', d.environment, name, CREATE_STEPS);
		job.monthly = cost.total;
		job.hourly = cost.hourly;
		const source = secretsSourceOf(repo, env.name);
		void this.runCreate(job, {
			d,
			domains: env.domains,
			keys,
			password: input.adminPassword,
			emails: input.sshEmails,
			projectId,
			repository: repo.sourceCode.repository,
			target: target ?? '',
			place: source.kind === 'infisical' ? source.place : null,
			branch: env.branch || (target ? SERVER_TARGETS[target].branch : ''),
		});
		return this.view(job);
	}

	async startDestroy(
		projectId: string,
		repoId: string,
		slotId: string,
		input: { confirm: string; dropletId: number },
	): Promise<DropletJob> {
		const { project, repo } = this.projects.repository(projectId, repoId);
		const keys = await this.keys(project, repo, slotId);
		const servers = await this.deps.do.dropletsTagged(keys.doKey, projectId);
		const target = servers.find((s) => s.id === input.dropletId);
		if (!target) throw new BadRequestException(`No droplet tagged ${projectId} has that id.`);
		if (input.confirm.trim() !== target.name) throw new BadRequestException(`Type ${target.name} to confirm.`);
		const envName = target.name.startsWith(`${projectId}-`) ? target.name.slice(projectId.length + 1) : '';
		if (/prod/i.test(envName) || /prod/i.test(target.name))
			throw new BadRequestException('Production is never destroyed from the console.');
		const env = repo.environments.find((e) => e.name === envName);
		const going = this.going(projectId, 'destroy', target.name);
		if (going) return going;
		this.store.audit(projectId, 'droplet-destroy', `${target.name} (${target.id}): destroy started with the PIN`);
		const job = this.newJob(projectId, repoId, 'destroy', envName || target.name, target.name, DESTROY_STEPS);
		job.dropletId = target.id;
		job.ipv4 = target.ipv4;
		void this.runDestroy(job, target, envName, env?.domains ?? [], keys, projectId, repoId);
		return this.view(job);
	}

	/**
	 * Rewrites the Access rule on every server of the project after its SSH list changed; the deploy
	 * job's token rule is kept. Answers which SSH hosts were updated.
	 */
	async updateSshList(projectId: string): Promise<string[]> {
		const project = this.projects.project(projectId);
		const done: string[] = [];
		for (const repo of project.repositories) {
			const slot = repo.cloud.find((c) => c.vendor === 'digitalocean');
			if (!slot || !repo.edge.some((e) => e.vendor === 'cloudflare')) continue;
			const keys = await this.keys(project, repo, slot.id).catch(() => null);
			if (!keys) continue;
			for (const env of repo.environments.filter((e) => e.cloudId === slot.id)) {
				const zoneName = zoneFor(env.domains[0] ?? '', keys.zones) ?? keys.zones[0];
				if (!zoneName) continue;
				const zone = await this.deps.cf.zone(keys.cfKey, zoneName);
				const host = sshHostOf(env.name, zone.name);
				if (!(await this.deps.cf.accessAppFor(keys.cfKey, zone.accountId, host))) continue;
				const name = `${projectId}-${env.name}`;
				const [tokenId] = await this.deps.cf.serviceTokensNamed(keys.cfKey, zone.accountId, `${name} deploy`);
				const [observerTokenId] = await this.deps.cf.serviceTokensNamed(
					keys.cfKey,
					zone.accountId,
					`${name} observer`,
				);
				await this.deps.cf.emailCodeSignIn(keys.cfKey, zone.accountId);
				await this.deps.cf.accessApp(keys.cfKey, zone.accountId, {
					name: `${name} SSH`,
					host,
					tokenId: tokenId ?? null,
					observerTokenId: observerTokenId ?? null,
					emails: project.sshEmails,
				});
				done.push(host);
				await this.deps.cf.warpEnrollment(keys.cfKey, zone.accountId, project.sshEmails);
			}
		}
		return done;
	}

	// ---------------------------------------------------------------- the console's own server

	/** Checks the tools server's draft, the keys and the name, then runs its own steps (tools brief). */
	private async startTools(
		projectId: string,
		repoId: string,
		slotId: string,
		input: StartDropletCreate,
	): Promise<DropletJob> {
		const { project, repo } = this.projects.repository(projectId, repoId);
		const d = input.draft;
		if (input.confirm.trim() !== d.environment) throw new BadRequestException(`Type ${d.environment} to confirm.`);
		if (d.quantity !== 1 || d.names.length !== 1)
			throw new BadRequestException('The console has one server of its own.');
		if (!d.sshKeyIds.length) throw new BadRequestException('Pick at least one SSH key.');
		if (!d.firstBoot || d.volumeName !== TOOLS_VOLUME)
			throw new BadRequestException(
				`The console's server needs its first-boot file and its volume ${TOOLS_VOLUME}.`,
			);
		const keys = await this.keys(project, repo, slotId);
		const zoneName = keys.zones[0];
		if (!zoneName) throw new BadRequestException('The repository names no Cloudflare zone for the tunnel.');
		const zone = await this.deps.cf.zone(keys.cfKey, zoneName);
		if (!(await this.deps.cf.accessEnabled(keys.cfKey, zone.accountId)))
			throw new BadRequestException(
				'Cloudflare Zero Trust is not switched on for this account, and the server’s SSH goes through it. In Cloudflare, open Zero Trust, choose a team name and the Free plan, then create again.',
			);
		// One name, checked above.
		const name = d.names[0] as string;
		if ((await this.deps.do.dropletsNamed(keys.doKey, name)).length)
			throw new BadRequestException(`A droplet named ${name} exists already; the console makes no second one.`);
		const found = (await this.deps.do.volumesNamed(keys.doKey, TOOLS_VOLUME)).some((v) => v.region === d.region);
		const size = (await this.deps.catalog(keys.doKey)).sizes.find((s) => s.slug === d.size);
		const cost = dropletCost(d, size, found);
		const going = this.going(projectId, 'create', name);
		if (going) return going;
		this.startedWith(
			projectId,
			input.sshEmails,
			`${name}: the console's own server, ${d.size} in ${d.region} (${d.image}), $${cost.total.toFixed(2)} a month, started with the PIN`,
		);
		const job = this.newJob(projectId, repoId, 'create', d.environment, name, TOOLS_STEPS);
		job.monthly = cost.total;
		job.hourly = cost.hourly;
		// The tools deploy identity reads /tools in the console's own project, saha-textile-tools (deploy-tools.yml).
		void this.runTools(job, {
			d,
			keys,
			zone,
			password: input.adminPassword,
			projectId,
			emails: input.sshEmails,
			repository: repo.sourceCode.repository,
			place: { ...TOOLS_INFISICAL },
		});
		return this.view(job);
	}

	/** Tunnel, first-boot file, volume, droplet, firewall, tunnel up; then it stops at Server ready (T3 A). */
	private async runTools(
		job: DropletJob,
		o: {
			d: DropletDraft;
			keys: Keys;
			zone: { id: string; name: string; accountId: string };
			password: string;
			projectId: string;
			emails: string[];
			repository: string;
			place: { project: string; environment: string } | null;
		},
	): Promise<void> {
		const { deps } = this;
		const { d, keys, zone } = o;
		const name = job.name;
		const up = d.region.toUpperCase();
		const left: LeftItem[] = [];
		let tunnelId = '';
		let tunnelToken = '';
		let userData = '';
		let volumeId = '';
		try {
			await this.step(job, 'tunnel', async () => {
				const found = await deps.cf.tunnelNamed(keys.cfKey, zone.accountId, name);
				const t = found ?? (await deps.cf.createTunnel(keys.cfKey, zone.accountId, name));
				tunnelId = t.id;
				tunnelToken = await deps.cf.tunnelToken(keys.cfKey, zone.accountId, t.id);
				return `${found ? 'kept' : 'created'} tunnel ${name} · its token read for the first-boot file · SSH reaches the server only through it`;
			});
			await this.step(job, 'first-boot', async () => {
				// startTools refused a draft without an SSH key.
				const adminKey = await deps.do.publicKey(keys.doKey, d.sshKeyIds[0] as number);
				const out = await deps.helper<{ userData: string }>('/server/tools-first-boot', {
					adminKey,
					password: o.password,
					tunnelToken,
					volume: TOOLS_VOLUME,
				});
				userData = out.userData;
				const kb = Math.round(Buffer.byteLength(userData) / 1024);
				return `docker/release-console/first-boot.yaml: admin key, deploy key (its private half stays on this machine), password hash, tunnel token and volume filled in · ${kb} KB`;
			});
			await this.step(job, 'volume', async () => {
				const all = await deps.do.volumesNamed(keys.doKey, TOOLS_VOLUME);
				const here = all.find((v) => v.region === d.region);
				const elsewhere = all[0];
				if (!here && elsewhere)
					throw new Stop(
						`${TOOLS_VOLUME} is in ${elsewhere.region.toUpperCase()}; a volume cannot change region. Pick ${elsewhere.region.toUpperCase()} or make the server there.`,
					);
				if (here?.dropletIds.length) throw new Stop(`${TOOLS_VOLUME} is attached to another droplet.`);
				if (here) {
					volumeId = here.id;
					return `${TOOLS_VOLUME} found in ${up} · attached; nothing is made`;
				}
				volumeId = await deps.do.createVolume(keys.doKey, {
					size_gigabytes: d.volumeGb,
					name: TOOLS_VOLUME,
					region: d.region,
					filesystem_type: 'ext4',
					tags: d.tags,
				});
				return `POST /v2/volumes · ${TOOLS_VOLUME} made: ${d.volumeGb} GB ext4 in ${up}`;
			});
			await this.step(job, 'droplet', async () => {
				const body = dropletRequestOf(d);
				body['user_data'] = userData;
				body['volumes'] = [volumeId];
				const id = await deps.do.createDroplet(keys.doKey, body);
				job.dropletId = id;
				const until = Date.now() + deps.waits.activeFor;
				for (;;) {
					const s = await deps.do.droplet(keys.doKey, id);
					if (s.status === 'active') {
						job.ipv4 = s.ipv4;
						job.ipv6 = s.ipv6;
						job.privateIp = s.privateIp;
						break;
					}
					if (Date.now() > until)
						throw new Stop(`Still ${s.status} after ${deps.waits.activeFor / 60_000} minutes.`);
					await deps.sleep(deps.waits.activeEvery);
				}
				if (d.projectId)
					await deps.do.assign(keys.doKey, d.projectId, [`do:droplet:${id}`, `do:volume:${volumeId}`]);
				return `POST /v2/droplets → droplet ${id} · active${d.projectId ? ' · moved into the DigitalOcean project with its volume' : ''}`;
			});
			// The droplet step above set it, or stopped the job.
			const id = job.dropletId as number;
			await this.step(job, 'firewall', async () => {
				if ((await deps.do.firewallsNamed(keys.doKey, name)).length)
					throw new Stop(`A Cloud Firewall named ${name} exists already; remove it first.`);
				await deps.do.createFirewall(keys.doKey, {
					name,
					inbound_rules: [],
					outbound_rules: [
						{ protocol: 'tcp', ports: 'all', destinations: ALL_OUT },
						{ protocol: 'udp', ports: 'all', destinations: ALL_OUT },
						{ protocol: 'icmp', destinations: ALL_OUT },
					],
					droplet_ids: [id],
					tags: [],
				});
				return `${name} · nothing comes in: the console is reached only through its tunnel and Cloudflare Access · all outbound`;
			});
			await this.step(job, 'tunnel-up', async () => {
				const until = Date.now() + deps.waits.tunnelFor;
				for (;;) {
					const links = await deps.cf.tunnelConnections(keys.cfKey, zone.accountId, tunnelId);
					if (links > 0)
						return `cloudflared connected · ${links} link${links === 1 ? '' : 's'} · Server ready`;
					if (Date.now() > until)
						throw new Stop(
							'The tunnel has not connected yet. First boot may still be running: open the Recovery Console on DigitalOcean to look.',
						);
					await deps.sleep(deps.waits.tunnelEvery);
				}
			});
			// The tools GitHub environment, as a staging or production create fills its own (owner, 7 Dec).
			const sshHost = sshHostOf(TOOLS_ENVIRONMENT, zone.name);
			await this.step(job, 'ssh-host', async () => {
				job.sshHost = sshHost;
				await deps.cf.routeSsh(keys.cfKey, zone.accountId, tunnelId, sshHost);
				const r = await deps.cf.pointTunnel(keys.cfKey, zone.id, sshHost, tunnelId);
				return `${sshHost} → ssh://localhost:22 in the tunnel · DNS ${r === 'created' ? 'added' : 'already there'}`;
			});
			let token = { clientId: '', clientSecret: '' };
			await this.step(job, 'access', async () => {
				const tokenName = `${name} deploy`;
				for (const old of await deps.cf.serviceTokensNamed(keys.cfKey, zone.accountId, tokenName))
					await deps.cf.deleteServiceToken(keys.cfKey, zone.accountId, old);
				const t = await deps.cf.serviceToken(keys.cfKey, zone.accountId, tokenName);
				token = { clientId: t.clientId, clientSecret: t.clientSecret };
				const codeAdded = await deps.cf.emailCodeSignIn(keys.cfKey, zone.accountId);
				await deps.cf.accessApp(keys.cfKey, zone.accountId, {
					name: `${name} SSH`,
					host: sshHost,
					tokenId: t.id,
					observerTokenId: null,
					emails: o.emails,
				});
				const people = `${o.emails.length} ${o.emails.length === 1 ? 'person' : 'people'} on the list`;
				return `${sshHost}: the deploy job's new service token and ${people}${codeAdded ? ' · sign-in by email code added' : ''}`;
			});
			const target = { repository: o.repository, target: TOOLS_ENVIRONMENT };
			await this.step(job, 'github', async () => {
				const r = await deps.helper<{ environmentMade: boolean; set: string[] }>('/github/environment', {
					repository: o.repository,
					environment: TOOLS_ENVIRONMENT,
					variables: { SERVER_SSH_HOST: sshHost },
					secrets: { CF_ACCESS_CLIENT_ID: token.clientId, CF_ACCESS_CLIENT_SECRET: token.clientSecret },
					deployKeyOf: TOOLS_KEY_OF,
				});
				return `${o.repository} · environment ${TOOLS_ENVIRONMENT}${r.environmentMade ? ' (made)' : ''} · set ${r.set.join(', ')}`;
			});
			// Deploy tools runs from the production branch, where the console's code is released.
			await this.identityStep(
				job,
				{ ...target, place: o.place, branch: SERVER_TARGETS.production.branch },
				{ left },
			);
			// Finish setup is an environment server's; here the reviewer is needed before Deploy tools runs.
			for (const x of left)
				x.text = x.text.replace(', then press Finish setup.', ', before you run Deploy tools.');
			await this.step(job, 'known-hosts', async () => {
				const { line } = await deps.helper<{ line: string }>('/server/known-hosts', {
					host: sshHost,
					tokenId: token.clientId,
					tokenSecret: token.clientSecret,
				});
				await deps.helper('/github/environment', {
					repository: o.repository,
					environment: TOOLS_ENVIRONMENT,
					variables: { SERVER_SSH_KNOWN_HOSTS: line },
				});
				return `${line.split(' ').slice(0, 2).join(' ')} · saved as SERVER_SSH_KNOWN_HOSTS`;
			});
			this.skip(
				job,
				'deploy-tools',
				'Not run here: start the console with the workflow Deploy tools when you choose.',
			);
			job.left = left;
			this.finish(job, null);
			this.store.audit(
				o.projectId,
				'droplet-created',
				`${name} (${id}) ready · the console's own server · ${job.ipv4}`,
			);
		} catch (err) {
			const message = this.reason(err);
			this.finish(job, message);
			this.store.audit(o.projectId, 'droplet-create-failed', `${name}: ${message}`);
		}
	}

	// ---------------------------------------------------------------- one of a layout's servers

	/** Checks a layout server's draft against its environment's layout, then runs its own steps (LAYOUT_STEPS). */
	private async startLayout(
		projectId: string,
		repoId: string,
		slotId: string,
		input: StartDropletCreate,
	): Promise<DropletJob> {
		const { project, repo } = this.projects.repository(projectId, repoId);
		const d = input.draft;
		// startCreate sent only a draft that names a layout server.
		const server = d.layoutServer as string;
		const env = repo.environments.find((e) => e.name === d.environment);
		if (!env || env.cloudId !== slotId)
			throw new BadRequestException(`${d.environment} is not an environment on this DigitalOcean account.`);
		if (input.confirm.trim() !== d.environment) throw new BadRequestException(`Type ${d.environment} to confirm.`);
		if (d.quantity !== 1 || d.names.length !== 1)
			throw new BadRequestException('A layout server is made one at a time.');
		if (!d.sshKeyIds.length) throw new BadRequestException('Pick at least one SSH key.');
		if (!d.firstBoot)
			throw new BadRequestException(`${server} needs its first-boot file: the layout's parts start from it.`);
		const reader = this.deps.layout;
		if (!reader)
			throw new BadRequestException("This console cannot read layouts, so it cannot make a layout's server.");
		const keys = await this.keys(project, repo, slotId);
		const layout = await reader.target(projectId, repoId, env.name, server);
		const name = `${projectId}-${layout.target}-${server}`;
		if (d.names[0] !== name) throw new BadRequestException(`A layout's server is named ${name}.`);
		// The layout's servers reach each other on the region's private network, so a server stays in its layout's region.
		if (d.region !== layout.entry.region)
			throw new BadRequestException(
				`${server}'s layout puts it in ${layout.entry.region.toUpperCase()}: the other servers reach it on the private network there. Change the region on Run › Layout first.`,
			);
		if (layout.droplet)
			throw new BadRequestException(`${server} has a droplet already; the console makes no second one.`);
		const zone = await this.deps.cf.zone(keys.cfKey, layout.zone);
		if (!(await this.deps.cf.accessEnabled(keys.cfKey, zone.accountId)))
			throw new BadRequestException(
				'Cloudflare Zero Trust is not switched on for this account, and the server’s SSH goes through it. In Cloudflare, open Zero Trust, choose a team name and the Free plan, then create again.',
			);
		if ((await this.deps.do.dropletsNamed(keys.doKey, name)).length)
			throw new BadRequestException(`A droplet named ${name} exists already; the console makes no second one.`);
		const size = (await this.deps.catalog(keys.doKey)).sizes.find((s) => s.slug === d.size);
		const cost = dropletCost(d, size);
		const going = this.going(projectId, 'create', name);
		if (going) return going;
		this.startedWith(
			projectId,
			input.sshEmails,
			`${name}: ${server} of the ${layout.target} layout, ${d.size} in ${d.region} (${d.image}), $${cost.total.toFixed(2)} a month, started with the PIN`,
		);
		const job = this.newJob(projectId, repoId, 'create', d.environment, name, LAYOUT_STEPS);
		job.layoutServer = server;
		job.monthly = cost.total;
		job.hourly = cost.hourly;
		void this.runLayout(job, {
			d,
			keys,
			zone,
			layout,
			reader,
			server,
			envName: env.name,
			password: input.adminPassword,
			projectId,
			emails: input.sshEmails,
		});
		return this.view(job);
	}

	/**
	 * Keys, tunnel, SSH name, Access, first boot, volume, droplet, tunnel up, then PRIVATE_IP. The single server's
	 * GitHub variables, host-key read, 443 firewall and DNS are not this server's: the deploy reads /servers/<server>,
	 * its host key is set in advance, and Run › Layout makes its firewall and names from the layout.
	 */
	private async runLayout(
		job: DropletJob,
		o: {
			d: DropletDraft;
			keys: Keys;
			zone: { id: string; name: string; accountId: string };
			layout: LayoutTarget;
			reader: LayoutDeps;
			server: string;
			envName: string;
			password: string;
			projectId: string;
			emails: string[];
		},
	): Promise<void> {
		const { deps } = this;
		const { d, keys, zone, layout, server } = o;
		const name = job.name;
		const target = layout.target;
		let tunnelId = '';
		let tunnelToken = '';
		let userData = '';
		let volumeId: string | null = null;
		try {
			await this.step(job, 'keys', async () => {
				const r = await o.reader.keys({ project: o.projectId, environment: target, server, zone: layout.zone });
				return `${r.saved.join(', ')} saved in ${r.folder} · its host key made here, so its known_hosts line is set before it starts`;
			});
			await this.step(job, 'tunnel', async () => {
				const found = await deps.cf.tunnelNamed(keys.cfKey, zone.accountId, name);
				const t = found ?? (await deps.cf.createTunnel(keys.cfKey, zone.accountId, name));
				tunnelId = t.id;
				tunnelToken = await deps.cf.tunnelToken(keys.cfKey, zone.accountId, t.id);
				return `${found ? 'kept' : 'created'} tunnel ${name} · its token read for the first-boot file`;
			});
			const sshHost = layoutSshHostOf(target, server, zone.name);
			job.sshHost = sshHost;
			await this.step(job, 'ssh-host', async () => {
				await deps.cf.routeSsh(keys.cfKey, zone.accountId, tunnelId, sshHost);
				const r = await deps.cf.pointTunnel(keys.cfKey, zone.id, sshHost, tunnelId);
				return `${sshHost} → ssh://localhost:22 in the tunnel · DNS ${r === 'created' ? 'added' : 'already there'}`;
			});
			await this.step(job, 'access', async () => {
				// The environment's deploy job reaches each of its servers with its one service token.
				const envName = `${o.projectId}-${o.envName}`;
				const [tokenId] = await deps.cf.serviceTokensNamed(keys.cfKey, zone.accountId, `${envName} deploy`);
				const [observerTokenId] = await deps.cf.serviceTokensNamed(
					keys.cfKey,
					zone.accountId,
					`${envName} observer`,
				);
				const codeAdded = await deps.cf.emailCodeSignIn(keys.cfKey, zone.accountId);
				await deps.cf.accessApp(keys.cfKey, zone.accountId, {
					name: `${name} SSH`,
					host: sshHost,
					tokenId: tokenId ?? null,
					observerTokenId: observerTokenId ?? null,
					emails: o.emails,
				});
				const people = `${o.emails.length} ${o.emails.length === 1 ? 'person' : 'people'} on the list`;
				if (!tokenId)
					job.left.push({
						text: `No ${o.envName} deploy token was found, so ${server}'s Access application lets in only the people on the list. Finish setup on ${o.envName}'s server makes the token; until ${server}'s Access application has it, the deploy cannot reach ${server}.`,
						blocking: true,
					});
				const deploy = tokenId
					? `${o.envName}'s deploy token`
					: `no ${o.envName} deploy token yet (Finish setup on ${o.envName}'s server makes it)`;
				return `${sshHost}: ${deploy} and ${people}${codeAdded ? ' · sign-in by email code added' : ''}`;
			});
			await this.agentAccess(job, {
				cfKey: keys.cfKey,
				accountId: zone.accountId,
				projectId: o.projectId,
				environment: o.envName,
				target,
				server,
				left: job.left,
			});
			await this.step(job, 'first-boot', async () => {
				// startLayout refused a draft without an SSH key.
				const adminKey = await deps.do.publicKey(keys.doKey, d.sshKeyIds[0] as number);
				const out = await deps.helper<{ userData: string; parts: string[] }>('/layout/first-boot', {
					project: o.projectId,
					environment: target,
					server,
					layout: layout.text,
					adminKey,
					password: o.password,
					tunnelToken,
				});
				userData = out.userData;
				const kb = Math.round(Buffer.byteLength(userData) / 1024);
				return `${server} runs ${out.parts.join(', ')} · admin key, deploy and observer keys, host key set in advance, password hash and tunnel token filled in · ${kb} KB`;
			});
			if (d.volumeGb > 0) {
				await this.step(job, 'volume', async () => {
					volumeId = await deps.do.createVolume(keys.doKey, {
						size_gigabytes: d.volumeGb,
						name: `${name}-data`,
						region: d.region,
						...(d.volumeFormat === 'none' ? {} : { filesystem_type: d.volumeFormat }),
						tags: d.tags,
					});
					return `POST /v2/volumes · ${name}-data · ${d.volumeGb} GB ${d.volumeFormat}`;
				});
			} else this.skip(job, 'volume', 'the layout gives this server no volume');
			await this.step(job, 'droplet', async () => {
				const body = dropletRequestOf(d);
				body['user_data'] = userData;
				if (volumeId) body['volumes'] = [volumeId];
				else delete body['volumes'];
				job.dropletId = await deps.do.createDroplet(keys.doKey, body);
				return `POST /v2/droplets → droplet ${job.dropletId}`;
			});
			// The droplet step above set it, or stopped the job.
			const id = job.dropletId as number;
			await this.step(job, 'active', async () => {
				const until = Date.now() + deps.waits.activeFor;
				for (;;) {
					const s = await deps.do.droplet(keys.doKey, id);
					if (s.status === 'active') {
						job.ipv4 = s.ipv4;
						job.ipv6 = s.ipv6;
						job.privateIp = s.privateIp;
						return 'status active';
					}
					if (Date.now() > until)
						throw new Stop(`Still ${s.status} after ${deps.waits.activeFor / 60_000} minutes.`);
					await deps.sleep(deps.waits.activeEvery);
				}
			});
			if (d.projectId) {
				const onDo = d.projectId;
				await this.step(job, 'project', async () => {
					const urns = [`do:droplet:${id}`, ...(volumeId ? [`do:volume:${volumeId}`] : [])];
					await deps.do.assign(keys.doKey, onDo, urns);
					return `POST /v2/projects/…/resources · ${urns.length} resource${urns.length === 1 ? '' : 's'}`;
				});
			} else this.skip(job, 'project', 'the account default');
			this.skip(
				job,
				'firewall',
				'Run › Layout makes this server’s firewall from the layout once its deploy has finished',
			);
			this.skip(job, 'dns', 'the layout’s public names are set by Run › Layout');
			await this.step(job, 'tunnel-up', async () => {
				const until = Date.now() + deps.waits.tunnelFor;
				for (;;) {
					const links = await deps.cf.tunnelConnections(keys.cfKey, zone.accountId, tunnelId);
					if (links > 0) return `cloudflared connected · ${links} link${links === 1 ? '' : 's'}`;
					if (Date.now() > until)
						throw new Stop(
							'The tunnel has not connected yet. First boot may still be running: open the Recovery Console on DigitalOcean to look.',
						);
					await deps.sleep(deps.waits.tunnelEvery);
				}
			});
			await this.step(job, 'private-ip', async () => {
				const ip = job.privateIp;
				if (!ip)
					throw new Stop(
						'DigitalOcean gave the droplet no private address, so the other servers cannot reach it.',
					);
				await o.reader.names(target, server, { PRIVATE_IP: ip });
				return `${ip} saved as PRIVATE_IP in /servers/${server}: the deploy reaches it inside the VPC`;
			});
			this.skip(job, 'github', `the deploy reads this server's names from /servers/${server}`);
			this.skip(
				job,
				'known-hosts',
				`set in advance: its host key is in the first boot and SSH_KNOWN_HOSTS in /servers/${server}`,
			);
			// Layout-server brief LS3 A: Create stops here; the layout's deploy brings the rest.
			job.left.push({
				text: `Run the layout's deploy on Ship › Live: ${server}'s parts, its Cloud Firewall and its public names come with it.`,
				blocking: false,
			});
			this.finish(job, null);
			this.store.audit(
				o.projectId,
				'droplet-created',
				`${name} (${id}) ready · ${server} of the ${target} layout`,
			);
		} catch (err) {
			const message = this.reason(err);
			this.finish(job, message);
			this.store.audit(o.projectId, 'droplet-create-failed', `${name}: ${message}`);
		}
	}

	// ---------------------------------------------------------------- create

	private async runCreate(job: DropletJob, o: CreateInput): Promise<void> {
		const { d } = o;
		const name = job.name;
		const c: Carry = {
			zone: null,
			tunnel: null,
			tunnelToken: '',
			sshHost: '',
			token: null,
			aop: null,
			userData: '',
			volumeId: null,
			doHosts: new Map(),
			left: [],
		};
		try {
			if (d.firstBoot) await this.reachSteps(job, o, c);
			else
				for (const k of ['tunnel', 'ssh-host', 'access', 'certificates', 'first-boot'])
					this.skip(job, k, 'no first-boot file');
			await this.serverSteps(job, o, c);
			await this.afterSteps(job, o, c);
			this.finish(job, null);
			this.store.audit(o.projectId, 'droplet-created', `${name} (${job.dropletId}) ready · ${job.ipv4}`);
		} catch (err) {
			const message = this.reason(err);
			this.finish(job, message);
			this.store.audit(o.projectId, 'droplet-create-failed', `${name}: ${message}`);
		}
	}

	/** Tunnel, SSH host, Access, certificates and the first-boot file: everything before the droplet. */
	private async reachSteps(job: DropletJob, o: CreateInput, c: Carry): Promise<void> {
		const { deps } = this;
		const { d, keys } = o;
		const name = job.name;
		const zoneName = zoneFor(o.domains[0] ?? '', keys.zones) ?? keys.zones[0] ?? '';
		const webHosts = o.domains.filter((h) => zoneFor(h, keys.zones));
		await this.step(job, 'tunnel', async () => {
			if (!zoneName) throw new Stop('The repository names no Cloudflare zone.');
			const zone = await deps.cf.zone(keys.cfKey, zoneName);
			c.zone = zone;
			const found = await deps.cf.tunnelNamed(keys.cfKey, zone.accountId, name);
			const t = found ?? (await deps.cf.createTunnel(keys.cfKey, zone.accountId, name));
			c.tunnel = { id: t.id, accountId: zone.accountId };
			c.tunnelToken = await deps.cf.tunnelToken(keys.cfKey, zone.accountId, t.id);
			return `${found ? 'kept' : 'created'} tunnel ${name} · its token read for the first-boot file`;
		});
		const zone = c.zone as unknown as NonNullable<Carry['zone']>;
		const tunnel = c.tunnel as unknown as NonNullable<Carry['tunnel']>;
		await this.step(job, 'ssh-host', async () => {
			c.sshHost = sshHostOf(d.environment, zone.name);
			job.sshHost = c.sshHost;
			await deps.cf.routeSsh(keys.cfKey, tunnel.accountId, tunnel.id, c.sshHost);
			const r = await deps.cf.pointTunnel(keys.cfKey, zone.id, c.sshHost, tunnel.id);
			return `${c.sshHost} → ssh://localhost:22 in the tunnel · DNS ${r === 'created' ? 'added' : 'already there'}`;
		});
		await this.step(job, 'access', async () => {
			const tokenName = `${name} deploy`;
			for (const old of await deps.cf.serviceTokensNamed(keys.cfKey, zone.accountId, tokenName))
				await deps.cf.deleteServiceToken(keys.cfKey, zone.accountId, old);
			const t = await deps.cf.serviceToken(keys.cfKey, zone.accountId, tokenName);
			c.token = { clientId: t.clientId, clientSecret: t.clientSecret };
			// The console's observer login gets its own token, kept beside its key on this machine only.
			const observerName = `${name} observer`;
			for (const old of await deps.cf.serviceTokensNamed(keys.cfKey, zone.accountId, observerName))
				await deps.cf.deleteServiceToken(keys.cfKey, zone.accountId, old);
			const ot = await deps.cf.serviceToken(keys.cfKey, zone.accountId, observerName);
			await deps.helper('/server/observer-token', {
				project: o.projectId,
				environment: d.environment,
				clientId: ot.clientId,
				clientSecret: ot.clientSecret,
			});
			const codeAdded = await deps.cf.emailCodeSignIn(keys.cfKey, zone.accountId);
			await deps.cf.accessApp(keys.cfKey, zone.accountId, {
				name: `${name} SSH`,
				host: c.sshHost,
				tokenId: t.id,
				observerTokenId: ot.id,
				emails: o.emails,
			});
			const people = `${o.emails.length} ${o.emails.length === 1 ? 'person' : 'people'} on the list`;
			return `${c.sshHost}: the deploy job's new service token, the console's observer token and ${people}${codeAdded ? ' · sign-in by email code added' : ''}`;
		});
		await this.agentAccess(job, {
			cfKey: keys.cfKey,
			accountId: zone.accountId,
			projectId: o.projectId,
			environment: d.environment,
			target: o.target,
			server: `saha-textile-${d.environment}`,
			left: c.left,
		});
		await this.step(job, 'certificates', async () => {
			if (!o.place)
				throw new Stop(`${d.environment} names no Infisical place, so its certificates have nowhere to live.`);
			if (!webHosts.length) throw new Stop(`${d.environment} names no domain in the Cloudflare zone.`);
			const have = await deps.infisicalSet(o.place, '/infrastructure', CERT_FILES);
			const said: string[] = [];
			const save: Record<string, unknown> = { project: o.projectId, environment: d.environment, place: o.place };
			if (have.has('origin.pem') && have.has('origin.key')) said.push('Origin Certificate kept from Infisical');
			else {
				const { csr } = await deps.helper<{ csr: string }>('/server/origin-csr', {
					project: o.projectId,
					environment: d.environment,
					hosts: webHosts,
				});
				save['certificate'] = await deps.cf.originCertificate(keys.cfKey, csr, webHosts);
				said.push(`Origin Certificate for ${webHosts.join(', ')} signed (15 years), key made on this machine`);
			}
			if (have.has('cloudflare-client-ca.pem') && (await deps.cf.originPullsOn(keys.cfKey, zone.id, webHosts)))
				said.push('origin-pulls CA kept');
			else {
				const pair = await deps.helper<{ caCertificate: string; clientCertificate: string; clientKey: string }>(
					'/server/aop-pair',
					{ project: o.projectId, environment: d.environment },
				);
				c.aop = {
					certId: await deps.cf.uploadOriginPulls(
						keys.cfKey,
						zone.id,
						pair.clientCertificate,
						pair.clientKey,
					),
				};
				save['aopCa'] = pair.caCertificate;
				said.push('our own origin-pulls CA made and its client certificate given to Cloudflare');
			}
			if (!have.has('origin-ca.pem')) save['originCa'] = true;
			if ('certificate' in save || 'aopCa' in save || 'originCa' in save) {
				const r = await deps.helper<{ saved: string[] }>('/server/certificates-save', save);
				said.push(
					`${r.saved.join(', ')} saved to ${o.place.project} · ${o.place.environment} · /infrastructure`,
				);
			}
			return said.join(' · ');
		});
		await this.step(job, 'first-boot', async () => {
			// startCreate refused a draft without an SSH key.
			const adminKey = await deps.do.publicKey(keys.doKey, d.sshKeyIds[0] as number);
			const out = await deps.helper<{ userData: string }>('/server/first-boot', {
				project: o.projectId,
				environment: d.environment,
				adminKey,
				password: o.password,
				tunnelToken: c.tunnelToken,
			});
			c.userData = out.userData;
			const kb = Math.round(Buffer.byteLength(c.userData) / 1024);
			return `admin key, deploy key (its private half stays on this machine), password hash and tunnel token filled in · ${kb} KB`;
		});
	}

	/** Volume, droplet, addresses, project, firewall and DNS. */
	private async serverSteps(job: DropletJob, o: CreateInput, c: Carry): Promise<void> {
		const { deps } = this;
		const { d, keys } = o;
		const name = job.name;
		if (d.volumeGb > 0) {
			await this.step(job, 'volume', async () => {
				c.volumeId = await deps.do.createVolume(keys.doKey, {
					size_gigabytes: d.volumeGb,
					name: `${name}-data`,
					region: d.region,
					...(d.volumeFormat === 'none' ? {} : { filesystem_type: d.volumeFormat }),
					tags: d.tags,
				});
				return `POST /v2/volumes · ${d.volumeGb} GB ${d.volumeFormat}`;
			});
		} else this.skip(job, 'volume', 'none asked for');

		await this.step(job, 'droplet', async () => {
			const body = dropletRequestOf(d);
			if (c.userData) body['user_data'] = c.userData;
			else delete body['user_data'];
			if (c.volumeId) body['volumes'] = [c.volumeId];
			else delete body['volumes'];
			job.dropletId = await deps.do.createDroplet(keys.doKey, body);
			return `POST /v2/droplets → droplet ${job.dropletId}`;
		});

		// The droplet step above set it, or stopped the job.
		const id = job.dropletId as number;
		await this.step(job, 'active', async () => {
			const until = Date.now() + deps.waits.activeFor;
			for (;;) {
				const s = await deps.do.droplet(keys.doKey, id);
				if (s.status === 'active') {
					job.ipv4 = s.ipv4;
					job.ipv6 = s.ipv6;
					job.privateIp = s.privateIp;
					return 'status active';
				}
				if (Date.now() > until)
					throw new Stop(`Still ${s.status} after ${deps.waits.activeFor / 60_000} minutes.`);
				await deps.sleep(deps.waits.activeEvery);
			}
		});

		await this.step(job, 'addresses', async () => {
			if (!job.ipv4) throw new Stop('DigitalOcean gave the droplet no public IPv4 address.');
			return [
				`IPv4 ${job.ipv4}`,
				job.ipv6 ? `IPv6 ${job.ipv6}` : '',
				job.privateIp ? `private ${job.privateIp}` : '',
			]
				.filter(Boolean)
				.join(' · ');
		});

		if (d.projectId) {
			const onDo = d.projectId;
			await this.step(job, 'project', async () => {
				const urns = [`do:droplet:${id}`, ...(c.volumeId ? [`do:volume:${c.volumeId}`] : [])];
				await deps.do.assign(keys.doKey, onDo, urns);
				return `POST /v2/projects/…/resources · ${urns.length} resource${urns.length === 1 ? '' : 's'}`;
			});
		} else this.skip(job, 'project', 'the account default');

		await this.step(job, 'firewall', async () => {
			const existing = await deps.do.firewallsNamed(keys.doKey, name);
			if (existing.length) throw new Stop(`A Cloud Firewall named ${name} exists already; remove it first.`);
			c.doHosts = await this.doHome(o);
			const open = c.doHosts.size > 0;
			await deps.do.createFirewall(keys.doKey, firewallBody(name, id, await deps.ranges(), [], open));
			// The edge serves its own Let's Encrypt certificate for such hosts (the Infisical chat's M10).
			if (open)
				c.left.push({
					text: `${[...c.doHosts.keys()].join(', ')} ${c.doHosts.size === 1 ? 'is' : 'are'} not behind Cloudflare: before the first deploy, set EDGE_TLS=public and ACME_EMAIL in Infisical’s /deployment and a DigitalOcean DNS token in /infrastructure/do-dns-token, so the server gets its own certificate (docker/production/README.md, “An environment not behind Cloudflare”).`,
					blocking: false,
				});
			return open
				? `${name} · inbound 443 from everyone: ${[...c.doHosts.keys()].join(', ')} ${c.doHosts.size === 1 ? 'is' : 'are'} on DigitalOcean DNS, not behind Cloudflare · all outbound`
				: `${name} · inbound 443 from Cloudflare's ranges only · all outbound`;
		});

		if (/prod/i.test(d.environment)) this.skip(job, 'dns', 'production: the DNS switch is its own step');
		else {
			await this.step(job, 'dns', async () => {
				const done: string[] = [];
				for (const host of o.domains) {
					const zone = zoneFor(host, keys.zones);
					const onDo = c.doHosts.get(host);
					if (!zone && onDo) {
						// The addresses step stopped the job without a public IPv4.
						const r = await deps.do.pointDoHost(keys.doKey, onDo, host, job.ipv4 as string);
						done.push(`${host} ${r === 'created' ? '→' : 'already →'} ${job.ipv4} on DigitalOcean DNS`);
						continue;
					}
					if (!zone) {
						done.push(`${host}: not in a Cloudflare zone or on DigitalOcean DNS, left alone`);
						continue;
					}
					const z = await deps.cf.zone(keys.cfKey, zone);
					const r = await deps.cf.pointHost(keys.cfKey, z.id, host, job.ipv4 as string);
					done.push(`${host} ${r === 'created' ? '→' : 'already →'} ${job.ipv4} (proxied)`);
				}
				return done.join(' · ') || 'the environment names no domains';
			});
		}
	}

	/** Origin pulls, the tunnel connecting, the GitHub environment and the host key. */
	private async afterSteps(job: DropletJob, o: CreateInput, c: Carry): Promise<void> {
		const { deps } = this;
		const { keys } = o;
		const webHosts = o.domains.filter((h) => zoneFor(h, keys.zones));
		const zoneName = zoneFor(webHosts[0] ?? '', keys.zones);
		const wallZone = c.zone ?? (zoneName ? await deps.cf.zone(keys.cfKey, zoneName) : null);
		if (wallZone && webHosts.length) {
			await this.step(job, 'zone-check', async () => {
				const mode = await deps.cf.zoneSetting(keys.cfKey, wallZone.id, 'ssl');
				const r = await deps.cf.sslStrictRule(keys.cfKey, wallZone.id, `${job.name} SSL`, webHosts);
				await deps.cf.setZoneSetting(keys.cfKey, wallZone.id, 'always_use_https', 'on');
				await deps.cf.setZoneSetting(keys.cfKey, wallZone.id, 'min_tls_version', '1.2');
				return `zone SSL ${mode || 'unknown'} kept for the rest of the zone · Full (strict) for ${webHosts.join(', ')} (rule ${r}) · Always Use HTTPS on · TLS 1.2 minimum`;
			});
		} else this.skip(job, 'zone-check', 'no hosts in a Cloudflare zone');
		// The login wall keeps a non-production shop and admin to the people on the list; the API stays open for webhooks.
		const walled = webHosts.filter((h) => !/^api[.-]/.test(h));
		if (/prod/i.test(o.d.environment)) this.skip(job, 'login-wall', 'production stays open to shoppers');
		else if (wallZone && walled.length) {
			await this.step(job, 'login-wall', async () => {
				if (!o.emails.length)
					throw new Stop('The project’s SSH list is empty, so nobody could pass the login wall.');
				const r = await deps.cf.loginWall(keys.cfKey, wallZone.accountId, {
					name: `${job.name} login wall`,
					hosts: walled,
					emails: o.emails,
				});
				return `${walled.join(', ')}: ${o.emails.length} ${o.emails.length === 1 ? 'person' : 'people'} on the list, by email code (${r}) · API hosts stay open for webhooks`;
			});
		} else this.skip(job, 'login-wall', 'no shop or admin host in a Cloudflare zone');
		const zone = c.zone;
		const aop = c.aop;
		if (aop && zone) {
			await this.step(job, 'origin-pulls', async () => {
				await deps.cf.setOriginPulls(keys.cfKey, zone.id, webHosts, aop.certId, true);
				return `${webHosts.join(', ')}: Cloudflare now shows our client certificate to the server`;
			});
		} else this.skip(job, 'origin-pulls', o.d.firstBoot ? 'already on' : 'no first-boot file');

		const tunnel = c.tunnel;
		if (tunnel) {
			await this.step(job, 'tunnel-up', async () => {
				const until = Date.now() + deps.waits.tunnelFor;
				for (;;) {
					const links = await deps.cf.tunnelConnections(keys.cfKey, tunnel.accountId, tunnel.id);
					if (links > 0) return `cloudflared connected · ${links} link${links === 1 ? '' : 's'}`;
					if (Date.now() > until)
						throw new Stop(
							'The tunnel has not connected yet. First boot may still be running: open the Recovery Console on DigitalOcean to look.',
						);
					await deps.sleep(deps.waits.tunnelEvery);
				}
			});
		} else this.skip(job, 'tunnel-up', 'no tunnel');

		if (tunnel && job.privateIp && zone) {
			const ip = job.privateIp;
			await this.step(job, 'private-access', async () => {
				await deps.cf.privateRoute(
					keys.cfKey,
					tunnel.accountId,
					tunnel.id,
					`${ip}/32`,
					`${job.name}: SSH and SFTP over WARP`,
				);
				await deps.cf.warpEnrollment(keys.cfKey, zone.accountId, o.emails);
				await deps.cf.warpInclude(keys.cfKey, zone.accountId, [`${ip}/32`]);
				return `${ip} through the tunnel · WARP for ${o.emails.length} ${o.emails.length === 1 ? 'person' : 'people'} · WARP carries only server addresses`;
			});
		} else this.skip(job, 'private-access', 'no tunnel');

		const token = c.token;
		if (!token) {
			for (const k of ['github', 'identity', 'known-hosts']) this.skip(job, k, 'no first-boot file');
			await this.portsStep(job, c);
			await this.readyStep(job, o, c);
			return;
		}
		const apiHost = o.domains.find((h) => /^api[.-]/.test(h)) ?? null;
		await this.step(job, 'github', async () => {
			const r = await deps.helper<{ environmentMade: boolean; set: string[] }>('/github/environment', {
				repository: o.repository,
				environment: o.target,
				variables: { SERVER_SSH_HOST: c.sshHost, ...(apiHost ? { API_HOST: apiHost } : {}) },
				secrets: { CF_ACCESS_CLIENT_ID: token.clientId, CF_ACCESS_CLIENT_SECRET: token.clientSecret },
				deployKeyOf: { project: o.projectId, environment: o.d.environment },
			});
			return `${o.repository} · environment ${o.target}${r.environmentMade ? ' (made)' : ''} · set ${r.set.join(', ')}`;
		});
		await this.identityStep(job, o, c);
		await this.step(job, 'known-hosts', async () => {
			const { line } = await deps.helper<{ line: string }>('/server/known-hosts', {
				host: c.sshHost,
				tokenId: token.clientId,
				tokenSecret: token.clientSecret,
			});
			await deps.helper('/github/environment', {
				repository: o.repository,
				environment: o.target,
				variables: { SERVER_SSH_KNOWN_HOSTS: line },
			});
			return `${line.split(' ').slice(0, 2).join(' ')} · saved as SERVER_SSH_KNOWN_HOSTS`;
		});
		await this.portsStep(job, c);
		await this.readyStep(job, o, c);
	}

	/** Hosts outside this repository's Cloudflare zones whose domain is delegated to DigitalOcean DNS (C15). */
	private async doHome(o: Pick<CreateInput, 'domains' | 'keys'>): Promise<Map<string, string>> {
		const outside = o.domains.filter((h) => !zoneFor(h, o.keys.zones));
		const found = new Map<string, string>();
		if (!outside.length) return found;
		const domains = await this.deps.do.domains(o.keys.doKey);
		for (const host of outside) {
			const domain = domains
				.filter((d) => host === d || host.endsWith(`.${d}`))
				.sort((a, b) => b.length - a.length)[0];
			if (!domain) continue;
			const ns = await this.deps.nameservers(domain);
			if (ns.length && ns.every((n) => /\.digitalocean\.com\.?$/i.test(n))) found.set(host, domain);
		}
		return found;
	}

	/**
	 * The server's agent's own Access service token, named for exactly this server (agentTokenName: project, environment
	 * and droplet), so no other environment's, server's or project's token is ever touched. In order: the new token is
	 * made; it is saved in its environment's Infisical at /servers/<server> as AGENT_ACCESS_CLIENT_ID and _SECRET (never
	 * shown; the deploy hands them to the agent), and taken back if that fails, leaving the old one working; the agents'
	 * Access application lets it in (made when missing, its AUD tag saved in saha-textile-tools · /tools as
	 * CONSOLE_ACCESS_AGENT_AUD) and drops this same server's older tokens; only then are those deleted. Each token made
	 * or deleted, and each change to the application, has its own audit line. Skipped while the console has no public
	 * address.
	 */
	private async agentAccess(
		job: DropletJob,
		o: {
			cfKey: string;
			accountId: string;
			projectId: string;
			environment: string;
			target: string;
			server: string;
			left: LeftItem[];
		},
	): Promise<void> {
		const { cf, agents, layout } = this.deps;
		const host = agents?.host() ?? null;
		if (!agents || !host) {
			this.skip(
				job,
				'agent-access',
				'the console has no public address yet, so a server agent has nowhere to send',
			);
			return;
		}
		if (!layout) {
			this.skip(job, 'agent-access', 'the console cannot save in Infisical /servers here');
			return;
		}
		await this.step(job, 'agent-access', async () => {
			const name = agentTokenName(o.projectId, o.environment, job.name);
			const old = await cf.serviceTokensNamed(o.cfKey, o.accountId, name);
			const t = await cf.serviceToken(o.cfKey, o.accountId, name);
			this.store.audit(o.projectId, 'agent-token-made', `${name} (${t.id})`);
			try {
				await layout.names(o.target, o.server, {
					AGENT_ACCESS_CLIENT_ID: t.clientId,
					AGENT_ACCESS_CLIENT_SECRET: t.clientSecret,
				});
			} catch (err) {
				await cf.deleteServiceToken(o.cfKey, o.accountId, t.id);
				this.store.audit(
					o.projectId,
					'agent-token-deleted',
					`${name} (${t.id}): not saved in Infisical, so taken back`,
				);
				throw err;
			}
			const app = (await cf.agentsApp(o.cfKey, o.accountId, { host, add: t.id, drop: old })) as AgentsApp;
			this.store.audit(
				o.projectId,
				'agents-access-changed',
				`${AGENTS_APP}${app.made ? ' made' : ''}: ${name} (${t.id}) let in${old.length ? `, ${old.join(', ')} dropped` : ''}`,
			);
			for (const id of old) {
				await cf.deleteServiceToken(o.cfKey, o.accountId, id);
				this.store.audit(o.projectId, 'agent-token-deleted', `${name} (${id}): replaced by ${t.id}`);
			}
			const saved = await agents.saveAud(app.aud);
			if (!saved)
				o.left.push({
					text: `Save the agents' Access application's AUD tag ${app.aud} in Infisical saha-textile-tools · /tools as CONSOLE_ACCESS_AGENT_AUD, then run Deploy tools, so the console lets its agents in.`,
					blocking: false,
				});
			else if (app.made)
				o.left.push({
					text: 'Run Deploy tools once, so the console on its server checks the agents’ new Access application.',
					blocking: false,
				});
			if (app.others.length)
				o.left.push({
					text: `Cloudflare holds more than one Access application for ${host}/${AGENTS_PATH}: the console used the oldest. Delete ${app.others.join(', ')} in Zero Trust › Access › Applications.`,
					blocking: false,
				});
			return `${name}: saved as AGENT_ACCESS_CLIENT_ID and AGENT_ACCESS_CLIENT_SECRET in /servers/${o.server} · ${app.made ? 'the agents’ Access application made' : 'added to the agents’ Access application'}${saved ? ' · its AUD tag saved in /tools' : ''}`;
		});
	}

	/**
	 * A destroyed server's own agent token (agentTokenName): dropped from the agents' Access application, then deleted,
	 * each with its audit line. Only that server's: no other environment's, server's or project's token is touched.
	 */
	private async dropAgentTokens(
		cfKey: string,
		accountId: string,
		projectId: string,
		environment: string,
		droplet: string,
	): Promise<string> {
		const name = agentTokenName(projectId, environment, droplet);
		const ids = await this.deps.cf.serviceTokensNamed(cfKey, accountId, name);
		if (!ids.length) return '';
		const host = this.deps.agents?.host() ?? null;
		const app = host ? await this.deps.cf.agentsApp(cfKey, accountId, { host, add: null, drop: ids }) : null;
		if (app)
			this.store.audit(projectId, 'agents-access-changed', `${AGENTS_APP}: ${name} (${ids.join(', ')}) dropped`);
		for (const id of ids) {
			await this.deps.cf.deleteServiceToken(cfKey, accountId, id);
			this.store.audit(projectId, 'agent-token-deleted', `${name} (${id}): its server was destroyed`);
		}
		return ` · its agent's token deleted${app ? ' and dropped from the agents’ Access application' : ''}`;
	}

	/**
	 * INFISICAL_IDENTITY_ID from the name list, and the GitHub environment's rules: its branch and
	 * release-tag rules are added when missing; a missing required reviewer refuses to finish (C5).
	 */
	private async identityStep(
		job: DropletJob,
		o: Pick<CreateInput, 'repository' | 'target' | 'place' | 'branch'>,
		c: Pick<Carry, 'left'>,
	): Promise<void> {
		const { deps } = this;
		await this.step(job, 'identity', async () => {
			const said: string[] = [];
			const id = o.place
				? (await deps.helper<{ identityId: string | null }>('/server/deploy-identity', o.place)).identityId
				: null;
			if (id) {
				await deps.helper('/github/environment', {
					repository: o.repository,
					environment: o.target,
					variables: { INFISICAL_IDENTITY_ID: id },
				});
				said.push('INFISICAL_IDENTITY_ID set from the name list');
			} else
				c.left.push({
					text: `${o.target} has no deploy identity in docker/infisical/variable-names.json yet, so INFISICAL_IDENTITY_ID is not set: the deploy cannot sign in to Infisical.`,
					blocking: true,
				});
			const rules = await deps.helper<{ reviewers: number; set: string[] }>('/github/environment-rules', {
				repository: o.repository,
				environment: o.target,
				branch: o.branch,
			});
			said.push(
				rules.set.length
					? `added ${rules.set.join(', ')}`
					: `branch ${o.branch} and tags ${o.target}-* allowed`,
			);
			if (rules.reviewers) said.push(`${rules.reviewers} required reviewer${rules.reviewers === 1 ? '' : 's'}`);
			else
				c.left.push({
					text: `GitHub’s ${o.target} environment has no required reviewer, so a deploy would go out without your approval. Add yourself under the repository’s Settings › Environments › ${o.target} › Required reviewers, then press Finish setup.`,
					blocking: true,
				});
			return said.join(' · ');
		});
	}

	/** The public address from outside: 21, 22, 80, 27017, 6379 and 7700 must not answer (C16). */
	private async portsStep(job: DropletJob, c: Pick<Carry, 'left'>): Promise<void> {
		const ip = job.ipv4;
		if (!ip) {
			this.skip(job, 'ports', 'no public address');
			return;
		}
		await this.step(job, 'ports', async () => {
			const open: string[] = [];
			for (const [port, what] of CLOSED_PORTS)
				if (await this.deps.probe(ip, port)) open.push(`${port} (${what})`);
			if (open.length)
				c.left.push({
					text: `${ip} answers from outside on ${open.join(', ')}: close ${open.length === 1 ? 'it' : 'them'} before the first deploy (Networking › Firewalls).`,
					blocking: true,
				});
			return open.length
				? `open from outside: ${open.join(', ')}`
				: `${CLOSED_PORTS.map(([p]) => p).join(', ')}: all closed from outside`;
		});
	}

	/** The ready card: what is left for the owner; anything blocking means the job did not finish. */
	private async readyStep(job: DropletJob, o: Pick<CreateInput, 'target'>, c: Pick<Carry, 'left'>): Promise<void> {
		const left: LeftItem[] = [
			...c.left,
			...(job.kind === 'create'
				? [
						{
							text: 'After the first deploy, make the first administrator over SSH (docker/production/README.md, “The first administrator”).',
							blocking: false,
						},
						{
							text: 'Install the Cloudflare One client (WARP) once on each device you sign in from.',
							blocking: false,
						},
					]
				: []),
		];
		job.left = left;
		await this.step(job, 'ready', async () => {
			const blocking = left.filter((x) => x.blocking);
			if (blocking.length)
				throw new Stop(
					`Not finished: ${blocking.length} ${blocking.length === 1 ? 'thing' : 'things'} left before ${o.target} can deploy. Fix ${blocking.length === 1 ? 'it' : 'them'}, then Finish setup.`,
				);
			// A create always leaves its two owner steps; Finish setup leaves none that do not block.
			return left.length ? `${left.length} small things left for you` : 'nothing left';
		});
	}

	// ---------------------------------------------------------------- reachable through Cloudflare

	/** The server environment, its keys, zone and Cloudflare hosts, for the reachable card. */
	private async reachContext(projectId: string, repoId: string, envName: string) {
		const { project, repo } = this.projects.repository(projectId, repoId);
		const env = repo.environments.find((e) => e.name === envName);
		if (!env || env.cloudId === null) throw new BadRequestException(`${envName} does not run on a server.`);
		const keys = await this.keys(project, repo, env.cloudId);
		const webHosts = env.domains.filter((h) => zoneFor(h, keys.zones));
		const zoneName = zoneFor(webHosts[0] ?? '', keys.zones);
		const zone = zoneName ? await this.deps.cf.zone(keys.cfKey, zoneName) : null;
		return { env, keys, webHosts, zone, name: `${projectId}-${env.name}` };
	}

	/**
	 * Reachable through Cloudflare (Release Path brief F15, C8): the API's /health/live through
	 * Cloudflare, each host's record pointing at this server and proxied, the Full (strict) rule,
	 * origin pulls on each host, and the firewall letting in Cloudflare's current ranges.
	 */
	async reachable(projectId: string, repoId: string, envName: string): Promise<Reachable> {
		const { deps } = this;
		const { env, keys, webHosts, zone, name } = await this.reachContext(projectId, repoId, envName);
		const checks: ReachCheck[] = [];
		const add = (key: string, label: string, ok: boolean | null, detail: string, fix: ReachCheck['fix'] = null) =>
			checks.push({ key, label, ok, detail, fix });
		const api = env.domains.find((h) => /^api[.-]/.test(h)) ?? env.domains[0];
		if (api) {
			const status = await deps.health(`https://${api}/health/live`);
			add(
				'health',
				`Health through Cloudflare: ${api}/health/live`,
				status === 200,
				status ? `answered ${status}` : 'no answer',
			);
		}
		const server = (await deps.do.dropletsTagged(keys.doKey, projectId)).find((d) => d.name === name) ?? null;
		if (!server) add('server', `The server ${name}`, false, 'no droplet by that name');
		if (zone) {
			for (const host of webHosts) {
				const recs = await deps.cf.recordsOf(keys.cfKey, zone.id, host).catch(() => null);
				const good = !!recs?.some((r) => r.proxied && (!server?.ipv4 || r.content === server.ipv4));
				add(
					`dns:${host}`,
					`DNS: ${host} → this server, proxied`,
					recs === null ? null : good,
					recs === null
						? 'Cloudflare did not answer'
						: recs.length
							? recs
									.map((r) => `${r.type} ${r.content}${r.proxied ? ' proxied' : ' DNS only'}`)
									.join(' · ')
							: 'no record',
				);
			}
			const rule = await deps.cf.sslRuleOn(keys.cfKey, zone.id, `${name} SSL`).catch(() => null);
			add(
				'ssl',
				`SSL rule for ${env.label} hosts: Full (strict)`,
				rule,
				rule ? 'on' : rule === null ? 'Cloudflare did not answer' : 'missing',
			);
			const off = await deps.cf.originPullsOff(keys.cfKey, zone.id, webHosts).catch(() => null);
			add(
				'origin-pulls',
				`Origin pulls certificate on ${webHosts.join(', ')}`,
				off === null ? null : off.length === 0,
				off === null ? 'Cloudflare did not answer' : off.length ? `missing on ${off.join(', ')}` : 'on',
				off?.length ? 'origin-pulls' : null,
			);
		}
		const sources = await deps.do.firewall443(keys.doKey, name).catch(() => null);
		const ranges = await deps.ranges().catch(() => [] as string[]);
		const open = !!sources?.some((a) => a === '0.0.0.0/0');
		const missing = sources && !open ? ranges.filter((r) => !sources.includes(r.trim())) : [];
		add(
			'firewall',
			"Firewall: 443 from Cloudflare's current ranges",
			sources === null ? false : missing.length === 0,
			sources === null
				? `no Cloud Firewall named ${name}`
				: open
					? '443 open to everyone'
					: missing.length
						? `Cloudflare added ${missing.length} range${missing.length === 1 ? '' : 's'} the firewall lacks: ${missing.join(', ')}`
						: `all ${ranges.length} ranges`,
		);
		return { environment: env.name, checks };
	}

	/** The one-click repair the reachable card offers: origin pulls on again for every host. */
	async fixReachable(projectId: string, repoId: string, envName: string, fix: 'origin-pulls'): Promise<Reachable> {
		const { keys, webHosts, zone, name } = await this.reachContext(projectId, repoId, envName);
		if (fix === 'origin-pulls') {
			if (!zone || !webHosts.length) throw new BadRequestException('No hosts in a Cloudflare zone.');
			const cert = await this.deps.cf.originPullsCert(keys.cfKey, zone.id);
			if (!cert)
				throw new BadRequestException(
					'No origin-pulls certificate on the zone: Finish setup or create the server again.',
				);
			await this.deps.cf.setOriginPulls(keys.cfKey, zone.id, webHosts, cert, true);
			this.store.audit(projectId, 'origin-pulls-on', `${name}: ${webHosts.join(', ')} on again with the PIN`);
		}
		return this.reachable(projectId, repoId, envName);
	}

	// ---------------------------------------------------------------- deploy tokens

	/**
	 * Each server environment's deploy token and its end date (the Access service token deploy.yml
	 * signs in with), read from Cloudflare; an environment Cloudflare cannot answer for is left out.
	 */
	async deployTokens(projectId: string): Promise<DeployToken[]> {
		const project = this.projects.project(projectId);
		const out: DeployToken[] = [];
		for (const repo of project.repositories) {
			const slot = repo.cloud.find((c) => c.vendor === 'digitalocean');
			if (!slot || !repo.edge.some((e) => e.vendor === 'cloudflare')) continue;
			const keys = await this.keys(project, repo, slot.id).catch(() => null);
			if (!keys) continue;
			for (const env of repo.environments.filter((e) => e.cloudId === slot.id)) {
				const zoneName = zoneFor(env.domains[0] ?? '', keys.zones) ?? keys.zones[0];
				if (!zoneName) continue;
				const name = `${projectId}-${env.name}`;
				const token = await this.deps.cf
					.zone(keys.cfKey, zoneName)
					.then((z) => this.deps.cf.serviceTokenOf(keys.cfKey, z.accountId, `${name} deploy`))
					.catch(() => null);
				if (token) out.push({ repositoryId: repo.id, environment: env.name, name, expiresAt: token.expiresAt });
			}
		}
		return out;
	}

	// ---------------------------------------------------------------- finish setup and renew token

	/**
	 * Finish setup (brief F3, C5) or Renew token (brief F6, C6) for a server that exists: a new secret
	 * for its deploy token, then the GitHub secrets; Finish setup also redoes the GitHub variables, the
	 * identity and approval check and the host key, and ends on the ready card. Nothing else changes.
	 */
	async startFix(
		projectId: string,
		repoId: string,
		slotId: string,
		input: { environment: string; kind: 'finish' | 'renew' },
	): Promise<DropletJob> {
		const { project, repo } = this.projects.repository(projectId, repoId);
		const env = repo.environments.find((e) => e.name === input.environment);
		if (!env || env.cloudId !== slotId)
			throw new BadRequestException(`${input.environment} is not an environment on this DigitalOcean account.`);
		const target = serverTargetOf(env.name);
		if (!target) throw new BadRequestException(`${env.label} has no GitHub environment for deploy.yml.`);
		const keys = await this.keys(project, repo, slotId);
		const name = `${projectId}-${env.name}`;
		const server = (await this.deps.do.dropletsTagged(keys.doKey, projectId)).find((d) => d.name === name);
		if (!server) throw new BadRequestException(`No server named ${name}: create it first.`);
		const going = this.going(projectId, input.kind, name);
		if (going) return going;
		this.store.audit(
			projectId,
			`server-${input.kind}`,
			`${name}: ${input.kind === 'finish' ? 'finish setup' : 'renew token'} started with the PIN`,
		);
		const job = this.newJob(
			projectId,
			repoId,
			input.kind,
			env.name,
			name,
			input.kind === 'finish' ? FINISH_STEPS : RENEW_STEPS,
		);
		job.dropletId = server.id;
		job.ipv4 = server.ipv4;
		const source = secretsSourceOf(repo, env.name);
		void this.runFix(job, {
			kind: input.kind,
			domains: env.domains,
			keys,
			projectId,
			repository: repo.sourceCode.repository,
			target,
			place: source.kind === 'infisical' ? source.place : null,
			branch: env.branch || SERVER_TARGETS[target].branch,
			environment: env.name,
		});
		return this.view(job);
	}

	private async runFix(
		job: DropletJob,
		o: Pick<CreateInput, 'domains' | 'keys' | 'projectId' | 'repository' | 'target' | 'place' | 'branch'> & {
			kind: 'finish' | 'renew';
			environment: string;
		},
	): Promise<void> {
		const { deps } = this;
		const { keys } = o;
		const left: LeftItem[] = [];
		try {
			const zoneName = zoneFor(o.domains[0] ?? '', keys.zones) ?? keys.zones[0];
			if (!zoneName) throw new Stop('The repository names no Cloudflare zone.');
			const zone = await deps.cf.zone(keys.cfKey, zoneName);
			const sshHost = sshHostOf(o.environment, zone.name);
			job.sshHost = sshHost;
			let token: { clientId: string; clientSecret: string } | null = null;
			// The new secret is saved in GitHub through the Mac helper. That path is checked before Cloudflare rotates, and
			// the save is tried three times, so a rotated secret is never left unsaved without saying so (review R5 F1).
			const save = (body: Record<string, unknown>) =>
				deps.helper<{ environmentMade: boolean; set: string[] }>('/github/environment', {
					repository: o.repository,
					environment: o.target,
					...body,
				});
			await this.step(job, 'token', async () => {
				await save({}).catch((err: unknown) => {
					throw new Stop(
						`Nothing was rotated: GitHub cannot be reached through the Mac helper (${this.reason(err)}).`,
					);
				});
				const found = await deps.cf.serviceTokenOf(keys.cfKey, zone.accountId, `${job.name} deploy`);
				if (!found)
					throw new Stop(
						`${job.name} has no deploy token: create the server again, or make one on Cloudflare.`,
					);
				token = await deps.cf.rotateServiceToken(keys.cfKey, zone.accountId, found.id);
				return `${job.name} deploy: a new secret, same client id${found.expiresAt ? ` · ends ${india(found.expiresAt).slice(0, 10)}` : ''}`;
			});
			const t = token as unknown as { clientId: string; clientSecret: string };
			const apiHost = o.domains.find((h) => /^api[.-]/.test(h)) ?? null;
			await this.step(job, 'github', async () => {
				const body = {
					...(o.kind === 'finish'
						? {
								variables: { SERVER_SSH_HOST: sshHost, ...(apiHost ? { API_HOST: apiHost } : {}) },
								deployKeyOf: { project: o.projectId, environment: o.environment },
							}
						: {}),
					secrets: { CF_ACCESS_CLIENT_ID: t.clientId, CF_ACCESS_CLIENT_SECRET: t.clientSecret },
				};
				const r = await this.tries(3, () => save(body)).catch((err: unknown) => {
					throw new Stop(
						`Cloudflare made a new secret for ${job.name} deploy, but GitHub did not save it (${this.reason(err)}). Deploys over SSH stop until Renew token runs again from the Mac.`,
					);
				});
				return `${o.repository} · environment ${o.target} · set ${r.set.join(', ')}`;
			});
			if (o.kind === 'finish') {
				await this.identityStep(job, o, { left });
				await this.step(job, 'known-hosts', async () => {
					const { line } = await deps.helper<{ line: string }>('/server/known-hosts', {
						host: sshHost,
						tokenId: t.clientId,
						tokenSecret: t.clientSecret,
					});
					await deps.helper('/github/environment', {
						repository: o.repository,
						environment: o.target,
						variables: { SERVER_SSH_KNOWN_HOSTS: line },
					});
					return `${line.split(' ').slice(0, 2).join(' ')} · saved as SERVER_SSH_KNOWN_HOSTS`;
				});
				await this.readyStep(job, o, { left });
			}
			this.finish(job, null);
			this.store.audit(
				o.projectId,
				`server-${o.kind}-done`,
				`${job.name}: ${o.kind === 'finish' ? 'set up' : 'token renewed'}`,
			);
		} catch (err) {
			const message = this.reason(err);
			this.finish(job, message);
			this.store.audit(o.projectId, `server-${o.kind}-failed`, `${job.name}: ${message}`);
		}
	}

	// ---------------------------------------------------------------- destroy

	private async runDestroy(
		job: DropletJob,
		target: { id: number; name: string; ipv4: string | null },
		envName: string,
		domains: string[],
		keys: Keys,
		projectId: string,
		repoId: string,
	): Promise<void> {
		const { deps } = this;
		const zoneName = zoneFor(domains[0] ?? '', keys.zones) ?? keys.zones[0];
		const webHosts = domains.filter((h) => zoneFor(h, keys.zones));
		try {
			const zone = zoneName ? await deps.cf.zone(keys.cfKey, zoneName) : null;
			await this.step(job, 'dns', async () => {
				if (!target.ipv4) return 'the droplet has no address, so no records point at it';
				let removed = 0;
				for (const host of webHosts) {
					// webHosts are the hosts inside a zone.
					const z = await deps.cf.zone(keys.cfKey, zoneFor(host, keys.zones) as string);
					removed += await deps.cf.unpointHost(keys.cfKey, z.id, host, target.ipv4);
				}
				return `${removed} record${removed === 1 ? '' : 's'} that pointed at ${target.ipv4} removed`;
			});
			await this.step(job, 'origin-pulls', async () => {
				if (!zone || !webHosts.length) return 'no hosts';
				await deps.cf.setOriginPulls(keys.cfKey, zone.id, webHosts, null, false);
				return `${webHosts.join(', ')}: off`;
			});
			await this.step(job, 'firewall', async () => {
				const ids = await deps.do.firewallsNamed(keys.doKey, target.name);
				for (const id of ids) await deps.do.deleteFirewall(keys.doKey, id);
				return ids.length ? `${target.name} deleted` : 'none by that name';
			});
			await this.step(job, 'droplet', async () => {
				await deps.do.deleteDroplet(keys.doKey, target.id);
				// Its environment tag goes with it (owner, 23 Nov).
				this.projects.setEnvTag(projectId, repoId, `do:droplet:${target.id}`, null);
				return `DELETE /v2/droplets/${target.id} · billing stops`;
			});
			await this.step(job, 'access', async () => {
				if (!zone || !envName) return 'no zone';
				const host = sshHostOf(envName, zone.name);
				const app = await deps.cf.accessAppFor(keys.cfKey, zone.accountId, host);
				if (app) await deps.cf.deleteAccessApp(keys.cfKey, zone.accountId, app.id);
				const tokens = [
					...(await deps.cf.serviceTokensNamed(keys.cfKey, zone.accountId, `${target.name} deploy`)),
					...(await deps.cf.serviceTokensNamed(keys.cfKey, zone.accountId, `${target.name} observer`)),
				];
				for (const t of tokens) await deps.cf.deleteServiceToken(keys.cfKey, zone.accountId, t);
				const agent = await this.dropAgentTokens(keys.cfKey, zone.accountId, projectId, envName, target.name);
				return `${app ? 'application' : 'no application'} · ${tokens.length} token${tokens.length === 1 ? '' : 's'}${agent}`;
			});
			await this.step(job, 'tunnel', async () => {
				if (!zone) return 'no Cloudflare zone, so no tunnel';
				const t = await deps.cf.tunnelNamed(keys.cfKey, zone.accountId, target.name);
				if (!t) return 'none by that name';
				if (envName) await deps.cf.unpointTunnel(keys.cfKey, zone.id, sshHostOf(envName, zone.name), t.id);
				await deps.cf.deletePrivateRoutes(keys.cfKey, zone.accountId, t.id);
				await deps.cf.deleteTunnel(keys.cfKey, zone.accountId, t.id);
				return `${target.name} and its SSH host name deleted`;
			});
			this.finish(job, null);
			this.store.audit(projectId, 'droplet-destroyed', `${target.name} (${target.id}) destroyed`);
		} catch (err) {
			const message = this.reason(err);
			this.finish(job, message);
			this.store.audit(projectId, 'droplet-destroy-failed', `${target.name}: ${message}`);
		}
	}

	// ---------------------------------------------------------------- steps

	/**
	 * The same job still at work on this server, if any: asked for again, it is the one that runs. Two at once would
	 * make two servers, or leave GitHub with the token the other one has just replaced.
	 */
	private going(projectId: string, kind: DropletJob['kind'], name: string): DropletJob | null {
		for (const job of this.jobs.values())
			if (job.projectId === projectId && job.kind === kind && job.name === name && job.state === 'running')
				return this.view(job);
		return null;
	}

	/** What making a server saves before it starts: who may sign in over SSH, and its audit line. */
	private startedWith(projectId: string, sshEmails: string[], words: string): void {
		this.store.step(() => {
			this.projects.setSshEmails(projectId, sshEmails);
			this.store.audit(projectId, 'droplet-create', words);
		});
	}

	private newJob(
		projectId: string,
		repoId: string,
		kind: DropletJob['kind'],
		environment: string,
		name: string,
		steps: readonly (readonly [string, string])[],
	) {
		const job = {
			id: `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`,
			kind,
			environment,
			name,
			state: 'running' as const,
			startedAt: new Date().toISOString(),
			finishedAt: null,
			steps: steps.map(([key, label]): DropletJobStep => ({ key, label, detail: '', state: 'queued', ms: null })),
			dropletId: null,
			ipv4: null,
			ipv6: null,
			privateIp: null,
			sshHost: null,
			monthly: 0,
			hourly: 0,
			error: null,
			left: [] as LeftItem[],
			layoutServer: null as string | null,
			projectId,
			repoId,
		};
		this.jobs.set(job.id, job);
		return job as DropletJob & { projectId: string; repoId: string };
	}

	private async step(job: DropletJob, key: string, work: () => Promise<string>): Promise<void> {
		const s = job.steps.find((x) => x.key === key);
		if (!s) return;
		s.state = 'running';
		const t = Date.now();
		try {
			s.detail = await work();
			s.state = 'done';
		} catch (err) {
			s.state = 'failed';
			s.detail = this.reason(err);
			throw new Stop(s.detail);
		} finally {
			s.ms = Date.now() - t;
		}
	}

	private skip(job: DropletJob, key: string, why: string): void {
		const s = job.steps.find((x) => x.key === key);
		if (s) Object.assign(s, { state: 'skipped', detail: why, ms: 0 });
	}

	private finish(job: DropletJob, error: string | null): void {
		job.state = error ? 'failed' : 'done';
		job.error = error;
		job.finishedAt = new Date().toISOString();
		for (const s of job.steps) if (s.state === 'queued' && !error) s.state = 'skipped';
	}

	/**
	 * `work`, tried up to `times` times, two seconds apart; the last refusal is thrown. Anything but a count above
	 * one tries once, so the loop always ends (a count that is not a number once kept it waiting forever).
	 */
	private async tries<T>(times: number, work: () => Promise<T>): Promise<T> {
		for (let left = times - 1; ; left--) {
			try {
				return await work();
			} catch (err) {
				if (!(left > 0)) throw err;
				await this.deps.sleep(2_000);
			}
		}
	}

	private reason(err: unknown): string {
		if (err instanceof Stop || err instanceof VendorError) return err.message;
		if (err instanceof Error && 'status' in err) return err.message;
		return `Unexpected: ${err instanceof Error ? err.message : String(err)}`;
	}

	private view(j: DropletJob & { projectId?: string; repoId?: string }): DropletJob {
		const { projectId: _p, repoId: _r, ...rest } = j;
		return { ...rest, steps: rest.steps.map((s) => ({ ...s })) };
	}
}
