import { Inject, Injectable } from '@nestjs/common';
import {
	type AuditEntry,
	type BalancingChange,
	type BalancingView,
	LAYOUT_PARTS,
	ROTATION_JOB,
	ROTATION_WORKFLOW,
	type RotationQuery,
	type ServerRestartView,
	type StartRotation,
	type StartTraffic,
	TRAFFIC_JOB,
	TRAFFIC_WORKFLOW,
	type TrafficDirection,
	type TrafficQuery,
	VISITOR_PARTS,
	type VendorAnswer,
	type VisitorPart,
	rotationRunTitle,
	standingOf,
	trafficRunTitle,
} from '@saha-textile/release-console-contracts';

import { type ChangeAsk, type ServerEnvironment, WorkflowChanges } from './workflow-change.js';
import { hostsOf } from '../layouts/layout-edges.js';
import { type LayoutReading, LayoutsService, NotReady } from '../layouts/layouts.service.js';
import { LockService } from '../lock/lock.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import { VendorReadsService } from '../projects/vendor-reads.service.js';
import { HelperError } from '../runner/runner-client.js';
import { ConsoleStore } from '../store/console-store.js';
import { VendorError } from '../vendors/http.js';

/** Each visitor part's host variable (scripts/deploy/layout/parts.mjs). */
const HOST_OF: Record<VisitorPart, string> = { shop: 'STOREFRONT_HOST', api: 'API_HOST', admin: 'ADMIN_HOST' };
/** The audit actions the Changes panels read back: both steps and the copies' scale. */
const CHANGE_KINDS: [string, BalancingChange['kind']][] = [
	['traffic-', 'traffic'],
	['rotation-', 'rotation'],
	['server-scale-', 'scale'],
];
/** How many of the newest audit lines the Changes panels look through. */
const AUDIT_LOOK = 400;
/** A copy of the stack by its own name, as the agents and Docker name it. */
const COPY = /^saha-textile-([a-z]+)-(\d+)$/;

/** A copy's short name as the screens write it (`saha-textile-api-2` → `api-2`). */
export const copyWords = (copy: string): string => {
	const m = COPY.exec(copy);
	return m ? `${m[1] === 'storefront' ? 'storefront' : m[1]}-${m[2]}` : copy;
};

/**
 * Run › Load balancing and Edge › Cloudflare › Server rotation (droplet brief Part 6 and 7): the environment's layout,
 * its servers' public addresses, the addresses Cloudflare holds for each public name (read with the zone's read key),
 * and the changes from the audit trail; the copies come live from the agents in the page. Taking a copy out of traffic
 * (traffic.yml) or a server out of the rotation (rotation.yml), and putting either back, start a GitHub workflow after
 * the device check; production waits for the owner's approval there, given here with the device check again.
 */
@Injectable()
export class BalancingService {
	readonly changes: WorkflowChanges;

	constructor(
		private readonly projects: ProjectsService,
		@Inject(LayoutsService) private readonly layouts: Pick<LayoutsService, 'reading'>,
		@Inject(VendorReadsService) private readonly reads: Pick<VendorReadsService, 'records'>,
		lock: LockService,
		private readonly store: ConsoleStore,
	) {
		this.changes = new WorkflowChanges(projects, lock, store);
	}

	/** Everything the screens read besides the agents. */
	async view(p: string, r: string, env: string): Promise<VendorAnswer<BalancingView>> {
		let reading: LayoutReading;
		try {
			reading = await this.layouts.reading(p, r, env);
		} catch (err) {
			if (err instanceof NotReady) return { state: 'not-connected', message: err.message };
			if (err instanceof VendorError || err instanceof HelperError)
				return { state: 'error', message: err.message };
			throw err;
		}
		const c = reading.context;
		const { repo } = this.projects.repository(p, r);
		const layout = reading.layout;
		const hosts = Object.fromEntries(
			VISITOR_PARTS.map((part) => [part, hostsOf(HOST_OF[part], c.domains)[0] ?? null]),
		) as Record<VisitorPart, string | null>;
		const first = Object.values(hosts).find((h): h is string => h !== null) ?? '';
		const zone = c.zones.find((z) => first === z || first.endsWith(`.${z}`)) ?? c.zones[0] ?? null;
		const slot = repo.edge.find((e) => e.vendor === 'cloudflare');
		let dns: BalancingView['dns'];
		let records: { type: string; name: string; content: string }[] | null = null;
		if (!zone || !slot) dns = { state: 'not-connected', message: 'This repository has no Cloudflare zone.' };
		else {
			const answer = await this.reads.records(p, r, slot.id, zone);
			if (answer.state === 'ok') {
				records = answer.data;
				dns = { state: 'ok', message: '' };
			} else dns = { state: answer.state, message: answer.message };
		}
		return {
			state: 'ok',
			readAt: new Date().toISOString(),
			data: {
				environment: c.envName,
				source: reading.source,
				servers: Object.entries(layout?.servers ?? {}).map(([name, s]) => ({
					name,
					parts: s.parts,
					address: reading.addresses[name] ?? null,
					neverLeads: s.neverLeads === true,
				})),
				copies: Object.fromEntries(LAYOUT_PARTS.map((part) => [part, standingOf(layout?.copies, part)])),
				names: VISITOR_PARTS.map((part) => {
					const host = hosts[part];
					return {
						part,
						host,
						addresses:
							records === null || host === null
								? null
								: records
										.filter((rec) => (rec.type === 'A' || rec.type === 'AAAA') && rec.name === host)
										.map((rec) => rec.content),
					};
				}),
				zone,
				dns,
				// Cloudflare's API has no setting for its retry on the next address: not measured, so "—".
				failover: null,
				changes: changesOf(this.store.auditEntries(c.project.id, AUDIT_LOOK), repo.name, c.label),
			},
		};
	}

