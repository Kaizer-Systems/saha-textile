import {
	scalerSelfSchema,
	watchPartSchema,
	watchServerSchema,
	type ScalerActivity,
	type ScalerAlert,
	type ScalerRequest,
	type ScalerResult,
	type ScalerSelf,
	type WatchMatrix,
} from '@saha-textile/release-console-contracts/scaler';
import { z } from 'zod';

import { type Io, readJson } from './io.js';
import type { RequestDesk } from './requests.js';

/** Every server that holds a public address is checked this often (droplet brief R3-E d). */
export const WATCH_EVERY_MS = 10_000;
/** A server leaves Cloudflare's rotation once two watchers have seen it unwell this long… */
export const UNWELL_FOR_MS = 30_000;
/** …and rejoins once two have seen it well this long. */
export const WELL_FOR_MS = 60_000;
/** A watcher's view counts only while its report is this fresh, on the database's clock. */
export const REPORT_FRESH_MS = 30_000;
/** How many watchers must agree. One alone never changes anything. */
export const VOTES = 2;
/** After a change the host helper refused or could not make, the same server is not tried again for this long. */
export const RETRY_AFTER_MS = 5 * 60_000;
/** Where each server's edge answers `/ready/<part>` on its private address (bin/lib.sh's private health listener). */
export const SERVER_READY_PORT = 8091;
const CHECK_TIMEOUT_MS = 2_000;
const CALL_TIMEOUT_MS = 5_000;

type Direction = 'in' | 'out';
type RotationRequest = Extract<ScalerRequest, { word: 'rotation' }>;
/** This server, as the host helper describes it, on a layout of several servers. */
type Self = ScalerSelf & { server: string };

const watchReportSelf = z.object({
	privateAddress: z.ipv4().nullable(),
	publicAddress: z.ipv4().nullable(),
	parts: z.array(watchPartSchema).max(3),
});
const watchView = z.object({ server: watchServerSchema, ok: z.boolean(), since: z.iso.datetime(), detail: z.string() });
/**
 * The operations address's `GET /ops/watch` (contracts OpsWatchState), as the watcher reads it: every server that
 * reported within a day, so one that froze and says nothing is still checked.
 */
export const watchStateSchema = z.object({
	at: z.iso.datetime(),
	watchers: z.array(
		z.object({
			watcher: watchServerSchema,
			at: z.iso.datetime(),
			self: watchReportSelf,
			views: z.array(watchView),
		}),
	),
	rotation: z.array(
		z.object({ server: watchServerSchema, state: z.enum(['in', 'out']), by: z.string(), at: z.iso.datetime() }),
	),
});
type WatchState = z.infer<typeof watchStateSchema>;
type Report = WatchState['watchers'][number];
type View = Omit<z.infer<typeof watchView>, 'server'>;
const claimedSchema = z.object({ token: z.string().min(1), until: z.iso.datetime() });

/** The operations address's watcher routes, with the ops key. Any failure answers null or false: nothing changes. */
export class WatchClient {
	constructor(
		private readonly url: string,
		private readonly token: string,
		private readonly fetchFn: typeof fetch,
	) {}

	private async call(method: string, path: string, body?: unknown): Promise<Response | null> {
		try {
			return await this.fetchFn(new URL(path, this.url), {
				method,
				headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
				signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
			});
		} catch {
			return null;
		}
	}

	/** A 2xx answer's JSON, or null. */
	private async json(answer: Response | null): Promise<unknown> {
		return answer?.ok ? answer.json().catch(() => null) : null;
	}

	async state(): Promise<WatchState | null> {
		const parsed = watchStateSchema.safeParse(await this.json(await this.call('GET', '/ops/watch')));
		return parsed.success ? parsed.data : null;
	}

	async report(
		watcher: string,
		body: { self: z.infer<typeof watchReportSelf>; views: Array<View & { server: string }> },
	) {
		return (await this.call('PUT', `/ops/watch/${watcher}`, body))?.ok === true;
	}

	/** The claim's token, or null when another watcher holds the server's change (or the address did not answer). */
	async claim(server: string, watcher: string, direction: Direction): Promise<string | null> {
		const answer = await this.call('POST', `/ops/watch/${server}/claim`, { watcher, direction });
		const parsed = claimedSchema.safeParse(await this.json(answer));
		return parsed.success ? parsed.data.token : null;
	}

