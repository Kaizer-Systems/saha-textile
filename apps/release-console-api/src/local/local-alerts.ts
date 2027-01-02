import { Injectable, NotFoundException } from '@nestjs/common';
import {
	ALERT_RULES,
	indiaClock,
	type Alert,
	type AlertRule,
	type AlertRuleState,
	type AlertsView,
	type DockerSnapshot,
	type Job,
	type MacSnapshot,
	type Project,
} from '@saha-textile/release-console-contracts';

import { india } from '../products/kit.js';
import { Deliveries, type Told } from '../push/deliveries.js';
import { ConsoleStore } from '../store/console-store.js';

/** One thing wrong right now. */
export interface Finding {
	rule: AlertRule;
	subject: string;
	level: 'amber' | 'red';
	title: string;
	detail: string;
}

export interface Readings {
	mac: MacSnapshot | null;
	docker: DockerSnapshot | null;
	/** False when the Mac helper did not answer this time. */
	helper: boolean;
	jobs: Job[] | null;
	projects: Project[];
	/** Requests and server errors of the last 5 minutes from the edge's log; null without one. */
	requests?: { total: number; serverErrors: number } | null;
}

const GB = 1024 ** 3;
const DAY_MS = 86_400_000;
const KEEP_MS = 7 * DAY_MS;

/** The rules as the Alerts screen lists them; `errors-rising` waits for the edge's request log. */
export const RULES: Record<AlertRule, Omit<AlertRuleState, 'state' | 'note'>> = {
	disk: {
		rule: 'disk',
		label: 'Start-up disk filling',
		watches: 'this Mac',
		firesWhen: 'over 85% used (red over 95%)',
		sendsTo: 'Attention and this screen',
	},
	'container-down': {
		rule: 'container-down',
		label: 'A container stopped',
		watches: 'Docker on this Mac',
		firesWhen: 'a stack container stops or fails its health check for 30 s while the stack runs',
		sendsTo: 'Attention and this screen',
	},
	'helper-down': {
		rule: 'helper-down',
		label: 'Mac helper silent',
		watches: 'the console',
		firesWhen: 'no answer for 1 minute',
		sendsTo: 'Attention and this screen',
	},
	'run-failed': {
		rule: 'run-failed',
		label: 'Local run failed',
		watches: 'Live deploy',
		firesWhen: 'the latest local pipeline run failed',
		sendsTo: 'Attention and this screen',
	},
	'key-expiring': {
		rule: 'key-expiring',
		label: 'Key expiring',
		watches: 'Connections',
		firesWhen: 'a linked key expires within 14 days, has expired, or fails its check',
		sendsTo: 'Attention and this screen',
	},
	'errors-rising': {
		rule: 'errors-rising',
		label: 'Errors rising',
		watches: 'the edge’s request log',
		firesWhen: 'server errors over 5% of requests for 5 minutes',
		sendsTo: 'Attention and this screen',
	},
	// A server's own rules, judged from its agent's frames (agents/fleet-rules.ts, brief D1).
	'container-restarting': {
		rule: 'container-restarting',
		label: 'Container restarting',
		watches: 'each server’s agent',
		firesWhen: 'a container restarts (open for 10 minutes after the last restart)',
		sendsTo: 'Attention and this screen',
	},
	'container-unhealthy': {
		rule: 'container-unhealthy',
		label: 'Container unhealthy',
		watches: 'each server’s agent',
		firesWhen: 'a container fails its health check for over 1 minute',
		sendsTo: 'Attention and this screen',
	},
	'container-memory': {
		rule: 'container-memory',
		label: 'Container memory',
		watches: 'each server’s agent',
		firesWhen: 'a container uses over 90% of its memory limit (red over 97%)',
		sendsTo: 'Attention and this screen',
	},
	'server-disk': {
		rule: 'server-disk',
		label: 'Server disk filling',
		watches: 'each server’s agent',
		firesWhen: 'over 85% used (red over 95%)',
		sendsTo: 'Attention and this screen',
	},
	'server-clock': {
		rule: 'server-clock',
		label: 'Server clock off',
		watches: 'each server’s agent',
		firesWhen:
			'chrony finds its clock over 500 ms slow or fast, or for 3 minutes nothing vouches for it: no report, no answer from chrony, or no time server',
		sendsTo: 'Attention and this screen',
	},
	'server-out': {
		rule: 'server-out',
		label: 'Server out of rotation',
		watches: 'the servers’ health watchers',
		firesWhen:
			'two watchers see a server fail for 30 s and take its addresses out of Cloudflare; ends when it is back',
		sendsTo: 'Attention and this screen',
	},
	'server-kept': {
		rule: 'server-kept',
		label: 'Unwell server kept in',
		watches: 'the servers’ health watchers',
		firesWhen: 'two watchers see a server fail, but it holds a name’s last address and stays in',
		sendsTo: 'Attention and this screen',
	},
	'agent-silent': {
		rule: 'agent-silent',
		label: 'Agent silent',
		watches: 'the console',
		firesWhen: 'a server’s agent sends nothing for over 2 minutes',
		sendsTo: 'Attention and this screen',
	},
};

