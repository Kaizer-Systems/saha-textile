import { Injectable, type OnModuleDestroy, type OnModuleInit, Optional } from '@nestjs/common';
import {
	DEPLOY_WORKFLOW,
	type Project,
	type PushMessage,
	type Repository,
	SERVER_TARGETS,
	type ServerTarget,
	serverTargetOf,
} from '@saha-textile/release-console-contracts';

import { type PushKindId, pushKind } from './push-kinds.js';
import { PushService } from './push.service.js';
import { inQuietHours } from './wording.js';
import { AgentRegistry } from '../agents/agent-registry.js';
import { DevicesStore } from '../devices/devices-store.js';
import { LayoutsService } from '../layouts/layouts.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import { ConsoleStore } from '../store/console-store.js';
import { type JsonAnswer, arr, getJson, num, rec, str } from '../vendors/http.js';

import type { DatabaseSync } from 'node:sqlite';

/** How often the console looks for deploy runs and the weekly list. */
export const EVENTS_MS = 60_000;
/** Deploy runs older than this are history, never news (a first start sends nothing old). */
export const FRESH_MS = 6 * 3_600_000;
/** How often certificates are read: four times a day. */
export const CERTS_MS = 6 * 3_600_000;
/** A certificate this close to its end is pushed (D2.8: "certificate within 14 days"). */
export const CERT_DAYS = 14;
/** A server is "not answering" once its health check failed this many looks in a row (a minute apart). */
export const DOWN_AFTER = 2;
/** How often each environment's API address (its GitHub environment's `API_HOST`) is read again. */
export const HOST_MS = 10 * 60_000;
/** A warning or info held through quiet hours is still sent within this; older ones are dropped. */
export const HOLD_MS = 12 * 3_600_000;
const DAY_MS = 86_400_000;

/** Events seen, so each is pushed once, across restarts (and moves: the table travels with the copy). */
const TABLE = `CREATE TABLE IF NOT EXISTS push_events (
	id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL,
	at TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0
);`;

const GH = 'https://api.github.com';
const CF = 'https://api.cloudflare.com/client/v4';
const GH_HEADERS = { 'x-github-api-version': '2022-11-28' };

/** The reads the events make; tests stand in for them. */
export interface EventsHttp {
	get(url: string, key: string, headers?: Record<string, string>): Promise<JsonAnswer>;
	/** A job's log as text, or null. */
	log(url: string, key: string): Promise<string | null>;
	/** Whether an address answers 2xx within 10 seconds (the shop's own health check, through Cloudflare). */
	health(url: string): Promise<boolean>;
}
async function jobLog(url: string, key: string): Promise<string | null> {
	const res = await fetch(url, {
		headers: { authorization: `Bearer ${key}`, 'user-agent': 'release-console', ...GH_HEADERS },
		redirect: 'follow',
		signal: AbortSignal.timeout(20_000),
	}).catch(() => null);
	return res?.ok ? res.text() : null;
}
async function health(url: string): Promise<boolean> {
	const res = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'manual' }).catch(() => null);
	return !!res?.ok;
}
const live: EventsHttp = { get: getJson, log: jobLog, health };

/** One event to push: its own id (pushed once), its kind, the words a lock screen may show, and where a tap opens. */
export interface PushEvent {
	id: string;
	kind: PushKindId;
	/** "Production", "Layouts", "Certificates": the first half of the title. */
	where: string;
	body: string;
	url: string;
}

/** A deploy.yml run's state, as an event: waiting, finished, done or failed; null for one still running. */
export function deployState(
	run: Record<string, unknown>,
): { state: 'waiting' | 'finished' | 'failed'; rollback: boolean } | null {
	const title = str(run['display_title']);
	const rollback = title.startsWith('Roll back ');
	if (!rollback && !title.startsWith('Deploy ')) return null;
	if (str(run['status']) === 'waiting') return { state: 'waiting', rollback };
	if (str(run['status']) !== 'completed') return null;
	if (str(run['conclusion']) === 'success') return { state: 'finished', rollback };
	if (str(run['conclusion']) === 'failure') return { state: 'failed', rollback };
	return null;
}

