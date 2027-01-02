import { randomUUID } from 'node:crypto';

import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
	type LayoutCopy,
	type LayoutDone,
	type LayoutFile,
	type LayoutKept,
	type LayoutMove,
	type LayoutMoveRun,
	type LayoutPlanAnswer,
	type LayoutSave,
	type LayoutScheduled,
	type LayoutServerFacts,
	type LayoutServerKeys,
	type LayoutServerKeysAnswer,
	type LayoutStop,
	type LayoutView,
	MOVE_WATCH_MINUTES,
	type Project,
	type ServerTarget,
	SERVER_TARGETS,
	type VendorAnswer,
	layoutPlanAnswerSchema,
	layoutServerKeysAnswerSchema,
	serverTargetOf,
} from '@saha-textile/release-console-contracts';

import {
	type AllowanceStep,
	type DnsMove,
	type EdgeDroplet,
	type WantedFirewall,
	addAllowances,
	allowanceSteps,
	liveEdges,
	settleDns,
	settleFirewalls,
} from './layout-edges.js';
import { type AgentFacts, agentFacts, peak, quietestHour } from './layout-facts.js';
import {
	type LayoutHttp,
	cancelRun,
	deployedWith,
	fileAt,
	live,
	liveRelease,
	moveRuns,
	partImages,
	savedAt,
	startDeploy,
} from './layout-github.js';
import { versionWords } from './layout-facts.js';
import { LayoutPlanner } from './layout-planner.js';
import { envKey, movesNow, watchOf } from './move-watch-store.js';
import { AgentRegistry } from '../agents/agent-registry.js';
import { commitFiles } from '../code/code-writes.js';
import { LockService } from '../lock/lock.service.js';
import { india } from '../products/kit.js';
import { ProjectsService } from '../projects/projects.service.js';
import { HelperError } from '../runner/runner-client.js';
import { ConsoleStore } from '../store/console-store.js';
import { readAll } from '../vendors/digitalocean.adapter.js';
import { VendorError, arr, num, rec, str } from '../vendors/http.js';

/** Why an environment's layout cannot be read, in words the screen shows. */
export class NotReady extends Error {}

const DAY = 86_400_000;
const WEEK_MINUTES = 7 * 24 * 60;
/** How long one reading of the servers is reused while the owner rearranges parts. */
const FACTS_MS = 60_000;
/** A move waiting for its hour (Redis's quietest hour), kept in the console's run table. */
const SCHEDULED = 'layout-move';
/** A saved layout's firewall and DNS changes, waiting for its deploy to finish on every server. */
const FOLLOW_UP = 'layout-follow-up';
/** A saved layout not deployed within this long is let go; what Save added stays. */
const FOLLOW_UP_DAYS = 30;

export interface Context {
	project: Project;
	repository: string;
	envName: string;
	label: string;
	target: ServerTarget;
	branch: string;
	key: string;
	doKey: string | null;
	/** The write keys for the edges (DigitalOcean's full-access key, Cloudflare's), the zones and the names. */
	doChange: string | null;
	cfChange: string | null;
	zones: string[];
	domains: string[];
}
/** An environment's committed layout and its servers' public addresses (LayoutsService.reading). */
export interface LayoutReading {
	context: Context;
	source: 'file' | 'default';
	layout: LayoutFile | null;
	problems: string[];
	/** Each layout server's droplet public address, or null without one. */
	addresses: Record<string, string | null>;
}
interface Gathered {
	at: number;
	text: string | null;
	live: { release: string; at: string } | null;
	previousText: string | null;
	moves: LayoutMoveRun[];
	images: Record<string, string>;
	droplets: ({ name: string; privateIp: string | null } & EdgeDroplet)[];
	agents: Map<string, AgentFacts>;
	facts: Record<string, unknown>;
	quiet: { label: string; at: string } | null;
	/** Each data part's size in GB on the server that runs it now (its agent's Docker volumes). */
	dataGb: Record<string, number>;
	/** Whether the shop and checkout answer, from the agents' containers; null when no agent sends. */
	shop: { shop: boolean; checkout: boolean } | null;
	/** When the branch's layout file was last saved (its newest commit), or null. */
	saved: string | null;
}
interface ScheduledRow {
	id: string;
	json: string;
}
/** What a saved layout still has to do once its deploy has finished everywhere. */
interface FollowUp {
	project: string;
	repo: string;
	env: string;
	savedAt: string;
	text: string;
	/** Each server's firewall plan; its request body is made when it is applied, with Cloudflare's ranges then. */
	firewall: LayoutPlanAnswer['firewall'];
	dns: DnsMove[];
}
/** A follow-up's outcome, for the push to devices (PushEvents, through LayoutSettle). */
export interface FollowedUp {
	id: string;
	state: 'settled' | 'failed';
	project: string;
	label: string;
	words: string;
	url: string;
}
interface ScheduledMove {
	project: string;
	repo: string;
	env: string;
	part: LayoutCopy['part'];
	to: string;
	at: string;
}

/** "a", "a and b", "a, b and c". */
const list = (words: string[]) =>
	words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/**
 * The saved layout's accepted warnings for the audit line (brief A10: who, when, why, and the warning's exact
 * words), in the deploy log's words: ` · accepted copies-one: “…”, accepted by owner on 2026-12-07: <reason>`.
 */
export const acceptedWords = (accepted: LayoutFile['accepted']): string =>
	(accepted ?? [])
		.map((a) => ` · accepted ${a.check}: “${a.warning}”, accepted by ${a.by} on ${a.date}: ${a.reason}`)
		.join('');

/** A droplet's private address (DigitalOcean's VPC) or its public one, or none. */
function ipOf(d: unknown, type: 'private' | 'public'): string | null {
	const net = arr(rec(rec(d)['networks'])['v4'])
		.map(rec)
		.find((n) => n['type'] === type);
	return net ? str(net['ip_address']) || null : null;
}

