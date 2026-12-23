import { Injectable } from '@nestjs/common';
import {
	type DropletFigure,
	type EdgeHour,
	type EdgeHours,
	type LayoutServerPlan,
	type NetworkMap,
	type PipelineJob,
	type PipelineRun,
	type PipelinesView,
	type VendorAnswer,
} from '@saha-textile/release-console-contracts';

import { dropletNow } from './droplet-now.js';
import { LIVE_MS, alertsOf, environmentOf, frameOf, ramOf, serverName, vpcMaps } from './network-map.js';
import { AgentRegistry } from '../agents/agent-registry.js';
import { LayoutsService } from '../layouts/layouts.service.js';
import { LocalAlerts } from '../local/local-alerts.js';
import { type Zone, graph, noAnalytics, zoneOf } from '../products/cf-kit.js';
import { doAll, doSoft } from '../products/do-kit.js';
import { type ProductCtx, read } from '../products/kit.js';
import { ProductsService } from '../products/products.service.js';
import { VendorReadsService } from '../projects/vendor-reads.service.js';
import { VendorError, arr, num, rec, str } from '../vendors/http.js';

type Rec = Record<string, unknown>;
const GH = 'https://api.github.com';
/** A layout changes rarely; the map reads each environment's plan this often at most. */
const PLAN_MS = 5 * 60_000;
/** The origin's heartbeat and the chart read this many hours of Cloudflare's hourly analytics. */
const HOURS = 60;

/** A GitHub run as the lane and the rings read it. */
function runOf(r: Rec): PipelineRun {
	return {
		id: num(r['id']),
		name: str(r['name']),
		branch: str(r['head_branch']),
		event: str(r['event']),
		status: str(r['status']),
		conclusion: typeof r['conclusion'] === 'string' ? r['conclusion'] : null,
		pullRequest: num(rec(arr(r['pull_requests'])[0])['number']) || null,
		startedAt: str(r['run_started_at']) || str(r['created_at']),
		updatedAt: str(r['updated_at']),
		url: str(r['html_url']),
	};
}

/** A run's job, with how many of its steps finished. */
function jobOf(j: Rec): PipelineJob {
	const steps = arr(j['steps']).map(rec);
	return {
		name: str(j['name']),
		status: str(j['status']),
		conclusion: typeof j['conclusion'] === 'string' ? j['conclusion'] : null,
		startedAt: str(j['started_at']) || null,
		completedAt: str(j['completed_at']) || null,
		steps: steps.length,
		stepsDone: steps.filter((s) => str(s['status']) === 'completed').length,
	};
}

/**
 * The screen families' live pictures (Servers Anywhere brief R2): each droplet's figures for the honeycomb and the
 * rings, the VPC live map, the domain's hours for the chart and the origin's heartbeat, and the pipelines' lane and
 * branch rings. Reads only: DigitalOcean and GitHub with GETs, Cloudflare with its analytics query, the agents' latest
 * frames, the open alerts and each environment's layout plan. Nothing is sent anywhere else.
 */
@Injectable()
export class FamiliesService {
	/** The vendors' reads; tests stand in for them. */
	doList = (key: string, path: string, field: string): Promise<Rec[]> => doAll(path, field, key);
	doMaybe = async (key: string, path: string, field: string): Promise<Rec[]> =>
		(await doAll(path, field, key, true)) ?? [];
	doMetric = (key: string, path: string): Promise<Rec | null> => doSoft(path, key);
	/** A droplet's CPU and memory now from DigitalOcean's monitoring (three GETs). */
	monitor = (key: string, id: number) => dropletNow(this.doMetric, key, id, this.now());
	cfZone = (ctx: ProductCtx): Promise<Zone> => zoneOf(ctx);
	cfGraph = (ctx: ProductCtx, query: string, variables: Record<string, unknown>) => graph(ctx, query, variables);
	github = (path: string, key: string): Promise<unknown> => read('GitHub', `${GH}${path}`, key);
	now: () => number = Date.now;
	private readonly plans = new Map<string, { at: number; servers: LayoutServerPlan[] }>();

	constructor(
		private readonly products: ProductsService,
		private readonly reads: VendorReadsService,
		private readonly agents: AgentRegistry,
		private readonly alerts: LocalAlerts,
		private readonly layouts: LayoutsService,
	) {}