/**
 * Whether a failed deploy stopped in its backup: deploy.sh backs production up before it pulls (backup.sh prints
 * "Backing up …" and, when done, "Backup finished: <stamp>"), and stops when the backup fails.
 */
export const backupFailed = (log: string): boolean => /Backing up /.test(log) && !/Backup finished: /.test(log);

/** Monday of a moment's week in a time zone, as `2026-12-07`, and whether that week's list is due (Monday 09:00). */
export function weekOf(now: number, timeZone: string): { week: string; due: boolean } {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat('en-GB', {
			timeZone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			weekday: 'short',
			hour: '2-digit',
			hourCycle: 'h23',
		})
			.formatToParts(new Date(now))
			.map((p) => [p.type, p.value]),
	) as Record<string, string>;
	const back = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts['weekday'] as string);
	const day = Date.UTC(Number(parts['year']), Number(parts['month']) - 1, Number(parts['day']));
	const week = new Date(day - back * DAY_MS).toISOString().slice(0, 10);
	return { week, due: back > 0 || Number(parts['hour']) >= 9 };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The pushes that are not alerts (brief D2.8, D5): a server not answering its health check (deploy.yml's own check,
 * through Cloudflare); a deploy waiting for approval, finished, failed or stopped in its backup, and a rollback done,
 * from the GitHub deploy runs the console already reads; a certificate within 14 days,
 * from the Cloudflare edge's own certificates; and, each Monday from 09:00, the weekly list of accepted layout
 * warnings; and a server's nightly backup that failed, from its agent's frame (first-boot part backup, the lead's
 * 7 Dec follow-up). Each is pushed once (its id is kept), with its level from the one list of push kinds; warnings and info
 * wait while it is quiet hours, critical always comes through.
 */
@Injectable()
export class PushEvents implements OnModuleInit, OnModuleDestroy {
	http: EventsHttp = live;
	private timer: ReturnType<typeof setInterval> | null = null;
	private running = false;
	private ready: DatabaseSync | null = null;
	private certsAt = 0;
	/** Each environment's API address, read now and then: `owner/repo target` → host, and when. */
	private readonly hosts = new Map<string, { host: string | null; at: number }>();
	/** Failed health checks in a row, and when the first failed: `owner/repo target` → state. */
	private readonly down = new Map<string, { count: number; since: number }>();

	constructor(
		private readonly store: ConsoleStore,
		private readonly projects: ProjectsService,
		private readonly push: PushService,
		private readonly devices: DevicesStore,
		private readonly layouts: LayoutsService,
		// The agents' frames carry each server's nightly backup state; optional so the events run without agents.
		@Optional() private readonly agents?: AgentRegistry,
	) {}

	onModuleInit(): void {
		this.timer = setInterval(() => void this.tick(), EVENTS_MS);
		this.timer.unref();
	}

