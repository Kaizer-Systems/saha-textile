import { Inject, Injectable } from '@nestjs/common';
import {
	type AgentFrame,
	type BalancingView,
	type CloudCell,
	type CloudChangeRow,
	type VisitorPart,
	holdersOf,
	visitorPartsOf,
} from '@saha-textile/release-console-contracts';

import { BalancingService, copyWords } from './balancing.service.js';
import { AgentRegistry } from '../agents/agent-registry.js';
import { ProjectsService } from '../projects/projects.service.js';
import { str } from '../vendors/http.js';

import type { Described } from '../lock/cloud-describe.js';

/** The route kinds this describes (lock/cloud-routes.ts). */
export type BalancingKind = 'traffic' | 'traffic-review' | 'rotation' | 'rotation-review' | 'scale' | 'scale-review';

const text = (t: string): CloudCell => ({ text: t, chip: null });
const chip = (t: string, tone: NonNullable<CloudCell['chip']>): CloudCell => ({ text: t, chip: tone });
const row = (label: string, now: CloudCell, after: CloudCell): CloudChangeRow => ({ label, now, after });
const NONE = text('—');
/** Each service's words in the rows ("Shop copies in traffic", "52% of shop requests"). */
const PART_WORDS: Record<string, string> = { storefront: 'shop', api: 'API', admin: 'admin', worker: 'worker' };
const COPY = /^saha-textile-([a-z]+)-\d+$/;
const pct = (n: number) => `${Math.round(n)}%`;
/** An address's last part, as the phone's rows write it (`.11`). */
const tail = (address: string) => `.${address.split(/[.:]/).at(-1) as string}`;
const capital = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

/**
 * What a copy out of traffic (or back), a server out of the rotation (or back), and a scale change, before each is
 * confirmed on the console's server (round-7 brief part A; droplet brief Part 6 dialogs 1 and 2): the Now / After rows
 * the dialogs draw, from the server's agent (each copy's share) and Cloudflare's records, with the phone's shorter rows.
 */
@Injectable()
export class BalancingDescriber {
	constructor(
		@Inject(ProjectsService) private readonly projects: Pick<ProjectsService, 'repository'>,
		@Inject(BalancingService) private readonly balancing: Pick<BalancingService, 'view'>,
		@Inject(AgentRegistry) private readonly agents: Pick<AgentRegistry, 'view'>,
	) {}

	async describe(
		kind: BalancingKind,
		p: string,
		r: string,
		env: string,
		body: Record<string, unknown>,
	): Promise<Described> {
		const label = this.projects.repository(p, r).repo.environments.find((e) => e.name === env)?.label ?? env;
		const server = str(body['server']);
		const base = { vendor: label, project: p, repo: r };
		if (kind === 'traffic-review' || kind === 'rotation-review' || kind === 'scale-review') {
			const approve = body['approve'] === true;
			const what =
				kind === 'traffic-review'
					? `${copyWords(str(body['copy']))} ${body['direction'] === 'in' ? 'back in traffic' : 'out of traffic'}`
					: kind === 'rotation-review'
						? `${server} ${body['direction'] === 'in' ? 'back in the rotation' : 'out of the rotation'}`
						: `${str(body['part'])} on ${server} to ${String(body['copies'])}`;
			return {
				...base,
				where: `${label} · ${server} · GitHub approval`,
				rows: [
					row(
						capital(what),
						text('waiting for approval'),
						approve ? chip('approved', 'g') : chip('rejected', 'r'),
					),
				],
				means: approve ? `GitHub runs it: ${what}` : 'the change does not run',
				named: `${what}: ${approve ? 'approved' : 'rejected'}`,
				generic: `A change was ${approve ? 'approved' : 'rejected'} from another device.`,
			};
		}
		if (kind === 'traffic') return { ...base, ...this.traffic(env, server, body) };
		if (kind === 'scale') return { ...base, ...this.scale(env, server, body, label) };
		const view = await this.balancing.view(p, r, env);
		return { ...base, ...rotationRows(view.state === 'ok' ? view.data : null, server, body['direction'] === 'in') };
	}