/**
 * Run › Layout (layouts brief 5NGCqfNLH7MksmZhHbceXP, approved 7 Dec 2026). Reads an environment's layout from its
 * branch, its live release and the move runs from GitHub, each server's droplet from DigitalOcean and figures from
 * its agent, and plans it in this process with the deploy's own code (LayoutPlanner). Saving writes each new
 * server's private address into Infisical /servers/<name>, adds the new Cloud Firewall allowances and opens the
 * layout's pull request; it never deploys (Ship › Live deploy does). Once that deploy has finished on every server,
 * the old allowances go and moved public names point at their new server (followUp). Plan only and Move… start the
 * Deploy workflow's own actions, which wait for the owner's approval there.
 */
@Injectable()
export class LayoutsService implements OnModuleInit, OnModuleDestroy {
	/** GitHub's calls and DigitalOcean's droplet list; tests stand in for them. */
	http: LayoutHttp = live;
	droplets: (key: string) => Promise<unknown[]> = (key) => readAll('/droplets', 'droplets', key);
	/** DigitalOcean's and Cloudflare's writes for the firewall and the names. */
	edges = liveEdges;
	now: () => number = Date.now;
	private readonly gathered = new Map<string, Gathered>();
	private readonly timers = new Map<string, NodeJS.Timeout>();

	constructor(
		private readonly projects: ProjectsService,
		private readonly lock: LockService,
		private readonly store: ConsoleStore,
		private readonly agents: AgentRegistry,
		private readonly planner: LayoutPlanner,
	) {}

	onModuleInit(): void {
		for (const row of this.scheduledRows()) this.arm(row);
	}

	onModuleDestroy(): void {
		for (const timer of this.timers.values()) clearTimeout(timer);
		this.timers.clear();
	}

	/** The repository, environment, deploy target, branch and keys of one environment's layout. */
	async context(p: string, r: string, envName: string): Promise<Context> {
		const { project, repo } = this.projects.repository(p, r);
		const env = repo.environments.find((e) => e.name === envName);
		if (!env) throw new NotReady(`${repo.name} has no environment ${envName}.`);
		if (env.cloudId === null)
			throw new NotReady(`${env.label} runs on this computer, so it has no servers to lay out.`);
		if (repo.sourceCode.vendor !== 'github')
			throw new NotReady('Layouts are read through GitHub today; this repository is on another vendor.');
		const target = serverTargetOf(env.name);
		if (!target)
			throw new NotReady(
				`${env.label} runs on a server, but its name says neither development, staging nor production, so it has no layout file.`,
			);
		const ref = project.keys.find((k) => k.id === repo.sourceCode.keyId);
		const key = ref ? await this.projects.valueOf(ref) : null;
		if (!key)
			throw new NotReady('GitHub is not connected for this repository. Add its key on the Connections screen.');
		const slot = repo.cloud.find((c) => c.id === env.cloudId);
		const refs = project.keys.filter((k) => slot?.keyIds.includes(k.id));
		const doRef = refs.find((k) => k.kind === 'do-read') ?? refs.find((k) => k.kind === 'do-change');
		const doChange = refs.find((k) => k.kind === 'do-change');
		const edge = repo.edge.find((e) => e.vendor === 'cloudflare');
		const cfChange = project.keys.find((k) => edge?.keyIds.includes(k.id) && k.kind === 'cf-change');
		return {
			project,
			repository: repo.sourceCode.repository,
			envName: env.name,
			label: env.label,
			target,
			branch: env.branch || SERVER_TARGETS[target].branch,
			key,
			doKey: doRef ? await this.projects.valueOf(doRef) : null,
			doChange: doChange ? await this.projects.valueOf(doChange) : null,
			cfChange: cfChange ? await this.projects.valueOf(cfChange) : null,
			zones: edge?.zones ?? [],
			domains: env.domains,
		};
	}

	/** Everything the screen shows for one environment. */
	async view(p: string, r: string, envName: string): Promise<VendorAnswer<LayoutView>> {
		try {
			const c = await this.context(p, r, envName);
			const g = await this.gather(c, `${p}/${r}/${envName}`, true);
			const plan = await this.planWith(c, g, null);
			// A move under way is followed closely by the watch (MoveWatch), wherever it was started.
			if (g.moves.some((m) => m.action === 'move' && m.status !== 'completed'))
				movesNow.add(envKey(p, r, envName));
			return { state: 'ok', readAt: new Date(this.now()).toISOString(), data: this.viewOf(c, g, plan, p, r) };
		} catch (err) {
			if (err instanceof NotReady) return { state: 'not-connected', message: err.message };
			if (err instanceof VendorError || err instanceof HelperError)
				return { state: 'error', message: err.message };
			throw err;
		}
	}

	/**
	 * The committed layout (today's one server when the branch has none) with its problems, and each of its servers'
	 * droplet public address, from the same reading as the screen (reused for a minute): Run › Load balancing and Run ›
	 * Servers › Scaling read it. Throws NotReady for an environment that has no layout (this computer's).
	 */
	async reading(p: string, r: string, envName: string): Promise<LayoutReading> {
		const c = await this.context(p, r, envName);
		const g = await this.gather(c, `${p}/${r}/${envName}`, false);
		const plan = layoutPlanAnswerSchema.parse(
			await this.planner.plan({
				environment: c.target,
				text: g.text,
				previous: null,
				facts: g.facts,
				folders: false,
			}),
		);
		const servers = Object.keys(plan.committed?.servers ?? {});
		return {
			context: c,
			source: plan.source,
			layout: plan.committed,
			problems: plan.problems,
			addresses: Object.fromEntries(servers.map((name) => [name, this.dropletOf(c, g, name)?.publicIp ?? null])),
		};
	}

