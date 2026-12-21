import { join } from 'node:path';

import {
	SCALER_PARTS,
	SERVICE_OF_PART,
	scalerCopiesSchema,
	scalerScaleRecordSchema,
	scalerTrafficSchema,
	scalingRulesSchema,
	type ScalerActivity,
	type ScalerAlert,
	type ScalerCopies,
	type ScalerCopy,
	type ScalerDecision,
	type ScalerPart,
	type ScalerPartState,
	type ScalerState,
	type ScalerTraffic,
	type ScalingRules,
} from '@saha-textile/release-console-contracts/scaler';

import { CheckBook, READY_ROUTE, probe, trafficMoves, type CheckResult } from './checks.js';
import type { EdgeFigures } from './edge.js';
import { type Io, readJson } from './io.js';
import { type OpsReader, edgeConnections } from './ops.js';
import { RequestDesk } from './requests.js';
import { type LastChange, Sustained, decide } from './rules.js';
import type { Paths } from './settings.js';
import { type CpuSample, type SystemReader, cpuPctBetween } from './system.js';
import { type WatchClient, Watcher } from './watch.js';

const MINUTE = 60_000;
/** Alerts kept in the state: the last hour's. */
const ALERTS_KEPT_MS = 60 * MINUTE;
/** The same alert for the same part is not raised again within this time. */
const ALERT_REPEAT_MS = 15 * MINUTE;
/** Activity files kept on the server, one per day. */
export const ACTIVITY_DAYS = 7;

const PART_OF_SERVICE = new Map(SCALER_PARTS.map((part) => [SERVICE_OF_PART[part], part]));

export interface ScalerDeps {
	paths: Paths;
	io: Io;
	fetch: typeof fetch;
	now: () => number;
	system: SystemReader;
	edge: EdgeFigures;
	ops: OpsReader;
	/** The servers' health watchers' routes on the operations address (R3-E d); null without the ops key. */
	watch: WatchClient | null;
	edgeStatusUrl: string;
	log: (text: string) => void;
}

/**
 * The on-server scaler's work (droplet brief SC7 a, R2-A): every 5 s it checks every copy at its ready address and asks
 * the host helper to take a failing one out of traffic or put a healthy one back; every `every` seconds it decides each
 * part's copies within the layout's scaling block and asks for a scale (mode on) or only writes what it would do
 * (watch). Its watcher checks the other servers every 10 s and takes an unwell one out of Cloudflare's rotation (R3-E
 * d). It never acts itself: every change is a request the host helper runs under the server's lock.
 */
export class Scaler {
	private readonly book = new CheckBook();
	private readonly desk: RequestDesk;
	private readonly watcher: Watcher;
	private readonly sustained = new Map<ScalerPart, Sustained>(SCALER_PARTS.map((part) => [part, new Sustained()]));
	private readonly queueLong = new Sustained();
	private readonly decisions = new Map<ScalerPart, ScalerDecision>();
	private readonly copyCpu = new Map<ScalerPart, number | null>();
	private readonly lastUsage = new Map<string, { usec: number; at: number }>();
	private alerts: ScalerAlert[] = [];
	private lastCpu: CpuSample | null = null;
	private server: ScalerState['server'] = {
		cpuPct: null,
		cpuPressurePct: null,
		memAvailableMb: null,
		edgeConnections: null,
		queueWaiting: null,
	};
	private copies: ScalerCopies = { at: '', busy: true, copies: [] };
	private traffic: ScalerTraffic = { copies: {} };
	private rules: ScalingRules | null = null;

	constructor(private readonly deps: ScalerDeps) {
		this.desk = new RequestDesk(deps.io, { requests: deps.paths.requests, results: deps.paths.results }, deps.now);
		this.watcher = new Watcher({
			io: deps.io,
			selfPath: deps.paths.self,
			client: deps.watch,
			desk: this.desk,
			fetch: deps.fetch,
			now: deps.now,
			alert: (alert) => this.alert(alert),
			activity: (entry) => this.activity(entry),
		});
	}

	private at(): string {
		return new Date(this.deps.now()).toISOString();
	}

	/** The copies of the parts the scaler watches, with their part. */
	private watched(): Array<ScalerCopy & { part: ScalerPart }> {
		return this.copies.copies.flatMap((copy) => {
			const part = PART_OF_SERVICE.get(copy.service);
			return part ? [{ ...copy, part }] : [];
		});
	}