	/** Take a copy out of traffic, or put it back (dialog 1). */
	async startTraffic(session: string | undefined, p: string, r: string, env: string, body: StartTraffic) {
		const c = await this.changes.ready(p, r, env);
		return this.changes.start(session, c, body.pin, trafficAsk(c, body));
	}
	async traffic(p: string, r: string, env: string, q: TrafficQuery): Promise<ServerRestartView> {
		const c = await this.changes.ready(p, r, env);
		return this.changes.follow(c, trafficAsk(c, q), q.request);
	}
	async reviewTraffic(
		session: string | undefined,
		p: string,
		r: string,
		env: string,
		q: TrafficQuery & { pin: string; runId: number; approve: boolean },
	) {
		const c = await this.changes.ready(p, r, env);
		return this.changes.review(session, c, q.pin, trafficAsk(c, q), q);
	}

	/** Take a server out of Cloudflare's rotation, or put it back (dialog 2). */
	async startRotation(session: string | undefined, p: string, r: string, env: string, body: StartRotation) {
		const c = await this.changes.ready(p, r, env);
		return this.changes.start(session, c, body.pin, rotationAsk(c, body));
	}
	async rotation(p: string, r: string, env: string, q: RotationQuery): Promise<ServerRestartView> {
		const c = await this.changes.ready(p, r, env);
		return this.changes.follow(c, rotationAsk(c, q), q.request);
	}
	async reviewRotation(
		session: string | undefined,
		p: string,
		r: string,
		env: string,
		q: RotationQuery & { pin: string; runId: number; approve: boolean },
	) {
		const c = await this.changes.ready(p, r, env);
		return this.changes.review(session, c, q.pin, rotationAsk(c, q), q);
	}
}

const way = (direction: TrafficDirection, out: string, back: string) => (direction === 'out' ? out : back);

/** A traffic change: traffic.yml with the copy, its server and the way. */
export function trafficAsk(
	c: Pick<ServerEnvironment, 'target'>,
	q: { server: string; copy: string; direction: TrafficDirection },
): ChangeAsk {
	const short = copyWords(q.copy);
	return {
		audit: `traffic-${q.direction}`,
		what: way(
			q.direction,
			`take ${short} on ${q.server} out of traffic`,
			`put ${short} on ${q.server} back in traffic`,
		),
		words: `${short} on ${q.server} ${way(q.direction, 'taken out of traffic', 'put back in traffic')} by you · PIN`,
		workflow: TRAFFIC_WORKFLOW,
		job: TRAFFIC_JOB,
		title: (request) => trafficRunTitle(c.target, q.copy, q.direction, q.server, request),
		inputs: {
			environment: c.target,
			server: q.server,
			copy: q.copy,
			direction: q.direction,
			reason: way(q.direction, 'Taken out in the Release Console', 'Put back in the Release Console'),
		},
	};
}

/** A rotation change: rotation.yml with the server and the way. */
export function rotationAsk(
	c: Pick<ServerEnvironment, 'target'>,
	q: { server: string; direction: TrafficDirection },
): ChangeAsk {
	return {
		audit: `rotation-${q.direction}`,
		what: way(q.direction, `take ${q.server} out of the rotation`, `put ${q.server} back in the rotation`),
		words: `${q.server} ${way(q.direction, 'taken out of Cloudflare’s rotation', 'put back in Cloudflare’s rotation')} by you · PIN`,
		workflow: ROTATION_WORKFLOW,
		job: ROTATION_JOB,
		title: (request) => rotationRunTitle(c.target, q.server, q.direction, request),
		inputs: {
			environment: c.target,
			server: q.server,
			direction: q.direction,
			reason: way(q.direction, 'Taken out in the Release Console', 'Put back in the Release Console'),
		},
	};
}

/**
 * The Changes panels' lines from the audit trail, newest first: this environment's starts, approvals and rejections of
 * both steps and of the copies' scale, in their own words.
 */
export function changesOf(entries: AuditEntry[], repo: string, label: string): BalancingChange[] {
	const lead = `${repo} · ${label} · `;
	const out: BalancingChange[] = [];
	for (const e of entries) {
		const kind = CHANGE_KINDS.find(([prefix]) => e.action.startsWith(prefix))?.[1];
		if (!kind || !e.detail.startsWith(lead)) continue;
		const words = e.detail.slice(lead.length).replace(/ · request [0-9a-f]{12}$/, '');
		const rejected = e.action.endsWith('-rejected');
		const approved = e.action.endsWith('-approved');
		const back = e.action.includes('-in-');
		const said = approved
			? `${words.replace(/ · run \d+$/, '')} · approved on GitHub`
			: rejected
				? `${words.replace(/ · run \d+$/, '')} · rejected`
				: words;
		out.push({
			at: e.at,
			text: said,
			tone: rejected ? 'm' : kind === 'scale' ? 'm' : back ? 'g' : 'a',
			kind,
		});
		if (out.length === 50) break;
	}
	return out;
}
