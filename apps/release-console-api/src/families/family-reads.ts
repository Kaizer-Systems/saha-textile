import { Injectable, NotFoundException } from '@nestjs/common';
import {
	ALERTS_CHECK,
	type BackupsView,
	CONTAINERS_CHECK,
	type ChecksView,
	type DatabaseRings,
	type DockerSnapshot,
	type GhcrImages,
	type Job,
	type JobLogFigures,
	type MacSnapshot,
	type OpsSwitchesView,
	type Outdated,
	type Overview,
	type OverviewEnvironment,
	RELEASE_TAG,
	type ReleaseFlags,
	type ShopHealth,
	type VendorAnswer,
	environmentCheckId,
	releaseTagTime,
	sshHostOf,
} from '@saha-textile/release-console-contracts';

import { CHECKS, type CheckHistory, shopWords } from './check-history.js';
import { FamilyChecks } from './family-checks.js';
import { ghcrImages } from './ghcr.js';
import { jobLogFigures } from './job-log.js';
import { lockedVersions, outdatedOf } from './lockfile.js';
import { LIVE_MS } from './network-map.js';
import { AgentRegistry } from '../agents/agent-registry.js';
import { LocalAlerts } from '../local/local-alerts.js';
import { read } from '../products/kit.js';
import { ProjectsService } from '../projects/projects.service.js';
import { VendorReadsService } from '../projects/vendor-reads.service.js';
import { RunnerClient } from '../runner/runner-client.js';
import { zoneFor } from '../vendors/cf-writes.js';
import { VendorError, arr, num, rec, str } from '../vendors/http.js';

const GH = 'https://api.github.com';
const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
/** The local database the console's MongoDB screens read. */
const LOCAL_DB = 'saha_textile_local';
const pct = (part: number, whole: number | null) => (whole ? Math.round((part / whole) * 100) : null);
/** A share an agent sent both halves of; one it did not send is nothing read. */
const share = (part: number | null, whole: number | null) => (part === null ? null : pct(part, whole));
/** The most of a job's log kept: its last 8 MB (a failed job's errors are at its end). */
export const LOG_CAP = 8 * 1024 * 1024;
/** How long a MongoDB report stands for the rings: a server's means an SSH session, so at most one a minute. */
const RINGS_KEPT_MS = 60_000;
/** India time, as `2026-12-07T03:44:09.000Z` reads it (India keeps no summer time). */
const india = (iso: string) => new Date(Date.parse(iso) + 330 * 60_000).toISOString();

/**
 * The last `cap` bytes of an answer, read piece by piece so a long log is never held whole, from its first whole
 * line when anything was cut.
 */
export async function tailOf(body: ReadableStream<Uint8Array>, cap: number): Promise<string> {
	const reader = body.getReader();
	const parts: Uint8Array[] = [];
	let size = 0;
	let cut = false;
	for (let r = await reader.read(); !r.done; r = await reader.read()) {
		parts.push(r.value);
		size += r.value.length;
		while (size - (parts[0] as Uint8Array).length >= cap) {
			size -= (parts.shift() as Uint8Array).length;
			cut = true;
		}
	}
	const all = Buffer.concat(parts);
	if (!cut && all.length <= cap) return all.toString('utf8');
	const text = all.subarray(Math.max(0, all.length - cap)).toString('utf8');
	return text.slice(text.indexOf('\n') + 1);
}

/** The release tier deploy.yml tags an environment with, from its name. */
export function tierOf(environment: string): string | null {
	if (/prod/i.test(environment)) return 'production';
	if (/stag/i.test(environment)) return 'staging';
	if (/dev/i.test(environment)) return 'development';
	return null;
}

/** `staging-20261206-221400-ab12cd34` → `staging-20261206-2214`, as the APM picture's flags read. */
export const shortTag = (name: string): string =>
	name.replace(RELEASE_TAG, (_t, e: string, d: string, t: string) => `${e}-${d}-${t.slice(0, 4)}`);

/** Runs `work` on every item, `limit` at a time. */
async function inBatches<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
	for (let i = 0; i < items.length; i += limit) await Promise.all(items.slice(i, i + limit).map(work));
}

/**
 * The remaining screen families' reads (round of 7 Dec 2026, part G): Overview's orb, figures and environment cards,
 * a finished job's whole log, the packages behind the npm registry, the images on GHCR, an environment's releases,
 * MongoDB's rings, the nightly backups and the message switches. Reads only: GitHub, the npm registry and GHCR with
 * GETs, the Mac helper's read-only looks, the agents' latest frames, the open alerts, the console's own history of its
 * checks and the shop API's operations address.
 */