	private async readState(): Promise<void> {
		const copies = scalerCopiesSchema.safeParse(await readJson(this.deps.io, this.deps.paths.copies));
		// Without the host helper's list the scaler acts on nothing: busy, no copies.
		this.copies = copies.success ? copies.data : { at: '', busy: true, copies: [] };
		const traffic = scalerTrafficSchema.safeParse(await readJson(this.deps.io, this.deps.paths.traffic));
		this.traffic = traffic.success ? traffic.data : { copies: {} };
	}

	private async activity(entry: Omit<ScalerActivity, 'at'>): Promise<void> {
		const at = this.at();
		const day = at.slice(0, 10);
		await this.deps.io.append(
			join(this.deps.paths.out, `activity-${day}.jsonl`),
			`${JSON.stringify({ at, ...entry, text: entry.text.slice(0, 400) })}\n`,
		);
	}

	/** Raises an alert, unless the same one (kind, part and server) was raised within 15 minutes. */
	private alert(alert: Omit<ScalerAlert, 'at'>): void {
		const now = this.deps.now();
		const text = alert.text.slice(0, 240);
		const repeat = this.alerts.some(
			(earlier) =>
				earlier.kind === alert.kind &&
				earlier.part === alert.part &&
				earlier.server === alert.server &&
				now - Date.parse(earlier.at) < ALERT_REPEAT_MS,
		);
		if (repeat) return;
		this.alerts = [{ ...alert, text, at: this.at() }, ...this.alerts].slice(0, 50);
		this.deps.log(`${alert.level}: ${alert.text}`);
	}

	/** Takes in the host helper's answers to earlier requests. */
	private async results(): Promise<void> {
		for (const { request, result } of await this.desk.collect()) {
			if (request.word === 'rotation') {
				await this.watcher.outcome(request, result);
				continue;
			}
			const what =
				request.word === 'scale'
					? `${request.part} to ${request.copies}`
					: `${request.copy} ${request.direction}`;
			const part = request.word === 'scale' ? request.part : (this.partOfCopy(request.copy) ?? null);
			await this.activity({
				kind: 'result',
				part,
				copy: request.word === 'traffic' ? request.copy : null,
				text: `${request.word} ${what}: ${result.outcome}${result.detail ? ` (${result.detail})` : ''}`,
			});
			if (result.outcome !== 'done')
				this.alert({
					level: 'warning',
					kind: 'refused',
					part,
					text: `${request.word} ${what} ${result.outcome}: ${result.detail}`,
				});
			else if (request.word === 'scale')
				this.alert({ level: 'info', kind: 'scaled', part, text: `${request.part} now runs ${request.copies}` });
		}
	}

	private partOfCopy(name: string): ScalerPart | undefined {
		return this.watched().find((copy) => copy.name === name)?.part;
	}

	/** One round of the servers' health watcher (every 10 s, R3-E d). */
	async watchTick(): Promise<void> {
		await this.watcher.tick();
	}

	/** One round of checks (every 5 s): each copy at its ready address, then the traffic changes they call for. */
	async checkTick(): Promise<void> {
		await this.readState();
		const copies = this.watched().filter((copy) => copy.address !== null);
		const at = this.at();
		const checked = await Promise.all(
			copies.map(async (copy) => {
				const route = READY_ROUTE[copy.part];
				const result: CheckResult = await probe(
					`http://${copy.address}:${route.port}${route.path}`,
					this.deps.fetch,
					this.deps.now,
				);
				return { copy, streak: this.book.record(copy.name, result, at) };
			}),
		);
		this.book.keepOnly(new Set(copies.map((copy) => copy.name)));
		const moves = trafficMoves(
			checked.map(({ copy, streak }) => ({
				name: copy.name,
				part: copy.part,
				streak,
				out: this.traffic.copies[copy.name] ?? null,
			})),
		);
		if (!this.copies.busy) {
			for (const move of moves) {
				if (this.desk.waiting((request) => request.word === 'traffic' && request.copy === move.copy)) continue;
				await this.desk.send({ word: 'traffic', copy: move.copy, direction: move.direction, why: move.why });
				await this.activity({
					kind: 'traffic',
					part: move.part,
					copy: move.copy,
					text: `${move.direction}: ${move.why}`,
				});
				this.alert(
					move.direction === 'out'
						? {
								level: 'red',
								kind: 'copy-failing',
								part: move.part,
								text: `${move.copy} left traffic: ${move.why}`,
							}
						: { level: 'info', kind: 'copy-back', part: move.part, text: `${move.copy} back in traffic` },
				);
			}
		}
		await this.results();
		await this.writeState();
	}