	/** A server's newest frame. */
	private frame(env: string, server: string): AgentFrame | null {
		return this.agents.view(env).agents.find((a) => a.server === server)?.frame ?? null;
	}

	private traffic(
		env: string,
		server: string,
		body: Record<string, unknown>,
	): Omit<Described, 'vendor' | 'project' | 'repo'> {
		const copy = str(body['copy']);
		const out = body['direction'] !== 'in';
		const service = COPY.exec(copy)?.[1] ?? '';
		const part = PART_WORDS[service] ?? service;
		const frame = this.frame(env, server);
		const states = frame?.scaler?.copies ?? [];
		const shareOf = (name: string) => states.find((s) => s.name === name)?.sharePct ?? null;
		const inTraffic = (name: string) => (states.find((s) => s.name === name)?.traffic ?? 'in') === 'in';
		const copies = (frame?.containers ?? []).filter((c) => c.service === service && c.state === 'running');
		const others = copies.filter((c) => c.name !== copy && inTraffic(c.name));
		const inNow = others.length + (inTraffic(copy) ? 1 : 0);
		const inAfter = others.length + (out ? 0 : 1);
		const othersNow = others.reduce((a, c) => a + (shareOf(c.name) ?? 0), 0);
		const short = copyWords(copy);
		const shareRows = others.slice(0, 3).map((c) => {
			const now = shareOf(c.name);
			const after =
				now === null
					? null
					: out
						? othersNow
							? (now / othersNow) * 100
							: 100 / others.length
						: (now * others.length) / (others.length + 1);
			return row(
				copyWords(c.name),
				now === null ? NONE : text(`${pct(now)} of ${part} requests`),
				after === null ? NONE : text(`${pct(after)} of ${part} requests`),
			);
		});
		const one = others[0];
		const oneNow = one ? shareOf(one.name) : null;
		const total = copies.length;
		const worker = service === 'worker';
		const inCell = chip(worker ? 'taking jobs' : 'taking traffic', 'g');
		const outCell = chip(worker ? 'not taking jobs' : 'out of traffic', 'a');
		return {
			where: worker
				? `the worker on ${server}: ${out ? 'it stops taking new jobs and finishes the one it has' : 'it takes new jobs again'}`
				: `Nginx on ${server} (edge-1), a graceful reload`,
			rows: [
				row(short, out ? inCell : outCell, out ? outCell : inCell),
				...shareRows,
				row(`${capital(part)} copies in traffic`, text(`${inNow} of ${total}`), text(`${inAfter} of ${total}`)),
			],
			phoneRows: [
				row('this copy', out ? chip('in', 'g') : chip('out', 'a'), out ? chip('out', 'a') : chip('in', 'g')),
				...(others.length === 1
					? [
							row(
								'the other',
								oneNow === null ? NONE : text(pct(oneNow)),
								oneNow === null ? NONE : text(out ? '100%' : pct(oneNow / 2)),
							),
						]
					: []),
				row('in traffic', text(`${inNow} of ${total}`), text(`${inAfter} of ${total}`)),
			],
			means: out
				? 'No visitor is cut off and nothing restarts. The last copy in traffic can never be taken out.'
				: 'It takes requests again after 2 passing checks. Nothing restarts.',
			named: `${short} on ${server}: ${out ? 'taken out of traffic' : 'put back in traffic'}`,
			generic: `A copy was ${out ? 'taken out of traffic' : 'put back in traffic'} from another device.`,
		};
	}