	/** A rearranged layout, planned with the same reading of the servers. */
	async plan(p: string, r: string, envName: string, layout: LayoutFile): Promise<LayoutPlanAnswer> {
		const c = await this.ready(p, r, envName);
		const g = await this.gather(c, `${p}/${r}/${envName}`, false);
		return this.planWith(c, g, layout);
	}

	/**
	 * What Save would change at the edges, read only, for the cloud-change safeguard's table (review R5 F2): the plan of
	 * this layout and each server's tag and Cloud Firewall step, decided by the allowanceSteps Save runs. No steps
	 * without the DigitalOcean full-access key, as Save then changes no firewall.
	 */
	async saveEffects(
		p: string,
		r: string,
		envName: string,
		layout: LayoutFile,
	): Promise<{ answer: LayoutPlanAnswer; steps: AllowanceStep[] | null }> {
		const c = await this.ready(p, r, envName);
		const g = await this.gather(c, `${p}/${r}/${envName}`, false);
		const answer = await this.planWith(c, g, layout);
		if (!answer.plan || !c.doChange) return { answer, steps: null };
		const firewalls = await this.edges.do.firewalls(c.doChange);
		const wanted = await this.bodiesOf(answer.firewall);
		return { answer, steps: allowanceSteps(firewalls, wanted, (name) => this.dropletOf(c, g, name)) };
	}

	/**
	 * Save layout · device check: the plan must not stop and every warning must be accepted in writing; then each new
	 * server's private address goes into Infisical and the layout's pull request opens. It never deploys.
	 */
	async save(
		session: string | undefined,
		p: string,
		r: string,
		envName: string,
		body: LayoutSave,
	): Promise<LayoutDone> {
		const c = await this.ready(p, r, envName);
		const g = await this.gather(c, `${p}/${r}/${envName}`, false);
		const today = india(new Date(this.now()).toISOString()).slice(0, 10);
		const known = (await this.planWith(c, g, null)).committed?.accepted ?? [];
		// Acceptances made here are the owner's, today; the ones already in the file stay as written.
		const layout: LayoutFile = {
			...body.layout,
			accepted: (body.layout.accepted ?? []).map((a) =>
				known.some((k) => k.check === a.check && k.warning === a.warning)
					? a
					: { ...a, by: 'owner', date: today },
			),
		};
		const answer = await this.planWith(c, g, layout);
		if (!answer.layout || !answer.plan) throw new HelperError(answer.problems.join(' '), 409);
		const plan = answer.plan;
		const stop = plan.findings.find((f) => f.level === 'stop');
		if (stop) throw new HelperError(`The plan stops: ${stop.wording}`, 409);
		const open = plan.findings.find((f) => f.level === 'warn' && !f.accepted);
		if (open) throw new HelperError(`Accept or change the layout first: ${open.wording}`, 409);
		this.lock.confirm(session, body.pin, `save the ${c.envName} layout`);
		const saved: string[] = [];
		for (const name of Object.keys(answer.layout.servers)) {
			if (answer.previous?.servers[name]) continue;
			const ip = this.dropletOf(c, g, name)?.privateIp;
			if (!ip) continue;
			await this.planner.saveNames(c.target, name, { PRIVATE_IP: ip });
			saved.push(name);
		}
		const stamp = new Date(this.now()).toISOString().replace(/\D/g, '').slice(0, 14);
		const follow = this.followLater({
			project: p,
			repo: r,
			env: c.envName,
			savedAt: new Date(this.now()).toISOString(),
			text: answer.text,
			firewall: answer.firewall,
			dns: answer.plan.dns,
		});
		const done = await this.vendor(() =>
			commitFiles(c.repository, c.key, {
				pin: body.pin,
				branch: c.branch,
				message: `chore(layout): ${c.target}'s servers and parts`,
				description:
					`Saved in the Release Console's Run › Layout. ${plan.changes.map((x) => x.words).join(' ')}`.trim(),
				changes: [
					{
						path: `docker/production/layouts/${c.target}.yaml`,
						content: Buffer.from(answer.text, 'utf8').toString('base64'),
					},
				],
				newBranch: `layout/${c.target}-${stamp.slice(0, 8)}-${stamp.slice(8)}`,
				pull: true,
			}),
		).catch((err: unknown) => {
			follow.drop();
			throw err;
		});
		this.gathered.delete(`${p}/${r}/${envName}`);
		const edges = await this.addEdges(c, g, answer);
		const servers = Object.keys(answer.layout.servers).length;
		const accepted = acceptedWords(answer.layout.accepted);
		this.store.step(() => {
			follow.only();
			this.store.audit(
				c.project.id,
				'layout-saved',
				`${c.label} · ${servers} servers · ${done.message}${saved.length ? ` · /servers names saved for ${list(saved)}` : ''} · ${edges}${accepted}`,
			);
		});
		return {
			message: `${done.message}${saved.length ? `; the private address of ${list(saved)} saved in Infisical` : ''}; ${edges}.`,
			url: done.url,
		};
	}

	/**
	 * Save's Cloud Firewall step (D3: "applied with your device check"): the new allowances at once, nothing removed.
	 * The follow-up (followLater) removes the old ones and moves public names once the deploy has finished everywhere.
	 */
	private async addEdges(c: Context, g: Gathered, answer: LayoutPlanAnswer): Promise<string> {
		try {
			if (!c.doChange) return 'the Cloud Firewall waits for the DigitalOcean full-access key (Connections)';
			const { added, held } = await addAllowances(
				c.doChange,
				await this.bodiesOf(answer.firewall),
				(name) => this.dropletOf(c, g, name),
				this.edges,
			);
			return [
				added.length ? `Cloud Firewall allowances added for ${list(added)}` : '',
				held.length
					? `the firewall${held.length === 1 ? '' : 's'} of ${list(held)} ${held.length === 1 ? 'is' : 'are'} set once the deploy has finished`
					: '',
			]
				.filter(Boolean)
				.join('; ');
		} catch (err) {
			if (!(err instanceof VendorError || err instanceof HelperError)) throw err;
			return `the Cloud Firewall could not be changed (${err.message}); it is set when the deploy has finished`;
		}
	}