	/** The server's figures, read once per decision round. */
	private async readServer(): Promise<void> {
		const cpu = await this.deps.system.cpu();
		const cpuPct = cpu && this.lastCpu ? cpuPctBetween(this.lastCpu, cpu) : null;
		this.lastCpu = cpu;
		this.server = {
			cpuPct,
			cpuPressurePct: await this.deps.system.pressure(),
			memAvailableMb: await this.deps.system.memAvailableMb(),
			edgeConnections: await edgeConnections(this.deps.edgeStatusUrl, this.deps.fetch),
			queueWaiting: await this.deps.ops.queueWaiting(),
		};
	}

	/** One copy's CPU since the last round, as a share of one core, in %; null without two readings. */
	private async copyShare(copy: ScalerCopy, now: number): Promise<number | null> {
		if (copy.cgroup === null) return null;
		const usec = await this.deps.system.copyUsageUsec(copy.cgroup);
		if (usec === null) return null;
		const before = this.lastUsage.get(copy.name);
		this.lastUsage.set(copy.name, { usec, at: now });
		if (!before || now <= before.at) return null;
		return (100 * (usec - before.usec)) / ((now - before.at) * 1000);
	}

	/** Each part's copies' CPU, as a share of one core each, in % (from their cgroups' counters since last round). */
	private async readCopyCpu(): Promise<void> {
		const now = this.deps.now();
		const shares = new Map<ScalerPart, number[]>();
		for (const copy of this.watched()) {
			const share = await this.copyShare(copy, now);
			if (share !== null) shares.set(copy.part, [...(shares.get(copy.part) ?? []), share]);
		}
		for (const part of SCALER_PARTS) {
			const values = shares.get(part);
			this.copyCpu.set(
				part,
				values ? Math.round((10 * values.reduce((a, b) => a + b, 0)) / values.length) / 10 : null,
			);
		}
	}

	private async lastChanges(): Promise<Map<ScalerPart, LastChange>> {
		const record = scalerScaleRecordSchema.safeParse(await readJson(this.deps.io, this.deps.paths.scale));
		const last = new Map<ScalerPart, LastChange>();
		if (!record.success) return last;
		for (const [service, entry] of Object.entries(record.data.services)) {
			const part = PART_OF_SERVICE.get(service);
			if (part)
				last.set(part, { at: Date.parse(entry.at), direction: entry.copies > entry.from ? 'up' : 'down' });
		}
		return last;
	}

	/** One decision round (every `every` seconds): each part's copies within the layout's scaling block. */
	async scaleTick(): Promise<void> {
		const rules = scalingRulesSchema.safeParse(await readJson(this.deps.io, this.deps.paths.rules));
		if (!rules.success) {
			if (this.rules !== null)
				this.deps.log('The layout scaling block is unreadable: no decisions until it is back');
			this.rules = null;
			await this.writeState();
			return;
		}
		this.rules = rules.data;
		await this.readState();
		await this.readServer();
		await this.readCopyCpu();
		const now = this.deps.now();
		const last = await this.lastChanges();
		const saleNear = await this.deps.ops.saleNear(now, this.rules.sale.beforeMin);
		const queueHeld = this.queueLong.hold(
			'queue',
			(this.server.queueWaiting ?? 0) > this.rules.guards.queueAlert,
			now,
		);
		if (queueHeld >= this.rules.guards.queueAlertForMin * MINUTE)
			this.alert({
				level: 'warning',
				kind: 'queue-long',
				part: 'worker',
				text: `${this.server.queueWaiting} jobs waiting for ${this.rules.guards.queueAlertForMin} min`,
			});
		for (const part of SCALER_PARTS) {
			const settings = this.rules.parts[part];
			if (!settings) continue;
			const running = this.watched().filter((copy) => copy.part === part).length;
			const decision = decide({
				part,
				rules: this.rules,
				settings,
				running,
				figures: {
					p95Ms: this.deps.edge.p95(part, MINUTE, now),
					errorsPct: this.deps.edge.errorsPct(part, (settings.up.errorsForMin ?? 1) * MINUTE, now),
					copyCpuPct: this.copyCpu.get(part) ?? null,
				},
				server: this.server,
				last: last.get(part) ?? null,
				busy: this.copies.busy,
				pending: this.desk.waiting((request) => request.word === 'scale' && request.part === part),
				saleNear,
				now,
				sustained: this.sustained.get(part) as Sustained,
			});
			for (const alert of decision.alerts) this.alert({ ...alert, part });
			const asked = settings.mode === 'on' && decision.action !== 'none';
			this.decisions.set(part, { at: this.at(), action: decision.action, reason: decision.reason, asked });
			if (decision.action === 'none') continue;
			const copies = running + (decision.action === 'up' ? 1 : -1);
			if (asked) {
				await this.desk.send({ word: 'scale', part, copies, why: decision.reason });
				await this.activity({
					kind: 'scale',
					part,
					copy: null,
					text: `${part} to ${copies}: ${decision.reason}`,
				});
			} else {
				await this.activity({
					kind: 'watch',
					part,
					copy: null,
					text: `would set ${part} to ${copies}: ${decision.reason}`,
				});
			}
		}
		await this.results();
		await this.writeState();
		await this.pruneActivity();
	}