	async rotated(server: string, watcher: string, token: string, state: Direction): Promise<boolean> {
		return (await this.call('POST', `/ops/watch/${server}/rotated`, { watcher, token, state }))?.ok === true;
	}
}

export interface WatcherDeps {
	io: Io;
	/** scaler/host/self.json, written by the host helper. */
	selfPath: string;
	/** Null without the ops key: the watcher then checks nobody and changes nothing. */
	client: WatchClient | null;
	/** The scaler's own desk: a rotation is one more word the host helper carries. */
	desk: RequestDesk;
	fetch: typeof fetch;
	now: () => number;
	alert: (alert: Omit<ScalerAlert, 'at'>) => void;
	activity: (entry: Omit<ScalerActivity, 'at'>) => Promise<void>;
}

/**
 * The servers' health watcher (droplet brief R3-E d), one in every server's scaler. Every 10 seconds it checks every
 * server that holds a public address at its edge's `/ready/<part>` over the private network, reports what it sees on
 * the operations address and reads every watcher's report back. When two watchers have seen a server unwell for 30
 * seconds, one of them claims that server's change and asks its own host helper to take the server's address out of
 * Cloudflare; when two have seen it well for a minute, back in. It never takes the last address of a name, and one
 * watcher alone changes nothing. Without the operations address nobody votes, so nothing changes.
 */
export class Watcher {
	/** This watcher's view of each server: its last check, and since when it has said so. */
	private readonly views = new Map<string, View>();
	/** The changes this watcher claimed and asked its host helper for, by server: the claim's token. */
	private readonly claims = new Map<string, string>();
	/** Changes made but not yet recorded on the operations address, by server. */
	private readonly unrecorded = new Map<string, { direction: Direction; token: string }>();
	/** Changes the host helper refused or failed, by server: not tried again before `until`. */
	private readonly refused = new Map<string, { until: number; detail: string }>();
	private matrixNow: WatchMatrix | null = null;
	/**
	 * The database's clock minus this server's, from the last read of the operations address. Each view's `since` is
	 * on the database's clock, the clock of the reports' times it is weighed against, so a server whose clock is wrong
	 * can neither vote early (behind) nor never (ahead).
	 */
	private clockOffset = 0;
	/**
	 * Every server's own description, from the last read of the operations address. A server that takes the database's
	 * main copy with it silences that address until another one leads: the others are checked all the same, so the first
	 * reports after that already say since when.
	 */
	private known: ReadonlyArray<Pick<Report, 'watcher' | 'self'>> = [];

	constructor(private readonly deps: WatcherDeps) {}

	/** The watchers' matrix for state.json: null on a one-server layout, without the ops key, or before a first read. */
	matrix(): WatchMatrix | null {
		return this.matrixNow;
	}

	private async self(): Promise<Self | null> {
		const read = scalerSelfSchema.safeParse(await readJson(this.deps.io, this.deps.selfPath));
		return read.success && read.data.server ? { ...read.data, server: read.data.server } : null;
	}

	/** One server: every public part it serves answers ready through its edge. */
	private async check(address: string, parts: readonly string[]): Promise<{ ok: boolean; detail: string }> {
		for (const part of parts) {
			try {
				const answer = await this.deps.fetch(`http://${address}:${SERVER_READY_PORT}/ready/${part}`, {
					signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
				});
				await answer.body?.cancel();
				if (answer.status !== 200) return { ok: false, detail: `${part} answered ${answer.status}` };
			} catch {
				return { ok: false, detail: `${part} did not answer` };
			}
		}
		return { ok: true, detail: 'ready' };
	}

	/** Records one check in this watcher's view: `since` moves only when the answer changes. */
	private view(server: string, result: { ok: boolean; detail: string }, at: string): View {
		const before = this.views.get(server);
		const since = before?.ok === result.ok ? before.since : at;
		const view = { ok: result.ok, since, detail: result.detail };
		this.views.set(server, view);
		return view;
	}