	private async answer<T>(run: () => Promise<T>): Promise<VendorAnswer<T>> {
		try {
			return { state: 'ok', readAt: new Date(this.now()).toISOString(), data: await run() };
		} catch (err) {
			if (err instanceof VendorError) return { state: 'error', message: err.message };
			return { state: 'error', message: `The vendor could not be reached: ${(err as Error).message}` };
		}
	}

	/** The agents' frames that are fresh (sent within two minutes). */
	private fresh() {
		return this.agents.frames().filter((f) => this.now() - Date.parse(f.at) <= LIVE_MS);
	}

	/**
	 * DigitalOcean › Droplets: every droplet's CPU and memory now, from its server's agent when one sends, else from
	 * DigitalOcean's own monitoring (last minute), and its server's open alerts.
	 */
	async droplets(p: string, r: string): Promise<VendorAnswer<DropletFigure[]>> {
		const c = await this.products.readContext(p, r, 'digitalocean');
		if (c.state !== 'ok') return c;
		const ctx = c.data;
		return this.answer(async () => {
			const droplets = await this.doList(ctx.key, '/droplets', 'droplets');
			const envs = ctx.repo.environments.map((e) => e.name);
			const tags = ctx.envTags();
			const frames = this.fresh();
			const firing = this.alerts.firing();
			return Promise.all(
				droplets.map(async (d): Promise<DropletFigure> => {
					const env = environmentOf(d, envs, tags);
					const server = serverName(d, env);
					const alerts = alertsOf(firing, env, server);
					const frame = frameOf(frames, env, server, str(d['name']));
					if (frame) {
						const cpu = frame.host.cpu === null ? null : Math.round(frame.host.cpu);
						return { id: num(d['id']), environment: env, cpu, ram: ramOf(frame), from: 'agent', alerts };
					}
					const { cpu, ram } = await this.monitor(ctx.key, num(d['id'])).catch(() => ({
						cpu: null,
						ram: null,
					}));
					return {
						id: num(d['id']),
						environment: env,
						cpu,
						ram,
						from: cpu === null && ram === null ? null : 'monitoring',
						alerts,
					};
				}),
			);
		});
	}

	/** An environment's layout plan (its servers and what each reaches), read at most every five minutes. */
	private async planOf(p: string, r: string, env: string): Promise<LayoutServerPlan[]> {
		const key = `${p}/${r}/${env}`;
		const kept = this.plans.get(key);
		if (kept && this.now() - kept.at < PLAN_MS) return kept.servers;
		const view = await this.layouts.view(p, r, env).catch(() => null);
		const servers = view?.state === 'ok' ? (view.data.plan.plan?.servers ?? []) : [];
		this.plans.set(key, { at: this.now(), servers });
		return servers;
	}

	/**
	 * DigitalOcean › Networking: each VPC with something in it, its servers and load balancers, its peerings, its Cloud
	 * Firewalls' rule count, and the traffic between them: a balancer's requests a second, and the connections the
	 * servers' agents see open to each other, along the links the environment's layout sets.
	 */
	async network(p: string, r: string): Promise<VendorAnswer<NetworkMap>> {
		const c = await this.products.readContext(p, r, 'digitalocean');
		if (c.state !== 'ok') return c;
		const ctx = c.data;
		return this.answer(async () => {
			const [droplets, balancers, vpcs, peerings, firewalls] = await Promise.all([
				this.doList(ctx.key, '/droplets', 'droplets'),
				this.doMaybe(ctx.key, '/load_balancers', 'load_balancers'),
				this.doMaybe(ctx.key, '/vpcs', 'vpcs'),
				this.doMaybe(ctx.key, '/vpc_peerings', 'vpc_peerings'),
				this.doMaybe(ctx.key, '/firewalls', 'firewalls'),
			]);
			const envs = ctx.repo.environments.map((e) => e.name);
			const envTags = ctx.envTags();
			const plans = new Map<string, LayoutServerPlan[]>();
			for (const env of new Set(droplets.map((d) => environmentOf(d, envs, envTags))))
				if (env) plans.set(env, await this.planOf(p, r, env));
			const end = Math.floor(this.now() / 1000);
			const perSecond = new Map<string, number | null>(
				await Promise.all(
					balancers.map(async (b) => {
						const id = str(b['id']);
						const body = await this.doMetric(
							ctx.key,
							`/monitoring/metrics/load_balancer/frontend_requests_per_second?lb_id=${id}&start=${end - 300}&end=${end}`,
						).catch(() => null);
						const v = arr(rec(arr(rec(body?.['data'])['result'])[0])['values']).at(-1);
						const n = Number(arr(v)[1]);
						return [id, v !== undefined && Number.isFinite(n) ? Math.round(n) : null] as const;
					}),
				),
			);
			return {
				vpcs: vpcMaps({
					droplets,
					balancers,
					vpcs,
					peerings,
					firewalls,
					envs,
					envTags,
					plans,
					frames: this.agents.frames(),
					firing: this.alerts.firing(),
					perSecond,
					now: this.now(),
				}),
			};
		});
	}