/** The rules judged from server agents' frames rather than from this computer's readings. */
const AGENT_JUDGED = new Set<AlertRule>([
	'container-restarting',
	'container-unhealthy',
	'container-memory',
	'server-disk',
	'agent-silent',
	'server-clock',
	'server-out',
	'server-kept',
]);

/** How many 5-second checks in a row a finding needs before it fires (this computer's rules only). */
const NEEDS: Partial<Record<AlertRule, number>> = {
	disk: 1,
	'container-down': 6,
	'helper-down': 12,
	'run-failed': 1,
	'key-expiring': 1,
	'errors-rising': 1,
};

const pct = (part: number, whole: number) => Math.round((part / whole) * 100);
const gb = (bytes: number) => `${(bytes / GB).toFixed(1)} GB`;
const short = (name: string) => name.replace(/^saha-textile-(stack-)?/, '').replace(/-1$/, '');

/** What is wrong now, and which rules could be judged from these readings. */
export function findings(r: Readings): { found: Finding[]; judged: Set<AlertRule> } {
	const found: Finding[] = [];
	const judged = new Set<AlertRule>(['helper-down', 'key-expiring']);
	if (!r.helper)
		found.push({
			rule: 'helper-down',
			subject: 'Mac helper',
			level: 'red',
			title: 'The Mac helper is not answering',
			detail: 'This Mac’s figures, Docker and local runs are unknown until it answers.',
		});

	if (r.mac?.disk) {
		judged.add('disk');
		const { used, total, free } = r.mac.disk;
		const p = pct(used, total);
		if (p >= 85)
			found.push({
				rule: 'disk',
				subject: 'start-up disk',
				level: p >= 95 ? 'red' : 'amber',
				title: `Start-up disk ${p}% full`,
				detail: `${gb(free)} free of ${gb(total)}.`,
			});
	}

	if (r.docker) {
		judged.add('container-down');
		const stack = r.docker.containers.filter((c) => c.name.startsWith('saha-textile-stack-'));
		if (stack.some((c) => c.state === 'running'))
			for (const c of stack) {
				const unhealthy = c.status.includes('unhealthy');
				if (c.state !== 'running' || unhealthy)
					found.push({
						rule: 'container-down',
						subject: c.name,
						level: 'red',
						title: `${short(c.name)} ${unhealthy ? 'fails its health check' : `is ${c.state}`}`,
						detail: c.status,
					});
			}
	}

	if (r.jobs) {
		judged.add('run-failed');
		const last = r.jobs
			.filter((j) => j.kind === 'pipeline')
			.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
		if (last?.status === 'failed')
			found.push({
				rule: 'run-failed',
				subject: last.id,
				level: 'amber',
				title: 'The latest local run failed',
				detail: `${last.label}${last.finishedAt ? `, ended ${indiaClock(last.finishedAt)}` : ''}.`,
			});
	}

	if (r.requests) {
		judged.add('errors-rising');
		const { total, serverErrors } = r.requests;
		if (total >= 20 && serverErrors / total > 0.05)
			found.push({
				rule: 'errors-rising',
				subject: 'local stack',
				level: serverErrors / total > 0.2 ? 'red' : 'amber',
				title: `Server errors at ${Math.round((serverErrors / total) * 100)}% of requests`,
				detail: `${serverErrors} of ${total} requests in the last 5 minutes answered 5xx.`,
			});
	}

	for (const p of r.projects)
		for (const k of p.keys) {
			if (k.state !== 'expiring' && k.state !== 'expired' && k.state !== 'failed') continue;
			found.push({
				rule: 'key-expiring',
				subject: `${p.id}:${k.id}`,
				level: k.state === 'expiring' ? 'amber' : 'red',
				title: `${p.name} · ${k.label} ${k.state === 'failed' ? 'fails its check' : k.state === 'expired' ? 'has expired' : 'expires soon'}`,
				detail: k.expiresAt ? `Expiry ${india(k.expiresAt).slice(0, 10)}.` : k.note || 'See Connections.',
			});
		}
	return { found, judged };
}