	/** One round: record earlier changes, check every server, report, read every report back and decide. */
	async tick(): Promise<void> {
		const self = await this.self();
		const client = this.deps.client;
		if (!self || !client) {
			this.matrixNow = null;
			return;
		}
		for (const [server, change] of this.unrecorded) await this.record(client, self.server, server, change);
		const before = await client.state();
		if (before) {
			this.clockOffset = Date.parse(before.at) - this.deps.now();
			this.known = before.watchers;
		}
		const targets = new Map<string, z.infer<typeof watchReportSelf>>();
		for (const report of this.known) targets.set(report.watcher, report.self);
		targets.set(self.server, self);
		const at = new Date(this.deps.now() + this.clockOffset).toISOString();
		const checked = [...targets].flatMap(([server, target]) =>
			target.privateAddress !== null && target.parts.length > 0
				? [{ server, address: target.privateAddress, parts: target.parts }]
				: [],
		);
		const views = await Promise.all(
			checked.map(async ({ server, address, parts }) => ({
				server,
				...this.view(server, await this.check(address, parts), at),
			})),
		);
		const { privateAddress, publicAddress, parts } = self;
		await client.report(self.server, { self: { privateAddress, publicAddress, parts }, views });
		const state = await client.state();
		// Without an answer the last matrix stays, its time showing its age.
		if (state) this.matrixNow = await this.decide(client, self.server, state);
	}

	/** Records a change made, on its claim; a lapsed claim is taken again, and the record tried next round. */
	private async record(
		client: WatchClient,
		self: string,
		server: string,
		change: { direction: Direction; token: string },
	): Promise<void> {
		if (await client.rotated(server, self, change.token, change.direction)) {
			this.unrecorded.delete(server);
			return;
		}
		change.token = (await client.claim(server, self, change.direction)) ?? change.token;
	}

	private async decide(client: WatchClient, self: string, state: WatchState): Promise<WatchMatrix> {
		const now = Date.parse(state.at);
		const fresh = new Set(state.watchers.filter((report) => now - Date.parse(report.at) <= REPORT_FRESH_MS));
		const rotation = new Map(state.rotation.map((entry) => [entry.server, entry]));
		const rotationOf = (server: string): Direction => rotation.get(server)?.state ?? 'in';
		const servers = state.watchers.filter(
			(report) => report.self.privateAddress !== null && report.self.parts.length > 0,
		);
		/** The fresh watchers that saw <server> ok (or not) for at least <forMs> when they reported. */
		const votes = (server: string, ok: boolean, forMs: number) =>
			[...fresh].filter((report) =>
				report.views.some(
					(view) =>
						view.server === server &&
						view.ok === ok &&
						Date.parse(report.at) - Date.parse(view.since) >= forMs,
				),
			).length;
		const unwell = new Set(
			servers
				.filter((report) => votes(report.watcher, false, UNWELL_FOR_MS) >= VOTES)
				.map((report) => report.watcher),
		);
		const rows: WatchMatrix['servers'] = [];
		for (const target of servers) {
			const name = target.watcher;
			const entry = rotation.get(name);
			const current = rotationOf(name);
			const well = votes(name, true, WELL_FOR_MS) >= VOTES;
			// The parts no other server in the rotation and well would still answer for: the last address of a name.
			const alone = target.self.parts.filter(
				(part) =>
					!servers.some(
						(other) =>
							other.watcher !== name &&
							other.self.parts.includes(part) &&
							rotationOf(other.watcher) === 'in' &&
							!unwell.has(other.watcher),
					),
			);
			let verdict: WatchMatrix['servers'][number]['verdict'] = unwell.has(name)
				? 'unwell'
				: well
					? 'well'
					: 'unknown';
			let note = entry?.state === 'out' ? `out of the rotation since ${entry.at}` : 'in the rotation';
			if (current === 'in' && unwell.has(name) && alone.length > 0) {
				verdict = 'kept';
				note = `kept in: it holds the last address of ${alone.join(', ')}`;
				this.deps.alert({
					level: 'warning',
					kind: 'server-kept',
					part: null,
					server: name,
					text: `${name} is unwell, ${note}`,
				});
			} else if (current === 'in' && unwell.has(name))
				note = await this.change(client, self, target, 'out', note);
			else if (current === 'out' && well) note = await this.change(client, self, target, 'in', note);
			rows.push({
				server: name,
				parts: target.self.parts,
				rotation: current,
				verdict,
				note,
				views: this.cells(state, fresh, name),
			});
		}
		// A server out of the rotation whose own watcher has stopped reporting: nobody checks it until it reports again.
		for (const entry of state.rotation) {
			if (entry.state === 'in' || servers.some((report) => report.watcher === entry.server)) continue;
			rows.push({
				server: entry.server,
				parts: [],
				rotation: 'out',
				verdict: 'unknown',
				note: `out of the rotation since ${entry.at}; its watcher has not reported, so nobody checks it`,
				views: {},
			});
		}
		return { at: state.at, self, servers: rows.slice(0, 32) };
	}