	private partState(part: ScalerPart, now: number): ScalerPartState {
		const settings = this.rules?.parts[part];
		const copies = this.watched().filter((copy) => copy.part === part);
		const last = this.decisions.get(part) ?? null;
		return {
			mode: settings?.mode ?? 'off',
			min: settings?.min ?? copies.length,
			max: settings?.max ?? copies.length,
			running: copies.length,
			inTraffic: copies.filter((copy) => !this.traffic.copies[copy.name]).length,
			p95Ms: {
				m1: this.deps.edge.p95(part, MINUTE, now),
				m2: this.deps.edge.p95(part, 2 * MINUTE, now),
				m15: this.deps.edge.p95(part, 15 * MINUTE, now),
			},
			errorsPct: this.deps.edge.errorsPct(part, MINUTE, now),
			copyCpuPct: this.copyCpu.get(part) ?? null,
			lastDecision: last,
			coolDownUntil: null,
		};
	}

	/** `out/state.json`, for the server agent. */
	private async writeState(): Promise<void> {
		const now = this.deps.now();
		this.alerts = this.alerts.filter((alert) => now - Date.parse(alert.at) < ALERTS_KEPT_MS);
		const state: ScalerState = {
			at: this.at(),
			server: this.server,
			busy: this.copies.busy,
			parts: {
				shop: this.partState('shop', now),
				api: this.partState('api', now),
				admin: this.partState('admin', now),
				worker: this.partState('worker', now),
			},
			copies: this.watched().map((copy) => {
				const streak = this.book.get(copy.name);
				const out = this.traffic.copies[copy.name] ?? null;
				const edge = this.deps.edge.copies(copy.part, 5 * MINUTE, now);
				const mine = edge.get(`${copy.address}:${READY_ROUTE[copy.part].port}`) ?? null;
				return {
					name: copy.name,
					part: copy.part,
					number: copy.number,
					check: streak.last
						? { at: streak.last.at, ok: streak.last.ok, ms: streak.last.ms, detail: streak.last.detail }
						: null,
					passes: streak.passes,
					fails: streak.fails,
					traffic: out ? 'out' : 'in',
					out,
					sharePct: mine?.sharePct ?? null,
					p95Ms: mine?.p95Ms ?? null,
					errorsPct: mine?.errorsPct ?? null,
					open: mine?.open ?? null,
					openPeak: mine?.openPeak ?? null,
				};
			}),
			alerts: this.alerts,
			watchers: this.watcher.matrix(),
		};
		await this.deps.io.write(join(this.deps.paths.out, 'state.json'), `${JSON.stringify(state)}\n`);
	}

	/** Activity files older than `ACTIVITY_DAYS` days go. */
	private async pruneActivity(): Promise<void> {
		const oldest = new Date(this.deps.now() - ACTIVITY_DAYS * 24 * 60 * MINUTE).toISOString().slice(0, 10);
		for (const name of await this.deps.io.list(this.deps.paths.out)) {
			const day = /^activity-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)?.[1];
			if (day && day < oldest) await this.deps.io.remove(join(this.deps.paths.out, name));
		}
	}
}