	onModuleDestroy(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	private db(): DatabaseSync {
		const db = this.store.db();
		if (this.ready !== db) {
			db.exec(TABLE);
			this.ready = db;
		}
		return db;
	}

	/** Keeps an event once; answers whether it is new. */
	note(e: PushEvent, now: number): boolean {
		const title = `${e.where} · ${pushKind(e.kind).level}`;
		return (
			Number(
				this.db()
					.prepare(
						'INSERT OR IGNORE INTO push_events (id, kind, title, body, url, at) VALUES (?, ?, ?, ?, ?, ?)',
					)
					.run(e.id, e.kind, title, e.body, e.url, new Date(now).toISOString()).changes,
			) > 0
		);
	}

	/** Looks for new events, then sends what may go now. One run at a time. */
	async tick(now = Date.now()): Promise<void> {
		if (this.running) return;
		this.running = true;
		try {
			for (const { project, repo } of this.repositories()) {
				await this.deploys(project, repo, now).catch(() => undefined);
				await this.health(project, repo, now).catch(() => undefined);
				if (now - this.certsAt >= CERTS_MS) await this.certificates(project, repo, now).catch(() => undefined);
			}
			if (now - this.certsAt >= CERTS_MS) this.certsAt = now;
			this.backups(now);
			await this.weekly(now).catch(() => undefined);
			await this.flush(now);
		} finally {
			this.running = false;
		}
	}

	private repositories(): { project: Project; repo: Repository }[] {
		return this.store.read().projects.flatMap((project) => project.repositories.map((repo) => ({ project, repo })));
	}

	/** The repository's server environments by deploy target: the words a push names it by. */
	private static targets(repo: Repository): Map<ServerTarget, string> {
		const out = new Map<ServerTarget, string>();
		for (const e of repo.environments) {
			const target = e.cloudId === null ? null : serverTargetOf(e.name);
			if (target) out.set(target, e.label);
		}
		return out;
	}

	private async githubKey(project: Project, repo: Repository): Promise<string | null> {
		const ref = project.keys.find((k) => k.id === repo.sourceCode.keyId);
		return ref ? this.projects.valueOf(ref) : null;
	}

	/** The deploy runs of one repository: each state of each recent run, once. */
	private async deploys(project: Project, repo: Repository, now: number): Promise<void> {
		const targets = PushEvents.targets(repo);
		if (repo.sourceCode.vendor !== 'github' || targets.size === 0) return;
		const key = await this.githubKey(project, repo);
		if (!key) return;
		const base = `${GH}/repos/${repo.sourceCode.repository}`;
		const answer = await this.http.get(
			`${base}/actions/workflows/${DEPLOY_WORKFLOW}/runs?per_page=20`,
			key,
			GH_HEADERS,
		);
		if (answer.status >= 400) return;
		for (const run of arr(rec(answer.body)['workflow_runs']).map(rec)) {
			const state = deployState(run);
			if (!state || now - Date.parse(str(run['updated_at'])) > FRESH_MS) continue;
			const target = (Object.keys(SERVER_TARGETS) as ServerTarget[]).find((t) =>
				str(run['display_title']).includes(` ${t} `),
			);
			const label = target ? targets.get(target) : undefined;
			if (!label) continue;
			const id = `deploy-${num(run['id'])}-${state.state}`;
			if (this.db().prepare('SELECT 1 FROM push_events WHERE id = ?').get(id)) continue;
			const url = `/p/${project.id}/r/${repo.id}/deploy`;
			const what = state.rollback ? 'rollback' : 'deploy';
			let kind: PushKindId;
			let body: string;
			if (state.state === 'waiting') {
				kind = 'deploy-waiting';
				body = 'A deploy is waiting for your approval.';
			} else if (state.state === 'finished') {
				kind = state.rollback ? 'rollback-done' : 'deploy-finished';
				body = state.rollback ? 'A rollback is done.' : 'A deploy finished.';
			} else {
				kind = 'deploy-failed';
				body = `A ${what} failed.`;
				if (!state.rollback && (await this.stoppedInBackup(base, num(run['id']), key))) {
					kind = 'backup-failed';
					body = 'The backup before a deploy failed, so the deploy stopped.';
				}
			}
			this.note({ id, kind, where: capital(label), body, url }, now);
		}
	}

	/**
	 * Each server environment's health, as deploy.yml checks it after a deploy: its API through Cloudflare
	 * (`https://<API_HOST>/health/live`, API_HOST from the repository's GitHub environment). Not answering twice in a
	 * row is "server not answering", pushed once per outage; answering again ends it.
	 */
	private async health(project: Project, repo: Repository, now: number): Promise<void> {
		const targets = PushEvents.targets(repo);
		if (repo.sourceCode.vendor !== 'github' || targets.size === 0) return;
		const key = await this.githubKey(project, repo);
		if (!key) return;
		for (const [target, label] of targets) {
			const where = `${repo.sourceCode.repository} ${target}`;
			let known = this.hosts.get(where);
			if (!known || now - known.at >= HOST_MS) {
				const v = await this.http.get(
					`${GH}/repos/${repo.sourceCode.repository}/environments/${target}/variables/API_HOST`,
					key,
					GH_HEADERS,
				);
				const host = v.status < 400 ? str(rec(v.body)['value']).trim() : '';
				known = { host: /^[a-z0-9.-]+$/i.test(host) ? host : null, at: now };
				this.hosts.set(where, known);
			}
			if (!known.host) continue;
			if (await this.http.health(`https://${known.host}/health/live`)) {
				this.down.delete(where);
				continue;
			}
			const state = this.down.get(where) ?? { count: 0, since: now };
			state.count += 1;
			this.down.set(where, state);
			if (state.count < DOWN_AFTER) continue;
			this.note(
				{
					id: `down-${repo.id}-${target}-${new Date(state.since).toISOString().slice(0, 16)}`,
					kind: 'server-down',
					where: capital(label),
					body: 'A server is not answering health checks.',
					url: `/p/${project.id}/r/${repo.id}/fleet`,
				},
				now,
			);
		}
	}

	/** Whether the run's failed job stopped in its backup (its log says so). */
	private async stoppedInBackup(base: string, run: number, key: string): Promise<boolean> {
		const jobs = await this.http.get(`${base}/actions/runs/${run}/jobs?per_page=100`, key, GH_HEADERS);
		const failed = arr(rec(jobs.body)['jobs'])
			.map(rec)
			.find((j) => str(j['conclusion']) === 'failure');
		if (!failed) return false;
		const log = await this.http.log(`${base}/actions/jobs/${num(failed['id'])}/logs`, key);
		return log !== null && backupFailed(log);
	}

	/** The edge's certificates (Cloudflare's own edge certificates and origin certificates) near their end, once each. */
	private async certificates(project: Project, repo: Repository, now: number): Promise<void> {
		const edge = repo.edge.find((e) => e.vendor === 'cloudflare');
		const refs = project.keys.filter((k) => edge?.keyIds.includes(k.id));
		const ref = refs.find((k) => k.kind === 'cf-read') ?? refs.find((k) => k.kind === 'cf-change');
		const key = ref ? await this.projects.valueOf(ref) : null;
		if (!edge || !key) return;
		for (const name of edge.zones ?? []) {
			const zone = rec(
				arr(rec((await this.http.get(`${CF}/zones?name=${encodeURIComponent(name)}`, key)).body)['result'])[0],
			);
			const id = str(zone['id']);
			if (!id) continue;
			const packs = arr(
				rec((await this.http.get(`${CF}/zones/${id}/ssl/certificate_packs?status=all`, key)).body)['result'],
			);
			const origin = arr(rec((await this.http.get(`${CF}/certificates?zone_id=${id}`, key)).body)['result']);
			const ends = [
				...packs.flatMap((p) =>
					arr(rec(p)['certificates']).map((c) => [str(rec(c)['id']), str(rec(c)['expires_on'])]),
				),
				...origin.map((c) => [str(rec(c)['id']), str(rec(c)['expires_on'])]),
			];
			for (const [certId, end] of ends) {
				const left = Date.parse(end as string) - now;
				if (!(left > 0 && left <= CERT_DAYS * DAY_MS)) continue;
				this.note(
					{
						id: `cert-${certId}-${(end as string).slice(0, 10)}`,
						kind: 'certificate',
						where: 'Certificates',
						body: `A certificate of ${name} expires within ${CERT_DAYS} days.`,
						url: `/p/${project.id}/r/${repo.id}/cfssl`,
					},
					now,
				);
			}
		}
	}

	/**
	 * A server's nightly backup that failed (first-boot part backup writes status/last-backup-failed, which its agent
	 * sends): "backup failed", once per failure (by the time it failed), while that failure is under a day old.
	 */
	private backups(now: number): void {
		for (const frame of this.agents?.frames() ?? []) {
			const backup = frame.backup;
			if (!backup?.failedAt || now - Date.parse(backup.failedAt) > DAY_MS) continue;
			const place = this.repositories().flatMap(({ project, repo }) =>
				repo.environments.filter((e) => e.name === frame.environment).map((env) => ({ project, repo, env })),
			)[0];
			this.note(
				{
					id: `backup-${frame.environment}-${frame.server}-${backup.failedAt}`,
					kind: 'backup-failed',
					where: capital(place?.env.label ?? frame.environment),
					body: `The nightly backup on ${frame.server} failed${backup.reason ? `: ${backup.reason}` : '.'}`.slice(
						0,
						240,
					),
					url: place ? `/p/${place.project.id}/r/${place.repo.id}/fleet` : '/',
				},
				now,
			);
		}
	}

	/** Each Monday from 09:00 (the owner's time zone), the layouts' accepted warnings still open, once a week. */
	private async weekly(now: number): Promise<void> {
		const { week, due } = weekOf(now, this.devices.quiet().timeZone);
		const id = `accepted-${week}`;
		if (!due || this.db().prepare('SELECT 1 FROM push_events WHERE id = ?').get(id)) return;
		const counts: string[] = [];
		let total = 0;
		let url = '/';
		for (const { project, repo } of this.repositories()) {
			for (const e of repo.environments) {
				if (e.cloudId === null || !serverTargetOf(e.name)) continue;
				const view = await this.layouts.view(project.id, repo.id, e.name);
				if (view.state !== 'ok') continue;
				const open = (view.data.plan.plan?.findings ?? []).filter((f) => f.accepted).length;
				if (open === 0) continue;
				total += open;
				counts.push(`${e.label} ${open}`);
				url = `/p/${project.id}/r/${repo.id}/layout`;
			}
		}
		if (total === 0) return;
		this.note(
			{
				id,
				kind: 'accepted-warnings',
				where: 'Layouts',
				body: `${total} accepted layout warning${total === 1 ? ' is' : 's are'} still open (${counts.join(', ')}).`,
				url,
			},
			now,
		);
	}

	/** Sends every kept event not sent yet: critical at once, the rest once quiet hours end, nothing older than 12 h. */
	async flush(now = Date.now()): Promise<void> {
		const rows = this.db()
			.prepare('SELECT id, kind, title, body, url, at FROM push_events WHERE sent = 0 ORDER BY at')
			.all() as unknown as {
			id: string;
			kind: PushKindId;
			title: string;
			body: string;
			url: string;
			at: string;
		}[];
		const quiet = inQuietHours(this.devices.quiet(), now);
		for (const e of rows) {
			const { level } = pushKind(e.kind);
			if (now - Date.parse(e.at) > HOLD_MS) {
				this.db().prepare('UPDATE push_events SET sent = 2 WHERE id = ?').run(e.id);
				continue;
			}
			if (level !== 'critical' && quiet) continue;
			const message: PushMessage = {
				v: 1,
				kind: 'show',
				tag: `event-${e.id}`.slice(0, 64),
				title: e.title,
				body: e.body,
				level,
				url: e.url,
				actions: ['open'],
				token: null,
				badge: 0,
				quiet: false,
			};
			await this.push.broadcast(message);
			this.db().prepare('UPDATE push_events SET sent = 1 WHERE id = ?').run(e.id);
		}
		this.db()
			.prepare('DELETE FROM push_events WHERE at < ?')
			.run(new Date(now - 60 * DAY_MS).toISOString());
	}
}