	/** Each watcher's view of <server>, by the watcher's server. */
	private cells(state: WatchState, fresh: Set<Report>, server: string): WatchMatrix['servers'][number]['views'] {
		return Object.fromEntries(
			state.watchers.flatMap((report) =>
				report.views
					.filter((view) => view.server === server)
					.map((view) => [
						report.watcher,
						{ ok: view.ok, since: view.since, detail: view.detail.slice(0, 120), fresh: fresh.has(report) },
					]),
			),
		);
	}

	/** Claims <target>'s change and asks the host helper for it; answers the matrix's note. */
	private async change(
		client: WatchClient,
		self: string,
		target: Report,
		direction: Direction,
		note: string,
	): Promise<string> {
		const server = target.watcher;
		const doing = `${note}; ${direction === 'out' ? 'being taken out' : 'being put back'}`;
		if (this.claims.has(server) || this.unrecorded.has(server)) return `${doing} by ${self}`;
		const refused = this.refused.get(server);
		if (refused && refused.until > this.deps.now())
			return `${note}; the last change was refused (${refused.detail}), tried again from ${new Date(refused.until).toISOString()}`;
		const address = target.self.publicAddress;
		if (address === null) return `${note}; its public address is unknown, so it cannot be changed`;
		const token = await client.claim(server, self, direction);
		if (token === null) return `${note}; another watcher holds its change`;
		this.claims.set(server, token);
		const why = `${VOTES} watchers saw it ${direction === 'out' ? `unwell for ${UNWELL_FOR_MS / 1000}` : `well for ${WELL_FOR_MS / 1000}`} s`;
		await this.deps.desk.send({ word: 'rotation', server, direction, address, parts: target.self.parts, why });
		await this.deps.activity({ kind: 'rotation', part: null, copy: null, text: `${server} ${direction}: ${why}` });
		return `${doing} by ${self}`;
	}

	/** The host helper's answer to a rotation this watcher asked for (passed on by the scaler, which collects them). */
	async outcome(request: RotationRequest, result: ScalerResult): Promise<void> {
		const { server, direction } = request;
		// Set before the request was sent, and only this watcher asks for rotations.
		const token = this.claims.get(server) as string;
		this.claims.delete(server);
		await this.deps.activity({
			kind: 'rotation',
			part: null,
			copy: null,
			text: `${server} ${direction}: ${result.outcome}${result.detail ? ` (${result.detail})` : ''}`,
		});
		if (result.outcome !== 'done') {
			this.refused.set(server, { until: this.deps.now() + RETRY_AFTER_MS, detail: result.detail });
			this.deps.alert({
				level: 'warning',
				kind: 'refused',
				part: null,
				server,
				text: `rotation ${server} ${direction} ${result.outcome}: ${result.detail}`,
			});
			return;
		}
		this.refused.delete(server);
		// Recorded at the start of the next round, on the same claim.
		this.unrecorded.set(server, { direction, token });
		this.deps.alert(
			direction === 'out'
				? {
						level: 'red',
						kind: 'server-out',
						part: null,
						server,
						text: `${server} left Cloudflare's rotation: ${result.detail}`,
					}
				: {
						level: 'info',
						kind: 'server-back',
						part: null,
						server,
						text: `${server} is back in Cloudflare's rotation: ${result.detail}`,
					},
		);
	}
}