	/**
	 * Writes the layout's follow-up down before its pull request opens: a console that stops in between still does its
	 * part once that layout is deployed, and lets it go after 30 days if it never was. `only` ends the ones an earlier
	 * save of this environment's layout left waiting, once this one is saved; `drop` takes it back when GitHub refused.
	 */
	private followLater(follow: FollowUp): { only: () => void; drop: () => void } {
		const db = this.store.db();
		const id = `${FOLLOW_UP}-${this.now()}-${randomUUID().slice(0, 8)}`;
		db.prepare(
			"INSERT INTO runs (id, kind, started_at, finished_at, status, json) VALUES (?, ?, ?, NULL, 'waiting', ?)",
		).run(id, FOLLOW_UP, follow.savedAt, JSON.stringify(follow));
		const { project, repo, env } = follow;
		return {
			only: () =>
				void db
					.prepare(
						"UPDATE runs SET status = 'superseded', finished_at = ? WHERE kind = ? AND status = 'waiting' AND id <> ? AND json LIKE ?",
					)
					.run(
						new Date(this.now()).toISOString(),
						FOLLOW_UP,
						id,
						`${JSON.stringify({ project, repo, env }).slice(0, -1)},%`,
					),
			drop: () => void db.prepare('DELETE FROM runs WHERE id = ?').run(id),
		};
	}

	/** Each server's Cloud Firewall request body, with Cloudflare's ranges read now. */
	private async bodiesOf(plans: LayoutPlanAnswer['firewall']): Promise<WantedFirewall[]> {
		const ranges = await this.edges.ranges();
		return Promise.all(
			plans.map(async (f) => ({ server: f.server, body: await this.planner.firewallBody(f, ranges) })),
		);
	}

	/** Saved layouts waiting for their deploy. */
	waitingFollowUps(): ScheduledRow[] {
		return this.store
			.db()
			.prepare("SELECT id, json FROM runs WHERE kind = ? AND status = 'waiting' ORDER BY started_at")
			.all(FOLLOW_UP) as unknown as ScheduledRow[];
	}

	/**
	 * One saved layout's follow-up: once a deploy of it has finished on every server, each server's firewall is set to
	 * exactly the layout's rules (the old allowances go) and moved public names point at their new server. Logged in
	 * the activity; null while its deploy has not finished. A layout not deployed within 30 days is let go. `tell` notes
	 * the outcome for the devices in the same step as its end, so that it is told once.
	 */
	async followUp(row: ScheduledRow, tell: (out: FollowedUp) => void = () => undefined): Promise<FollowedUp | null> {
		const f = JSON.parse(row.json) as FollowUp;
		const finish = (state: 'settled' | 'failed' | 'lapsed', words: string, also: () => void = () => undefined) =>
			this.store.step(() => {
				this.store
					.db()
					.prepare('UPDATE runs SET status = ?, finished_at = ? WHERE id = ?')
					.run(state, new Date(this.now()).toISOString(), row.id);
				this.store.audit(f.project, `layout-${state}`, `${f.env} · ${words}`);
				also();
			});
		if (this.now() - Date.parse(f.savedAt) > FOLLOW_UP_DAYS * DAY) {
			finish('lapsed', `not deployed within ${FOLLOW_UP_DAYS} days: Save's allowances stay`);
			return null;
		}
		let c: Context;
		let run: { id: number; url: string } | null;
		try {
			c = await this.context(f.project, f.repo, f.env);
			run = await deployedWith(c.repository, c.target, c.key, f.savedAt, f.text, this.http);
		} catch {
			// Not connected or GitHub not answering: looked at again next time.
			return null;
		}
		if (!run) return null;
		const done = (state: 'settled' | 'failed', words: string): FollowedUp => {
			const out: FollowedUp = {
				id: row.id,
				state,
				project: f.project,
				label: c.label,
				words,
				url: `/p/${f.project}/r/${f.repo}/layout`,
			};
			finish(state, `${words} · run ${run.id}`, () => tell(out));
			return out;
		};
		try {
			if (!c.doChange)
				throw new VendorError('the firewall needs the DigitalOcean full-access key (Connections)', 409);
			const g = { droplets: (await this.droplets(c.doChange)).map((d) => this.dropletFrom(d)) };
			const words = await settleFirewalls(
				c.doChange,
				await this.bodiesOf(f.firewall),
				(name) => this.dropletOf(c, g, name),
				this.edges,
			);
			if (f.dns.length) {
				if (!c.cfChange)
					throw new VendorError('the names need the Cloudflare full-access key (Connections)', 409);
				words.push(
					...(await settleDns(
						c.cfChange,
						c.zones,
						c.domains,
						f.dns,
						(name) => this.dropletOf(c, g, name)?.publicIp ?? null,
						this.edges,
					)),
				);
			}
			return done('settled', words.join(' · '));
		} catch (err) {
			if (!(err instanceof VendorError)) throw err;
			return done('failed', `Not settled: ${err.message}`);
		}
	}