	/**
	 * Cloudflare › Analytics: the domain's last 60 hours from Cloudflare's hourly analytics (requests, cached,
	 * threats, and the edge's 5xx answers, which are the origin failing or out of reach).
	 */
	async analytics(p: string, r: string): Promise<VendorAnswer<EdgeHours>> {
		const c = await this.products.readContext(p, r, 'cloudflare');
		if (c.state !== 'ok') return c;
		const ctx = c.data;
		return this.answer(async () => {
			const z = await this.cfZone(ctx);
			const until = new Date(this.now());
			const since = new Date(this.now() - HOURS * 3_600_000);
			const query = `query($zone: String!, $since: Time!, $until: Time!) { viewer { zones(filter: {zoneTag: $zone}) { httpRequests1hGroups(limit: ${HOURS + 2}, filter: {datetime_geq: $since, datetime_lt: $until}, orderBy: [datetime_ASC]) { dimensions { datetime } sum { requests cachedRequests threats responseStatusMap { edgeResponseStatus requests } } } } } }`;
			const fmt = (d: Date) => `${d.toISOString().slice(0, 13)}:00:00Z`;
			const data = await this.cfGraph(ctx, query, { zone: z.id, since: fmt(since), until: until.toISOString() });
			if (!data) throw new VendorError(noAnalytics.text, 502);
			const groups = arr(rec(arr(rec(data['viewer'])['zones'])[0])['httpRequests1hGroups']).map(rec);
			const hours = groups.map((g): EdgeHour => {
				const s = rec(g['sum']);
				return {
					t: Math.floor(Date.parse(str(rec(g['dimensions'])['datetime'])) / 1000),
					requests: num(s['requests']),
					cached: num(s['cachedRequests']),
					threats: num(s['threats']),
					errors: arr(s['responseStatusMap'])
						.map(rec)
						.filter((m) => num(m['edgeResponseStatus']) >= 500)
						.reduce((n, m) => n + num(m['requests']), 0),
				};
			});
			return { zone: z.name, hours };
		});
	}

	/**
	 * GitHub › Pipelines: the latest 30 runs, the jobs of the run on the lane (the newest that is still running, else
	 * the newest), and the repository's default branch, all with GETs.
	 */
	pipelines(p: string, r: string): Promise<VendorAnswer<PipelinesView>> {
		return this.reads.sourceCode(p, r, async (repository, key) => {
			const [runsBody, repoBody] = await Promise.all([
				this.github(`/repos/${repository}/actions/runs?per_page=30`, key),
				this.github(`/repos/${repository}`, key),
			]);
			const runs = arr(rec(runsBody)['workflow_runs']).map((x) => runOf(rec(x)));
			const lane = runs.find((x) => x.status !== 'completed') ?? runs[0] ?? null;
			const jobs = lane
				? arr(
						rec(await this.github(`/repos/${repository}/actions/runs/${lane.id}/jobs?per_page=100`, key))[
							'jobs'
						],
					).map((j) => jobOf(rec(j)))
				: [];
			return {
				runs,
				lane: lane ? { run: lane, jobs } : null,
				defaultBranch: str(rec(repoBody)['default_branch']) || null,
			};
		});
	}
}