@Injectable()
export class FamilyReads {
	history: CheckHistory = CHECKS;
	now: () => number = Date.now;
	/** A GitHub GET (cached for a few seconds); tests stand in for it. */
	github = (path: string, key: string): Promise<unknown> => read('GitHub', `${GH}${path}`, key);
	/** A GitHub GET of text: a job's log (its last `cap` bytes), a file's raw bytes. */
	githubText = async (
		path: string,
		key: string,
		accept = 'application/vnd.github+json',
		cap?: number,
	): Promise<string> => {
		const res = await fetch(`${GH}${path}`, {
			headers: { authorization: `Bearer ${key}`, accept, 'user-agent': 'release-console' },
			redirect: 'follow',
			signal: AbortSignal.timeout(30_000),
		});
		if (!res.ok) throw new VendorError(`GitHub answered ${res.status} for ${path.split('?')[0]}.`, res.status);
		return cap && res.body ? tailOf(res.body, cap) : res.text();
	};
	/** The npm registry's latest version of a package. */
	latest = async (name: string): Promise<string | null> => {
		const res = await fetch(`https://registry.npmjs.org/-/package/${name.replace('/', '%2f')}/dist-tags`, {
			headers: { accept: 'application/json', 'user-agent': 'release-console' },
			signal: AbortSignal.timeout(10_000),
		});
		return res.ok ? str(rec(await res.json())['latest']) || null : null;
	};
	images = ghcrImages;
	private readonly outdatedKept = new Map<string, { at: number; data: Outdated }>();
	private readonly ringsKept = new Map<string, { at: number; answer: VendorAnswer<DatabaseRings> }>();

	constructor(
		private readonly projects: ProjectsService,
		private readonly reads: VendorReadsService,
		private readonly runner: RunnerClient,
		private readonly alerts: LocalAlerts,
		private readonly agents: AgentRegistry,
		private readonly checks: FamilyChecks,
	) {}

	private ok<T>(data: T): VendorAnswer<T> {
		return { state: 'ok', readAt: new Date(this.now()).toISOString(), data };
	}

	private environment(p: string, r: string, name: string) {
		const { repo } = this.projects.repository(p, r);
		const env = repo.environments.find((e) => e.name === name);
		if (!env) throw new NotFoundException(`${repo.name} has no environment ${name}.`);
		return { repo, env };
	}

	/** The checks' last results, by id. */
	checksOf(ids: string[]): ChecksView {
		return { checks: ids.map((id) => ({ id, ...this.history.beats(id) })) };
	}