	/**
	 * A new layout server's own keys (the lead's 7 Dec follow-up h), after the device check: the Mac makes its deploy
	 * key and host key and saves SSH_HOST (`ssh-<environment>-<server>.<zone>`), SSH_KNOWN_HOSTS and DEPLOY_SSH_KEY in
	 * /servers/<server>; the create job then routes that SSH name through the server's tunnel.
	 */
	async serverKeys(
		session: string | undefined,
		p: string,
		r: string,
		envName: string,
		server: string,
		body: LayoutServerKeys,
	): Promise<LayoutServerKeysAnswer> {
		const c = await this.ready(p, r, envName);
		const zone = c.zones.find((z) => c.domains.some((h) => h === z || h.endsWith(`.${z}`))) ?? c.zones[0];
		if (!zone) throw new HelperError("The repository names no Cloudflare zone for the server's SSH name.", 409);
		this.lock.confirm(session, body.pin, `make ${server}'s keys on ${c.envName}`);
		const answer = layoutServerKeysAnswerSchema.parse(
			await this.planner.serverKeys({ project: c.project.id, environment: c.target, server, zone }),
		);
		this.store.audit(
			c.project.id,
			'layout-server-keys',
			`${c.label} · ${server} · ${answer.saved.join(', ')} in ${answer.folder} · ${answer.sshHost}`,
		);
		return answer;
	}

	/** Plan only: the Deploy workflow's plan of the branch's layout, which waits for the owner's approval there. */
	async planOnly(p: string, r: string, envName: string): Promise<LayoutDone> {
		const c = await this.ready(p, r, envName);
		await this.vendor(() => startDeploy(c.repository, c.target, c.key, c.branch, { plan_only: 'true' }, this.http));
		this.store.audit(c.project.id, 'layout-plan-only', `${c.label} · deploy.yml plan_only on ${c.branch}`);
		return {
			message: `The Deploy workflow plans ${c.branch}'s layout once you approve the ${c.target} environment in GitHub.`,
			url: `https://github.com/${c.repository}/actions/workflows/deploy.yml`,
		};
	}

	/** Move a part…: the Deploy workflow's move action now, or at last week's quietest hour (Redis only). */
	async move(
		session: string | undefined,
		p: string,
		r: string,
		envName: string,
		body: LayoutMove,
	): Promise<LayoutDone> {
		const c = await this.ready(p, r, envName);
		const g = await this.gather(c, `${p}/${r}/${envName}`, true);
		const answer = await this.planWith(c, g, null);
		if (!g.live || !answer.previous)
			throw new HelperError('No live release records its layout yet: deploy this layout first, then move.', 409);
		if (Object.keys(answer.previous.servers).length < 2)
			throw new HelperError(
				'Everything still runs on one server: deploy a layout that moves the apps off it first, then move the data.',
				409,
			);
		const where = Object.entries(answer.committed?.servers ?? {}).find(([, s]) => s.parts.includes(body.part))?.[0];
		if (where !== body.to)
			throw new HelperError(
				`${c.branch}'s layout puts ${body.part} on ${where ?? 'no server'}: save the layout with ${body.part} on ${body.to} and merge it first.`,
				409,
			);
		// One move at a time, whatever its part (review R6 A6): a second would wait behind it in the deploy's queue.
		const running = g.moves.find((m) => m.action === 'move' && m.status !== 'completed');
		if (running)
			throw new HelperError(
				running.part === body.part
					? `A move of ${body.part} is already running.`
					: `A move of ${running.part} is running: move ${body.part} once it has finished.`,
				409,
			);
		if (body.when === 'quiet' && (body.part !== 'redis' || !g.quiet))
			throw new HelperError('Only Redis waits for the quietest hour, once last week has figures.', 409);
		this.lock.confirm(session, body.pin, `move ${body.part} to ${body.to} on ${c.envName}`);
		if (body.when === 'quiet' && g.quiet) {
			const move: ScheduledMove = {
				project: p,
				repo: r,
				env: envName,
				part: body.part,
				to: body.to,
				at: g.quiet.at,
			};
			this.schedule(move, `${c.label} · ${body.part} → ${body.to} · ${g.quiet.at}`);
			return { message: `${body.part} moves to ${body.to} at ${g.quiet.label} (India time).`, url: null };
		}
		await this.vendor(() =>
			startDeploy(c.repository, c.target, c.key, c.branch, { action: 'move', part: body.part }, this.http),
		);
		this.gathered.delete(`${p}/${r}/${envName}`);
		movesNow.add(envKey(p, r, envName));
		this.store.audit(c.project.id, 'layout-move-started', `${c.label} · ${body.part} → ${body.to}`);
		return {
			message: `The move of ${body.part} to ${body.to} starts once you approve the ${c.target} environment in GitHub.`,
			url: `https://github.com/${c.repository}/actions/workflows/deploy.yml`,
		};
	}

	/**
	 * Keeps a move for its hour. One waits per environment: the same one asked for again is the one that waits, and
	 * another hour or server takes its place.
	 */
	private schedule(move: ScheduledMove, words: string): void {
		const json = JSON.stringify(move);
		const waiting = this.scheduledRows().filter((row) => {
			const m = JSON.parse(row.json) as ScheduledMove;
			return m.project === move.project && m.repo === move.repo && m.env === move.env;
		});
		if (waiting.some((row) => row.json === json)) return;
		const at = new Date(this.now()).toISOString();
		const id = `${SCHEDULED}-${this.now()}-${randomUUID().slice(0, 8)}`;
		const db = this.store.db();
		this.store.step(() => {
			for (const row of waiting)
				db.prepare("UPDATE runs SET status = 'superseded', finished_at = ? WHERE id = ?").run(at, row.id);
			db.prepare(
				"INSERT INTO runs (id, kind, started_at, finished_at, status, json) VALUES (?, ?, ?, NULL, 'scheduled', ?)",
			).run(id, SCHEDULED, at, json);
			this.store.audit(move.project, 'layout-move-scheduled', words);
		});
		for (const row of waiting) {
			clearTimeout(this.timers.get(row.id));
			this.timers.delete(row.id);
		}
		this.arm({ id, json });
	}