	private scale(
		env: string,
		server: string,
		body: Record<string, unknown>,
		label: string,
	): Omit<Described, 'vendor' | 'project' | 'repo'> {
		const part = str(body['part']);
		const copies = Number(body['copies']);
		const service = part === 'shop' ? 'storefront' : part;
		const running = (this.frame(env, server)?.containers ?? []).filter(
			(c) => c.service === service && c.state === 'running',
		).length;
		const up = copies > running;
		return {
			where: `${label} · ${server} · the Scale workflow`,
			rows: [row(`${part} on ${server}`, running ? text(`${running} running`) : NONE, text(`${copies} running`))],
			means: up
				? 'the new copies start beside the running ones and take visitors once ready; nothing stops'
				: 'the highest-numbered copies finish their requests (30 s), then stop',
			named: `${part} on ${server}: scale to ${copies} started`,
			generic: 'A scale was started from another device.',
		};
	}
}

/** Dialog 2's rows: each name the server holds, its addresses before and after, and where visitors go. */
export function rotationRows(
	view: Pick<BalancingView, 'names' | 'servers' | 'zone'> | null,
	server: string,
	back: boolean,
): Omit<Described, 'vendor' | 'project' | 'repo'> {
	const s = view?.servers.find((x) => x.name === server) ?? null;
	const rows: CloudChangeRow[] = [];
	const phoneRows: CloudChangeRow[] = [];
	let left: string[] = [];
	let parts: VisitorPart[] = [];
	let holders: Record<VisitorPart, string[]> = { shop: [], api: [], admin: [] };
	let lastAddress = '';
	if (view && s) {
		holders = holdersOf(view);
		parts = visitorPartsOf(s);
		const addresses = new Map(view.servers.map((x) => [x.name, x.address]));
		const addressOf = (name: string) => addresses.get(name) ?? null;
		for (const part of parts) {
			const now = holders[part].map(addressOf).filter((a): a is string => a !== null);
			const after = back
				? [...new Set([...now, ...(s.address ? [s.address] : [])])]
				: now.filter((a) => a !== s.address);
			const host = view.names.find((n) => n.part === part)?.host ?? part;
			const cell = (list: string[], words: (a: string[]) => string) => (list.length ? text(words(list)) : NONE);
			rows.push(
				row(
					host,
					cell(now, (a) => a.join(', ')),
					cell(after, (a) => a.join(', ')),
				),
			);
			phoneRows.push(
				row(
					part,
					cell(now, (a) => a.map(tail).join(' · ')),
					cell(after, (a) => a.map(tail).join(' · ')),
				),
			);
			left = [...new Set([...left, ...holders[part].filter((h) => back || h !== server)])];
		}
		if (back && !left.includes(server)) left.push(server);
		lastAddress = addressOf(left[0] ?? '') ?? '';
	}
	const visitorsNow = Math.max(...parts.map((p) => holders[p].length), 0);
	const nowWords =
		visitorsNow === 2
			? 'about half each'
			: visitorsNow > 2
				? `about a ${visitorsNow === 3 ? 'third' : `1/${visitorsNow}`} each`
				: visitorsNow === 1
					? 'all on one'
					: '—';
	const afterCell =
		left.length === 1
			? chip(`all on ${left[0] as string}`, 'a')
			: text(left.length ? `shared by ${left.length}` : '—');
	rows.push(row('Visitors', text(nowWords), afterCell));
	phoneRows.push(
		row(
			'visitors',
			text(visitorsNow === 2 ? 'half each' : nowWords),
			left.length === 1 ? chip(`all ${tail(lastAddress)}`, 'a') : afterCell,
		),
	);
	const count = parts.length;
	return {
		where: `Cloudflare · ${view?.zone ?? 'the zone'} · ${count} DNS ${count === 1 ? 'record' : 'records'} ${back ? 'added' : 'removed'}`,
		rows,
		phoneRows,
		means: back
			? 'Cloudflare sends it visitors again within seconds, taking turns with the other servers.'
			: 'Visitors already on a page carry on through Cloudflare’s retry. The last address can never be removed.',
		named: `${server}: ${back ? 'put back in' : 'taken out of'} the rotation`,
		generic: `A server was ${back ? 'put back in' : 'taken out of'} the rotation from another device.`,
	};
}