interface AlertRow {
	id: number;
	rule: string;
	subject: string;
	level: string;
	title: string;
	detail: string;
	fired_at: string;
	resolved_at: string | null;
	acknowledged_at?: string | null;
	snoozed_until?: string | null;
}

const toAlert = (r: AlertRow, deliveries: Alert['deliveries'] = []): Alert => ({
	id: r.id,
	rule: r.rule as AlertRule,
	subject: r.subject,
	level: r.level === 'red' ? 'red' : 'amber',
	title: r.title,
	detail: r.detail,
	firedAt: r.fired_at,
	resolvedAt: r.resolved_at,
	acknowledgedAt: r.acknowledged_at ?? null,
	snoozedUntil: r.snoozed_until ?? null,
	deliveries,
});

/**
 * Local alerts: the rules above, checked on every reading of the stats collector. An alert fires
 * once its finding has held long enough, ends when the finding is gone, and stays listed for 7
 * days after it ends. Rules that a reading cannot judge (no answer from the helper) keep their state.
 */
@Injectable()
export class LocalAlerts {
	private readonly streak = new Map<string, number>();
	private checkedAt: string | null = null;
	private requestLog = false;
	/** Which devices each alert was pushed to, and where it was acknowledged (D2.6 timeline). */
	private readonly deliveries: Deliveries;

	constructor(private readonly store: ConsoleStore) {
		this.deliveries = new Deliveries(store);
	}

	/** Rows as alerts, each with its deliveries. */
	private told(rows: AlertRow[]): Alert[] {
		const each = this.deliveries.of(rows.map((r) => r.id));
		return rows.map((r) => toAlert(r, each.get(r.id)));
	}

	evaluate(r: Readings, now = Date.now()): void {
		if (r.requests) this.requestLog = true;
		const at = new Date(now).toISOString();
		this.store.step(() => this.judge(findings(r), at, new Date(now - KEEP_MS).toISOString()));
		this.checkedAt = at;
	}