	/** Stop and put back: cancels the move's run while nothing has switched yet. */
	async stop(
		session: string | undefined,
		p: string,
		r: string,
		envName: string,
		body: LayoutStop,
	): Promise<LayoutDone> {
		const c = await this.ready(p, r, envName);
		const g = await this.gather(c, `${p}/${r}/${envName}`, true);
		const run = g.moves.find((m) => m.id === body.runId && m.action === 'move' && m.status !== 'completed');
		if (!run) throw new HelperError('That move is not running.', 409);
		if (run.steps.find((s) => s.key === 'switch')?.state !== 'todo')
			throw new HelperError('The switch has begun: from here a failure puts the part back by itself.', 409);
		this.lock.confirm(session, body.pin, `stop moving ${run.part} on ${c.envName}`);
		await this.vendor(() => cancelRun(c.repository, c.key, run.id, this.http));
		this.gathered.delete(`${p}/${r}/${envName}`);
		this.store.audit(c.project.id, 'layout-move-stopped', `${c.label} · ${run.part} · run ${run.id}`);
		return {
			message: `Stopped before the switch: ${run.part} serves from its old server as before.`,
			url: run.url,
		};
	}

	/**
	 * Undo move · PIN. While the move's 30-minute watch runs (its switch has begun), the move run is stopped and its Put
	 * back step puts the part back on its old server, losing nothing; once the old copy is kept, the Deploy workflow's
	 * undo-move action starts that copy and points the part's name back.
	 */
	async undo(
		session: string | undefined,
		p: string,
		r: string,
		envName: string,
		body: LayoutCopy,
	): Promise<LayoutDone> {
		const c = await this.ready(p, r, envName);
		const g = await this.gather(c, `${p}/${r}/${envName}`, true);
		const run = switchedMove(g.moves, body.part, this.now());
		if (!run) {
			// A move being put back, or being kept (review R6 A1, A7): never stopped, so nothing is claimed.
			const busy = g.moves.find((m) => {
				const sw = m.steps.find((s) => s.key === 'switch');
				return (
					m.action === 'move' &&
					m.part === body.part &&
					m.status !== 'completed' &&
					!!sw &&
					sw.state !== 'todo'
				);
			});
			if (busy)
				throw new HelperError(
					busy.putBack
						? `${body.part} is being put back already: its run says how far it has come.`
						: `The move of ${body.part} is being kept: Undo move starts its old copy once the run has finished.`,
					409,
				);
			return this.copyAction(session, p, r, envName, body, 'undo-move');
		}
		this.lock.confirm(session, body.pin, `undo the move of ${body.part}`);
		await this.vendor(() => cancelRun(c.repository, c.key, run.id, this.http));
		this.gathered.delete(`${p}/${r}/${envName}`);
		this.store.audit(
			c.project.id,
			'layout-undo-move',
			`${c.label} · ${body.part} back on ${run.from ?? 'its old server'} during the watch · run ${run.id}`,
		);
		return {
			message: `Putting ${body.part} back on ${run.from ?? 'its old server'}: the move stops and its Put back step puts it back, losing nothing.`,
			url: run.url,
		};
	}

	/** Remove old copy · PIN, from day 7. */
	removeOld(
		session: string | undefined,
		p: string,
		r: string,
		envName: string,
		body: LayoutCopy,
	): Promise<LayoutDone> {
		return this.copyAction(session, p, r, envName, body, 'remove-old-copy');
	}

	private async copyAction(
		session: string | undefined,
		p: string,
		r: string,
		envName: string,
		body: LayoutCopy,
		action: 'undo-move' | 'remove-old-copy',
	): Promise<LayoutDone> {
		const c = await this.ready(p, r, envName);
		const g = await this.gather(c, `${p}/${r}/${envName}`, true);
		const copy = keptOf(g.moves, () => null).find((k) => k.part === body.part);
		if (!copy) throw new HelperError(`No old ${body.part} copy is kept.`, 409);
		if (action === 'remove-old-copy' && Date.parse(copy.removableAt) > this.now())
			throw new HelperError(
				`The old ${body.part} copy can be removed from ${india(copy.removableAt).slice(0, 10)}.`,
				409,
			);
		this.lock.confirm(
			session,
			body.pin,
			`${action === 'undo-move' ? 'undo the move of' : 'remove the old copy of'} ${body.part}`,
		);
		await this.vendor(() =>
			startDeploy(c.repository, c.target, c.key, c.branch, { action, part: body.part }, this.http),
		);
		this.gathered.delete(`${p}/${r}/${envName}`);
		this.store.audit(c.project.id, `layout-${action}`, `${c.label} · ${body.part} on ${copy.from}`);
		return {
			message:
				action === 'undo-move'
					? `Undoing the move of ${body.part} once you approve the ${c.target} environment in GitHub.`
					: `Removing the old ${body.part} copy on ${copy.from} once you approve the ${c.target} environment in GitHub.`,
			url: `https://github.com/${c.repository}/actions/workflows/deploy.yml`,
		};
	}

	/** The context, with its refusals as the screen's 409. */
	private async ready(p: string, r: string, envName: string): Promise<Context> {
		try {
			return await this.context(p, r, envName);
		} catch (err) {
			if (err instanceof NotReady) throw new HelperError(err.message, 409);
			throw err;
		}
	}

	private async vendor<T>(call: () => Promise<T>): Promise<T> {
		try {
			return await call();
		} catch (err) {
			if (err instanceof VendorError)
				throw new HelperError(err.message, err.status >= 400 && err.status < 600 ? err.status : 502);
			throw err;
		}
	}