	/**
	 * Overview (G-01): the orb over every container read (this Mac's, and each server's its agent sent within two
	 * minutes), the servers' edges over five minutes, the containers and the open alerts with their checks, this
	 * Mac's machine, and a card per environment.
	 */
	async overview(p: string, r: string): Promise<VendorAnswer<Overview>> {
		const { repo } = this.projects.repository(p, r);
		const [mac, docker, shop] = await Promise.all([
			this.runner.call<MacSnapshot>('GET', '/mac', undefined, 10_000).catch(() => null),
			this.runner.call<DockerSnapshot>('GET', '/docker', undefined, 30_000).catch(() => null),
			this.runner.call<ShopHealth>('GET', '/shop-health', undefined, 15_000).catch(() => null),
		]);
		const now = this.now();
		const rows = this.checks.agentRows();
		const frames = this.agents.frames().filter((f) => now - Date.parse(f.at) <= LIVE_MS);
		const local = docker?.reachable ? docker.containers : [];
		const remote = frames.flatMap((f) => f.containers);
		const up =
			local.filter((c) => c.state === 'running').length + remote.filter((c) => c.state === 'running').length;
		const total = local.length + remote.length;
		const warnings =
			local.filter((c) => c.state !== 'running' || /unhealthy/.test(c.status)).length +
			remote.filter((c) => c.state !== 'running' || c.health === 'unhealthy').length;
		const sending = [...new Set(frames.filter((f) => f.requests).map((f) => f.environment))];
		const per = sending.map((e) => this.agents.requests(e, undefined, 5, now).series).filter((s) => s.length);
		const series = per.flat();
		const count = series.reduce((a, m) => a + m[3], 0);
		// Each environment's requests a second over the minutes its agents covered (a fresh agent, a gap), added up.
		const perSecond = per.reduce((a, s) => a + s.reduce((x, m) => x + m[3], 0) / (s.length * 60), 0);
		const p95s = series.flatMap((m) => (m[1] === null ? [] : [m[1]]));
		const open = [...this.alerts.firing()].sort((a, b) => b.firedAt.localeCompare(a.firedAt));
		const servers = new Set(frames.map((f) => `${f.environment}/${f.server}`)).size;
		const machine = {
			ram: mac ? pct(mac.memory.used, mac.memory.total) : null,
			cpu: mac?.cpu ? Math.round(mac.cpu.used) : null,
			disk: mac?.disk ? pct(mac.disk.used, mac.disk.total) : null,
		};
		const environments = repo.environments.map((e): OverviewEnvironment => {
			const beats = this.history.beats(environmentCheckId(e.name)).beats;
			const base = {
				name: e.name,
				label: e.label,
				beats,
				domain: e.domains[0] ?? null,
				silentSince: null,
				shop: null,
			};
			if (e.cloudId === null)
				return {
					...base,
					...machine,
					domain: null,
					state: mac ? 'live' : 'down',
					who: 'this Mac',
					// The stack's API when it runs, else the one pnpm dev serves.
					shop: shopWords(shop?.stack ?? shop?.dev),
				};
			const mine = rows.filter((x) => x.environment === e.name);
			const fresh = frames.filter((f) => f.environment === e.name);
			const first = fresh[0];
			if (first)
				return {
					...base,
					state: 'live',
					who: fresh.length > 1 ? `${first.server} and ${fresh.length - 1} more` : first.server,
					ram: share(first.host.memUsed, first.host.memTotal),
					cpu: first.host.cpu === null ? null : Math.round(first.host.cpu),
					disk: share(first.host.diskUsed, first.host.diskTotal),
				};
			const seen = mine.flatMap((x) => (x.last_at ? [x.last_at] : [])).sort();
			return {
				...base,
				state: mine.length ? 'silent' : 'none',
				who: mine[0]?.server ?? 'no server yet',
				ram: null,
				cpu: null,
				disk: null,
				silentSince: seen.at(-1) ?? null,
			};
		});
		return this.ok({
			readAt: new Date(now).toISOString(),
			orb: { up, total, warnings, unread: !docker?.reachable && !frames.length, note: null },
			requests: {
				perSecond: per.length ? Math.round(perSecond * 10) / 10 : null,
				p95: p95s.length ? Math.round(Math.max(...p95s)) : null,
				errorShare: count ? series.reduce((a, m) => a + m[2] * m[3], 0) / count : null,
			},
			containers: {
				up,
				total,
				where: servers ? `this Mac · ${servers} server${servers === 1 ? '' : 's'}` : 'this Mac',
				beats: this.history.beats(CONTAINERS_CHECK).beats,
			},
			alerts: {
				open: open.length,
				line: open[0]?.title ?? 'none open',
				tone: !open.length ? 'g' : open.some((a) => a.level === 'red') ? 'r' : 'a',
				beats: this.history.beats(ALERTS_CHECK).beats,
			},
			mac: machine,
			environments,
		});
	}

	/** Job logs (G-02): a finished job's whole log in minutes, its error lines with their step. */
	jobLog(p: string, r: string, job: string): Promise<VendorAnswer<JobLogFigures>> {
		return this.reads.sourceCode(p, r, async (repository, key) => {
			const j = rec(await this.github(`/repos/${repository}/actions/jobs/${job}`, key));
			const run = rec(await this.github(`/repos/${repository}/actions/runs/${num(j['run_id'])}`, key));
			const text = await this.githubText(
				`/repos/${repository}/actions/jobs/${job}/logs`,
				key,
				undefined,
				LOG_CAP,
			);
			const steps = arr(j['steps'])
				.map(rec)
				.map((s) => ({
					name: str(s['name']),
					started_at: str(s['started_at']) || null,
					completed_at: str(s['completed_at']) || null,
				}));
			return jobLogFigures(
				text,
				steps,
				{ number: num(run['run_number']), conclusion: str(j['conclusion']) || str(j['status']) },
				str(j['name']),
			);
		});
	}

