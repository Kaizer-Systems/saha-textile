import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
	ALERTS_CHECK,
	CONTAINERS_CHECK,
	type CheckBeat,
	type DockerSnapshot,
	LOCAL_STACK_CHECK,
	type Repository,
	type ShopHealth,
	environmentCheckId,
	healthCheckId,
	uptimeCheckId,
} from '@saha-textile/release-console-contracts';

import { CHECKS, type CheckHistory, stackBeat, uptimeBeat } from './check-history.js';
import { LIVE_MS } from './network-map.js';
import { AgentRegistry } from '../agents/agent-registry.js';
import { LocalAlerts } from '../local/local-alerts.js';
import { probe } from '../products/watch.js';
import { ProjectsService } from '../projects/projects.service.js';
import { RunnerClient } from '../runner/runner-client.js';
import { ConsoleStore } from '../store/console-store.js';

const EVERY_MS = 60_000;

/** The addresses Uptime checks: each environment's first domain and its robots.txt (the Uptime tab's own list). */
export function uptimeTargets(repo: Repository): { env: string; url: string }[] {
	return repo.environments
		.filter((e) => e.domains[0] && e.domains[0] !== 'localhost')
		.flatMap((e) =>
			[`https://${e.domains[0] as string}/`, `https://${e.domains[0] as string}/robots.txt`].map((url) => ({
				env: e.label,
				url,
			})),
		);
}

/** This computer's containers in one beat: none read, one stopped, one unhealthy or starting, or all well. */
export function containersBeat(d: DockerSnapshot | null): CheckBeat {
	const all = d?.reachable ? d.containers : [];
	if (!all.length) return 'none';
	if (all.some((c) => c.state !== 'running')) return 'failed';
	return all.some((c) => /unhealthy|starting/.test(c.status)) ? 'slow' : 'ok';
}

/** A Health part as its tile is coloured: green passes, amber is slow, red failed. */
export function healthParts(d: DockerSnapshot | null, s: ShopHealth | null): { id: string; beat: CheckBeat }[] {
	const out = [{ id: healthCheckId('docker'), beat: (d?.reachable ? 'ok' : 'failed') as CheckBeat }];
	for (const c of d?.reachable ? d.containers : [])
		out.push({
			id: healthCheckId(c.name),
			beat:
				c.state !== 'running' || c.status.includes('unhealthy')
					? 'failed'
					: c.status.includes('starting')
						? 'slow'
						: 'ok',
		});
	if (s) {
		const ready = (a: ShopHealth['dev']): CheckBeat => (stackBeat(a) === 'none' ? 'failed' : stackBeat(a));
		out.push({ id: healthCheckId('shop-dev'), beat: ready(s.dev) });
		out.push({ id: healthCheckId('shop-stack'), beat: ready(s.stack) });
	}
	return out;
}

/** An enrolled agent as the console's database keeps it (read only; the registry owns the table). */
export interface AgentRow {
	environment: string;
	server: string;
	last_at: string | null;
}

/**
 * The console's own checks, once a minute (round of 7 Dec 2026, part G: the 60 checks of Overview, Uptime and Health
 * fill as the console runs; on its server it checks every minute): each address Uptime lists, this computer's stack
 * API, its containers and the Health parts, the open alerts, each environment's servers (an agent that sent within two
 * minutes passes, a silent one fails), and each server's nightly backup as its agent reports it. Off when
 * `CONSOLE_COLLECT=off` (tests); the pages still record a check when they read one.
 */
@Injectable()
export class FamilyChecks implements OnModuleInit, OnModuleDestroy {
	private timer: NodeJS.Timeout | null = null;
	private busy = false;
	private readonly log = new Logger(FamilyChecks.name);
	history: CheckHistory = CHECKS;
	/** One address's answer; tests stand in for it. */
	probe = probe;
	now: () => number = Date.now;

	constructor(
		private readonly projects: ProjectsService,
		private readonly runner: RunnerClient,
		private readonly alerts: LocalAlerts,
		private readonly agents: AgentRegistry,
		private readonly store: ConsoleStore,
	) {}

	onModuleInit(): void {
		if (process.env['CONSOLE_COLLECT'] === 'off') return;
		this.timer = setInterval(() => void this.tick(), EVERY_MS);
		this.timer.unref();
	}

	onModuleDestroy(): void {
		if (this.timer) clearInterval(this.timer);
		this.history.flush();
	}

	/** The enrolled agents (environment, server, when each last sent). */
	agentRows(): AgentRow[] {
		return this.store
			.db()
			.prepare('SELECT environment, server, last_at FROM agents ORDER BY environment, server')
			.all() as unknown as AgentRow[];
	}

	/** An environment's servers in one beat: none enrolled is nothing to check; any agent that sends passes. */
	serversBeat(env: string, rows: AgentRow[], now: number): CheckBeat | null {
		const mine = rows.filter((r) => r.environment === env);
		if (!mine.length) return null;
		return mine.some((r) => r.last_at !== null && now - Date.parse(r.last_at) <= LIVE_MS) ? 'ok' : 'failed';
	}

	/** Each server's nightly backup from its latest frame: the last one that finished, and the last that failed. */
	backups(): void {
		for (const f of this.agents.frames()) {
			const b = f.backup;
			if (!b) continue;
			const key = `${f.environment}/${f.server}`;
			if (b.lastAt) this.history.recordBackup(key, { at: b.lastAt, ok: true, reason: null });
			if (b.failedAt) this.history.recordBackup(key, { at: b.failedAt, ok: false, reason: b.reason });
		}
	}

	async tick(): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		try {
			const at = this.now();
			const repos = this.projects.view().projects.flatMap((p) => p.repositories);
			const urls = [...new Set(repos.flatMap((r) => uptimeTargets(r).map((t) => t.url)))];
			await Promise.all(
				urls.map(async (url) => this.history.record(uptimeCheckId(url), uptimeBeat(await this.probe(url)), at)),
			);
			const [docker, shop] = await Promise.all([
				this.runner.call<DockerSnapshot>('GET', '/docker', undefined, 30_000).catch(() => null),
				this.runner.call<ShopHealth>('GET', '/shop-health', undefined, 15_000).catch(() => null),
			]);
			const stack = shop ? stackBeat(shop.stack) : 'none';
			// This computer's shop: the stack's API when it runs, else the one pnpm dev serves (Overview's Local card).
			const shopHere = shop ? stackBeat(shop.stack ?? shop.dev) : 'none';
			this.history.record(LOCAL_STACK_CHECK, stack, at);
			this.history.record(CONTAINERS_CHECK, containersBeat(docker), at);
			for (const part of healthParts(docker, shop)) this.history.record(part.id, part.beat, at);
			const open = this.alerts.firing();
			this.history.record(
				ALERTS_CHECK,
				!open.length ? 'ok' : open.some((a) => a.level === 'red') ? 'failed' : 'slow',
				at,
			);
			const rows = this.agentRows();
			for (const env of new Set(repos.flatMap((r) => r.environments))) {
				const beat = env.cloudId === null ? shopHere : this.serversBeat(env.name, rows, at);
				if (beat) this.history.record(environmentCheckId(env.name), beat, at);
			}
			this.backups();
		} catch (err) {
			// A check that throws (the console's database locked, a disk fault) ends this minute's checks only: the
			// next minute runs again, and the console API keeps running.
			this.log.warn(`The minute’s checks stopped: ${(err as Error).message}`);
		} finally {
			this.busy = false;
		}
	}
}