	/** One reading of GitHub, DigitalOcean and the agents for an environment, reused for a minute unless `fresh`. */
	private async gather(c: Context, cacheKey: string, fresh: boolean): Promise<Gathered> {
		const kept = this.gathered.get(cacheKey);
		if (!fresh && kept && this.now() - kept.at < FACTS_MS) return kept;
		const [text, liveRel, moves, images, droplets] = await this.vendor(() =>
			Promise.all([
				fileAt(c.repository, c.key, `docker/production/layouts/${c.target}.yaml`, c.branch, this.http),
				liveRelease(c.repository, c.target, c.key, this.http),
				moveRuns(c.repository, c.target, c.key, this.http),
				partImages(c.repository, c.key, c.branch, this.http),
				c.doKey ? this.droplets(c.doKey).catch(() => []) : Promise.resolve([]),
			]),
		);
		const saved = text
			? await savedAt(c.repository, c.key, `docker/production/layouts/${c.target}.yaml`, c.branch, this.http)
			: null;
		const previousText = liveRel
			? await this.vendor(() =>
					fileAt(
						c.repository,
						c.key,
						`docker/production/layouts/${c.target}.yaml`,
						liveRel.release,
						this.http,
					),
				)
			: null;
		const view = this.agents.view(c.envName, this.now());
		const agents = new Map<string, AgentFacts>();
		for (const a of view.agents) {
			const facts = agentFacts(view, a.server, this.now());
			if (facts) agents.set(a.server, facts);
		}
		const servers: Record<string, { reachable?: boolean; diskFreeGb?: number }> = {};
		const running: Record<string, string> = {};
		const dataGb: Record<string, number> = {};
		const peaks: Record<string, number> = {};
		let edge: [number, number][] = [];
		// A data part's size is its volumes' on the server that runs it now; else the largest copy any server keeps.
		const runsIt = new Set<string>();
		for (const f of agents.values())
			for (const [part, gb] of Object.entries(f.dataGb))
				if (f.running.some((r) => r.part === part)) {
					runsIt.add(part);
					dataGb[part] = gb;
				} else if (!runsIt.has(part)) dataGb[part] = Math.max(dataGb[part] ?? 0, gb);
		for (const [server, f] of agents) {
			servers[server] = {
				...(f.reachable ? { reachable: true } : {}),
				...(f.diskFreeGb === null ? {} : { diskFreeGb: f.diskFreeGb }),
			};
			for (const r of f.running) running[r.part] = server;
			for (const [part, names] of Object.entries(f.containers)) {
				let sum = 0;
				for (const name of names)
					sum += peak(this.agents.history(c.envName, server, name, ['mem'], WEEK_MINUTES, this.now())) ?? 0;
				if (part === 'edge')
					edge = [
						...edge,
						...names.flatMap(
							(name) =>
								this.agents.history(
									c.envName,
									server,
									name,
									['net_rx_rate'],
									WEEK_MINUTES,
									this.now(),
								)[0]?.points ?? [],
						),
					];
				else if (sum > 0) peaks[part] = (peaks[part] ?? 0) + Math.round(sum / 1024 ** 2);
			}
		}
		const g: Gathered = {
			at: this.now(),
			text,
			live: liveRel,
			previousText,
			moves,
			images,
			droplets: droplets.map((d) => this.dropletFrom(d)),
			agents,
			facts: {
				servers,
				...(agents.size ? { running, peaksMb: peaks, dataSizeGb: dataGb } : {}),
			},
			quiet: quietestHour(edge, this.now()),
			saved,
			dataGb,
			shop: agents.size
				? {
						shop: [...agents.values()].some((f) => f.up['shop']),
						checkout: [...agents.values()].some((f) => f.up['api']),
					}
				: null,
		};
		this.gathered.set(cacheKey, g);
		return g;
	}

	/** The deploy's own plan of the committed layout, or of a draft (LayoutPlanner, in this process). */
	private async planWith(c: Context, g: Gathered, draft: LayoutFile | null): Promise<LayoutPlanAnswer> {
		const raw = await this.planner.plan({
			environment: c.target,
			text: g.text,
			...(draft ? { draft } : {}),
			previous: g.live ? { text: g.previousText } : null,
			facts: g.facts,
			folders: true,
		});
		return layoutPlanAnswerSchema.parse(raw);
	}

	/** A droplet as DigitalOcean lists it: what the layout uses of it. */
	private dropletFrom(d: unknown): Gathered['droplets'][number] {
		return {
			id: num(rec(d)['id']),
			name: str(rec(d)['name']),
			tags: arr(rec(d)['tags']).map((t) => str(t)),
			privateIp: ipOf(d, 'private'),
			publicIp: ipOf(d, 'public'),
		};
	}

	/** A droplet of this environment that is a layout's server: its name, or its server tag. */
	private dropletOf(c: Context, g: Pick<Gathered, 'droplets'>, name: string) {
		return g.droplets.find((d) => d.name === name || d.tags.includes(`saha-textile-${c.target}-${name}`));
	}