	/**
	 * Dependencies (G-03): what pnpm outdated reads, the same on the Mac and on the console's server: the versions the
	 * repository's pnpm-lock.yaml pins at the newest commit CI ran (the default branch when nothing ran yet), against
	 * each package's latest on the npm registry. Kept an hour; Check again reads afresh.
	 */
	outdated(p: string, r: string, fresh: boolean): Promise<VendorAnswer<Outdated>> {
		return this.reads.sourceCode(p, r, async (repository, key) => {
			const kept = this.outdatedKept.get(repository);
			if (kept && !fresh && this.now() - kept.at < HOUR) return kept.data;
			// The newest commit CI ran (what the owner works on), else the default branch.
			const run = rec(
				arr(rec(await this.github(`/repos/${repository}/actions/runs?per_page=1`, key))['workflow_runs'])[0],
			);
			const sha = str(run['head_sha']);
			const ref =
				str(run['head_branch']) || str(rec(await this.github(`/repos/${repository}`, key))['default_branch']);
			const lock = await this.githubText(
				`/repos/${repository}/contents/pnpm-lock.yaml${sha ? `?ref=${sha}` : ''}`,
				key,
				'application/vnd.github.raw',
			);
			const locked = lockedVersions(lock);
			const latest = new Map<string, string>();
			await inBatches([...locked.keys()], 12, async (name) => {
				const v = await this.latest(name).catch(() => null);
				if (v) latest.set(name, v);
			});
			const data = outdatedOf(locked, latest, new Date(this.now()).toISOString(), ref);
			this.outdatedKept.set(repository, { at: this.now(), data });
			return data;
		});
	}

	/** Images (G-04): the repository's images on GHCR with the GitHub sign-in's read:packages right. */
	ghcr(p: string, r: string): Promise<VendorAnswer<GhcrImages>> {
		return this.reads.sourceCode(p, r, (repository, key) => this.images(repository, key));
	}