	/** Alerts that start, change and end with one reading; those that ended before `until` are let go. */
	private judge({ found, judged }: ReturnType<typeof findings>, at: string, until: string): void {
		const db = this.store.db();
		const open = db.prepare('SELECT * FROM alerts WHERE resolved_at IS NULL').all() as unknown as AlertRow[];
		const seen = new Set<string>();
		for (const f of found) {
			const key = `${f.rule}|${f.subject}`;
			seen.add(key);
			const n = (this.streak.get(key) ?? 0) + 1;
			this.streak.set(key, n);
			if (n < (NEEDS[f.rule] as number)) continue;
			const row = open.find((a) => a.rule === f.rule && a.subject === f.subject);
			if (row)
				db.prepare('UPDATE alerts SET level = ?, title = ?, detail = ? WHERE id = ?').run(
					f.level,
					f.title,
					f.detail,
					row.id,
				);
			else
				db.prepare(
					'INSERT INTO alerts (rule, subject, level, title, detail, fired_at) VALUES (?, ?, ?, ?, ?, ?)',
				).run(f.rule, f.subject, f.level, f.title, f.detail, at);
		}
		for (const key of [...this.streak.keys()])
			if (!seen.has(key) && judged.has(key.split('|')[0] as AlertRule)) this.streak.delete(key);
		for (const a of open)
			if (judged.has(a.rule as AlertRule) && !seen.has(`${a.rule}|${a.subject}`))
				db.prepare('UPDATE alerts SET resolved_at = ? WHERE id = ?').run(at, a.id);
		db.prepare('DELETE FROM alerts WHERE resolved_at IS NOT NULL AND resolved_at < ?').run(until);
	}

	/**
	 * Someone has seen an open alert (D2.6 Acknowledge): it is listed as seen from now on, and, when it is known, on
	 * which device and how (the timeline's "acknowledged on iPhone · Face ID").
	 */
	acknowledge(id: number, now = Date.now(), by: { device: Told; method: string | null } | null = null): Alert {
		const at = new Date(now).toISOString();
		return this.store.step(() => {
			const done = this.store
				.db()
				.prepare(
					'UPDATE alerts SET acknowledged_at = ? WHERE id = ? AND resolved_at IS NULL AND acknowledged_at IS NULL',
				)
				.run(at, id);
			if (Number(done.changes) > 0 && by) this.deliveries.acknowledged(id, by.device, by.method, at);
			return this.one(id);
		});
	}

	/** Keeps an open alert out of Attention and the badges for a while (D2.6 Snooze 1 h). */
	snooze(id: number, minutes: number, now = Date.now()): Alert {
		this.store
			.db()
			.prepare('UPDATE alerts SET snoozed_until = ? WHERE id = ? AND resolved_at IS NULL')
			.run(new Date(now + minutes * 60_000).toISOString(), id);
		return this.one(id);
	}

	private one(id: number): Alert {
		const row = this.store.db().prepare('SELECT * FROM alerts WHERE id = ?').get(id) as unknown as
			AlertRow | undefined;
		if (!row) throw new NotFoundException('No such alert.');
		return this.told([row])[0] as Alert;
	}

	firing(): Alert[] {
		const rows = this.store
			.db()
			.prepare('SELECT * FROM alerts WHERE resolved_at IS NULL ORDER BY fired_at DESC')
			.all() as unknown as AlertRow[];
		return this.told(rows);
	}

	view(): AlertsView {
		const firing = this.firing();
		const recent = this.told(
			this.store
				.db()
				.prepare('SELECT * FROM alerts WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC LIMIT 50')
				.all() as unknown as AlertRow[],
		);
		const agents = (this.store.db().prepare('SELECT COUNT(*) AS n FROM agents').get() as { n: number }).n > 0;
		const rules = ALERT_RULES.map((rule): AlertRuleState => {
			if (rule === 'errors-rising' && !this.requestLog)
				return {
					...RULES[rule],
					state: 'waiting',
					note: 'Starts once the local stack’s edge is running and has served requests.',
				};
			if (AGENT_JUDGED.has(rule) && !agents)
				return { ...RULES[rule], state: 'waiting', note: 'Starts once a server’s agent is enrolled.' };
			return { ...RULES[rule], state: firing.some((a) => a.rule === rule) ? 'firing' : 'ok', note: null };
		});
		return { checkedAt: this.checkedAt, rules, firing, recent };
	}
}