	private viewOf(c: Context, g: Gathered, plan: LayoutPlanAnswer, p: string, r: string): LayoutView {
		const names = [
			...new Set([...Object.keys(plan.layout?.servers ?? {}), ...Object.keys(plan.previous?.servers ?? {})]),
		];
		const servers: LayoutServerFacts[] = names.map((name) => {
			const f = g.agents.get(name);
			const d = this.dropletOf(c, g, name);
			return {
				name,
				droplet: !!d,
				privateIp: d?.privateIp ?? null,
				cpu: f?.cpu ?? null,
				ram: f?.ram ?? null,
				diskFreeGb: f?.diskFreeGb ?? null,
				running: f?.running ?? [],
			};
		});
		const scheduled: LayoutScheduled[] = this.scheduledRows()
			.map((row) => JSON.parse(row.json) as ScheduledMove)
			.filter((m) => m.project === p && m.repo === r && m.env === c.envName)
			.map((m) => ({ part: m.part, to: m.to, at: m.at }));
		return {
			environment: c.envName,
			label: c.label,
			target: c.target,
			branch: c.branch,
			live: g.live,
			plan,
			servers,
			dataGb: g.dataGb,
			versions: Object.fromEntries(Object.entries(g.images).map(([part, image]) => [part, versionWords(image)])),
			moves: g.moves,
			kept: keptOf(g.moves, (k) => g.agents.get(k.from)?.dataGb[k.part] ?? null),
			scheduled,
			quiet: g.quiet,
			shop: g.shop,
			saved: g.saved,
			watch: (() => {
				const run = moveUnderWay(g.moves);
				return run ? watchOf(this.store.db(), run.id) : null;
			})(),
		};
	}

	private scheduledRows(): ScheduledRow[] {
		return this.store
			.db()
			.prepare("SELECT id, json FROM runs WHERE kind = ? AND status = 'scheduled'")
			.all(SCHEDULED) as unknown as ScheduledRow[];
	}

	/** Starts a waiting move at its hour; one whose hour passed over an hour ago is let go. */
	private arm(row: ScheduledRow): void {
		const move = JSON.parse(row.json) as ScheduledMove;
		const wait = Date.parse(move.at) - this.now();
		const finish = (status: string, detail: string) => {
			this.timers.delete(row.id);
			this.store.step(() => {
				this.store
					.db()
					.prepare('UPDATE runs SET status = ?, finished_at = ? WHERE id = ?')
					.run(status, new Date(this.now()).toISOString(), row.id);
				this.store.audit(
					move.project,
					`layout-move-${status}`,
					`${move.env} · ${move.part} → ${move.to} · ${detail}`,
				);
			});
		};
		if (wait < -3_600_000) {
			finish('missed', 'its hour passed while the console was not running');
			return;
		}
		const timer = setTimeout(
			() => {
				void this.context(move.project, move.repo, move.env)
					.then(async (c) => {
						const moves = (await moveRuns(c.repository, c.target, c.key, this.http)).filter(
							(m) => m.action === 'move',
						);
						// Started at its hour by this console, which stopped before it had written that down.
						if (moves.some((m) => m.part === move.part && Date.parse(m.createdAt) >= Date.parse(move.at)))
							return;
						// One move at a time (review R6 A6): a move still running holds this one back.
						const busy = moves.find((m) => m.status !== 'completed');
						if (busy) throw new Error(`a move of ${busy.part} was still running`);
						await startDeploy(
							c.repository,
							c.target,
							c.key,
							c.branch,
							{ action: 'move', part: move.part },
							this.http,
						);
					})
					.then(
						() => finish('started', 'started at its hour'),
						(err: unknown) => finish('failed', err instanceof Error ? err.message : 'it could not start'),
					);
			},
			Math.max(0, wait),
		);
		timer.unref();
		this.timers.set(row.id, timer);
	}
}

/** The move under way: the one whose job runs, else the newest not completed (review R6 A6). */
export function moveUnderWay(moves: LayoutMoveRun[]): LayoutMoveRun | null {
	const open = moves.filter((m) => m.action === 'move' && m.status !== 'completed');
	return open.find((m) => m.status === 'in_progress') ?? open[0] ?? null;
}

/** How long before the end of its watch a move may still be stopped (a stop then lands in Watch, never in Keep). */
const STOPPABLE_MS = (MOVE_WATCH_MINUTES - 1) * 60_000;

/**
 * Undo move's choice, in one place for the route and for the cloud-change safeguard's description (review R5 F10): a
 * running move of the part whose switch has begun, while it can still be stopped and put back — Keep and Put back not
 * begun, and not in its watch's last minute (review R6 A1, A7) — is stopped (its Put back step puts the part back);
 * otherwise the kept old copy is started again.
 */
export function switchedMove(moves: LayoutMoveRun[], part: string, now = Date.now()): LayoutMoveRun | null {
	const run = moves.find((m) => m.action === 'move' && m.part === part && m.status !== 'completed');
	if (!run || run.putBack) return null;
	const state = (key: string) => run.steps.find((s) => s.key === key);
	const watch = state('watch');
	if (state('switch')?.state === 'todo' || state('keep')?.state !== 'todo') return null;
	if (watch?.state === 'now' && watch.at && now - Date.parse(watch.at) >= STOPPABLE_MS) return null;
	return run;
}

/**
 * The old copies kept after moves, newest first: a move whose Keep step finished (even if its run was cancelled after
 * that, review R6 A7) and was neither undone nor had its old copy removed since. Removable from 7 days after the move.
 */
export function keptOf(
	moves: LayoutMoveRun[],
	sizeOf: (copy: Omit<LayoutKept, 'sizeGb'>) => number | null,
): LayoutKept[] {
	const out: LayoutKept[] = [];
	const settled = new Set<string>();
	for (const m of moves) {
		if (settled.has(m.part)) continue;
		const keepDone = m.steps.find((s) => s.key === 'keep')?.state === 'done';
		if (m.conclusion !== 'success' && !(m.action === 'move' && keepDone)) continue;
		settled.add(m.part);
		if (m.action !== 'move' || !m.from || !m.to) continue;
		const copy = {
			part: m.part,
			from: m.from,
			to: m.to,
			movedAt: m.createdAt,
			removableAt: new Date(Date.parse(m.createdAt) + 7 * DAY).toISOString(),
		};
		out.push({ ...copy, sizeGb: sizeOf(copy) });
	}
	return out;
}