	/**
	 * APM's release flags (G-05) for the last seven days: a server environment's release tags (deploy.yml tags each
	 * healthy deploy `<environment>-<date>-<time>-<commit>`); on this computer each local pipeline that passed.
	 */
	async releases(p: string, r: string, name: string): Promise<VendorAnswer<ReleaseFlags>> {
		const { env } = this.environment(p, r, name);
		const since = this.now() - WEEK;
		if (env.cloudId === null) {
			const jobs = await this.runner.call<Job[]>('GET', '/jobs', undefined, 10_000).catch(() => [] as Job[]);
			const flags = jobs
				.filter((j) => j.kind === 'pipeline' && j.status === 'passed' && j.finishedAt)
				.map((j) => j.finishedAt as string)
				.filter((at) => Date.parse(at) >= since)
				.sort()
				.map((at) => {
					const ist = india(at);
					return {
						name: `${env.name}-${ist.slice(0, 10).replace(/-/g, '')}-${ist.slice(11, 16).replace(':', '')}`,
						at,
						commit: '',
						changes: `a local pipeline passed at ${ist.slice(11, 16)} India time`,
					};
				});
			return this.ok({ environment: env.name, flags });
		}
		const tier = tierOf(env.name);
		if (tier === null) return this.ok({ environment: env.name, flags: [] });
		return this.reads.sourceCode(p, r, async (repository, key) => {
			// This tier's tags alone, all in one answer (the tags list pages every tag by name, staging's first).
			const tags = arr(await this.github(`/repos/${repository}/git/matching-refs/tags/${tier}-`, key))
				.map(rec)
				.flatMap((t) => {
					const tagName = str(t['ref']).replace(/^refs\/tags\//, '');
					const at = releaseTagTime(tagName);
					return at ? [{ tag: tagName, at, sha: str(rec(t['object'])['sha']) }] : [];
				})
				.sort((a, b) => a.at.localeCompare(b.at));
			const flags = await Promise.all(
				tags
					.map((t, i) => ({ ...t, before: tags[i - 1] }))
					.filter((t) => Date.parse(t.at) >= since)
					.map(async (t) => ({
						name: shortTag(t.tag),
						at: t.at,
						commit: t.sha.slice(0, 7),
						changes: t.before
							? await this.changes(repository, key, t.before, t.sha)
							: 'the first release here',
					})),
			);
			return { environment: env.name, flags };
		});
	}

	/** What a release brought since the one before: how many commits, and the newest three's first lines. */
	private async changes(repository: string, key: string, before: { tag: string; sha: string }, sha: string) {
		const c = rec(await this.github(`/repos/${repository}/compare/${before.sha}...${sha}`, key).catch(() => null));
		const commits = arr(c['commits']).map((x) => str(rec(rec(x)['commit'])['message']).split('\n')[0] as string);
		const n = num(c['ahead_by']);
		if (!n) return `since ${shortTag(before.tag)}`;
		return `${n} commit${n === 1 ? '' : 's'} since ${shortTag(before.tag)}: ${commits.slice(-3).reverse().join('; ')}`;
	}

	/**
	 * Database rings (G-08): this Mac's MongoDB through the helper's report (connections, the WiredTiger cache's pages
	 * found against those asked for, the replica set's members); a server's through observe.sh's db-report with the
	 * read-only monitor login, which gives the connections and how long it has run, not the cache or the members.
	 */
	async database(p: string, r: string, name: string): Promise<VendorAnswer<DatabaseRings>> {
		// One report a minute stands for every page that shows the rings (a server's is an SSH session).
		const key = `${p}/${r}/${name}`;
		const kept = this.ringsKept.get(key);
		if (kept && this.now() - kept.at < RINGS_KEPT_MS) return kept.answer;
		const answer = await this.readRings(p, r, name);
		if (answer.state === 'ok') this.ringsKept.set(key, { at: this.now(), answer });
		return answer;
	}

	private async readRings(p: string, r: string, name: string): Promise<VendorAnswer<DatabaseRings>> {
		const { repo, env } = this.environment(p, r, name);
		try {
			if (env.cloudId === null) {
				const docker = await this.runner.call<DockerSnapshot>('GET', '/docker', undefined, 30_000);
				const running = docker.containers.filter((c) => c.state === 'running' && /mongo/.test(c.name));
				const c = running.find((x) => !/audit/.test(x.name)) ?? running[0];
				if (!c) throw new VendorError('The local MongoDB container is not running.', 503);
				const m = rec(
					await this.runner.call<unknown>(
						'GET',
						`/inspect/mongo?container=${c.name}&db=${LOCAL_DB}`,
						undefined,
						60_000,
					),
				);
				const server = rec(m['server']);
				const conn = rec(server['connections']);
				const cache = rec(server['cache']);
				const asked = num(cache['requested']);
				return this.ok({
					environment: env.name,
					where: 'this Mac',
					version: str(server['version']) || null,
					open: num(conn['current']),
					free: num(conn['available']),
					cacheHit: asked ? Math.max(0, Math.round((1 - num(cache['read']) / asked) * 100)) : null,
					members: arr(m['rs'])
						.map(rec)
						.map((x) => ({
							name: str(x['name']),
							state: str(x['state']),
							healthy: num(x['health']) === 1,
						})),
					upSeconds: num(server['uptime']),
				});
			}
			const zones = repo.edge.find((e) => e.vendor === 'cloudflare')?.zones ?? [];
			const zone = zoneFor(env.domains[0] ?? '', zones) ?? zones[0];
			if (!zone)
				return { state: 'not-connected', message: 'The repository names no Cloudflare zone for the SSH host.' };
			const report = rec(
				await this.runner.call<unknown>(
					'POST',
					'/server/observe',
					{ project: p, environment: env.name, host: sshHostOf(env.name, zone), request: 'db-report' },
					60_000,
				),
			);
			if (typeof report['error'] === 'string') return { state: 'not-connected', message: report['error'] };
			const conn = rec(report['connections']);
			return this.ok({
				environment: env.name,
				where: env.label,
				version: null,
				open: typeof conn['current'] === 'number' ? conn['current'] : null,
				free: typeof conn['available'] === 'number' ? conn['available'] : null,
				cacheHit: null,
				members: null,
				upSeconds: num(report['uptimeSeconds']),
			});
		} catch (err) {
			return { state: 'error', message: (err as Error).message };
		}
	}

	/** Nightly backups (G-10): each server of the environment that keeps one, as its agent reported each night. */
	backups(p: string, r: string, name: string): VendorAnswer<BackupsView> {
		const { env } = this.environment(p, r, name);
		this.checks.backups();
		const servers = this.history
			.backupKeys()
			.filter((k) => k.startsWith(`${env.name}/`))
			.map((k) => ({ server: k.slice(env.name.length + 1), events: this.history.backups(k) }));
		return this.ok({ environment: env.name, servers });
	}

	/** Switches (G-11): the shop's message kill switches through its operations address. */
	switches(p: string, r: string, name: string): Promise<VendorAnswer<OpsSwitchesView>> {
		return this.reads.ops(p, r, name, 'switches') as Promise<VendorAnswer<OpsSwitchesView>>;
	}
}
