import { type LbBehind, type LbCopy, type LbModel, fmt, short } from './lb-model';
import { KIT_COLOURS } from '../kit/ring';

/**
 * Run › Load balancing › Overview's map (droplet brief Part 7, picture 1 on every placement), drawn as the approved
 * pictures draw it with Live map's pieces: the visitors circle, Cloudflare's column of addresses (one per server that
 * runs a visitor part, with the names it holds), each server's box with its Nginx (edge-1) and the copies it spreads
 * requests over (cyan, with each one's share), the parts behind Nginx (violet), a server out of the rotation (dashed
 * amber, dimmed) and the violet dashed line over the private network. Built from the model's numbers and escaped words
 * only. Each server's box carries `data-server`, so a click opens its side panel.
 */
const C = KIT_COLOURS['c'] as string;
const M = KIT_COLOURS['m'] as string;
const A = KIT_COLOURS['a'] as string;
const V = KIT_COLOURS['v'] as string;
const T = '#e2f6ff';
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const lab = (x: number, y: number, t: string, col = C, anchor = 'start') =>
	`<text x="${x}" y="${y}" fill="${col}" text-anchor="${anchor}">${esc(t)}</text>`;
const flow = (d: string, o: { col?: string; dash?: boolean; w?: number; dim?: boolean } = {}) =>
	`<path${o.dash ? '' : ' class="xflow"'} d="${d}" stroke="${o.col ?? C}" stroke-width="${o.w ?? 2}"${o.dash ? ' stroke-dasharray="4 5"' : ''}${o.dim ? ' opacity=".35"' : ''} fill="none" stroke-linecap="round"></path>`;
function box(
	x: number,
	y: number,
	w: number,
	h: number,
	label: string,
	tone: 'c' | 'a' | 'v',
	dim: boolean,
	server: string | null,
) {
	const stroke =
		tone === 'a' ? 'rgba(255,181,71,.6)' : tone === 'v' ? 'rgba(155,123,255,.45)' : 'rgba(94,214,255,.35)';
	const fill =
		tone === 'a' ? 'rgba(255,181,71,.04)' : tone === 'v' ? 'rgba(155,123,255,.04)' : 'rgba(94,214,255,.03)';
	return `<g${server ? ` data-server="${esc(server)}" style="cursor: pointer"` : ''}${dim ? ' opacity=".55"' : ''}><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" stroke="${stroke}" fill="${fill}" stroke-width="1.4"${tone === 'a' ? ' stroke-dasharray="5 4"' : ''}></rect><text x="${x + 14}" y="${y + 19}" fill="${tone === 'a' ? A : tone === 'v' ? V : M}">${esc(label)}</text></g>`;
}
function node(
	x: number,
	y: number,
	w: number,
	h: number,
	name: string,
	right: string,
	o: { kind: 'c' | 'a' | 'v'; sel?: boolean; dim?: boolean },
) {
	const kind = o.kind;
	const stroke = kind === 'a' ? A : kind === 'v' ? V : C;
	const fill = kind === 'v' ? '#170f2e' : '#0b2233';
	return `<g${o.dim ? ' opacity=".42"' : ''}><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="9" fill="${fill}" stroke="${stroke}" stroke-width="${o.sel ? 2 : 1}"${o.dim ? ' stroke-dasharray="4 3"' : ''}></rect><text x="${x + 10}" y="${y + h / 2 + 3}" fill="${T}">${esc(name)}</text><text text-anchor="end" x="${x + w - 10}" y="${y + h / 2 + 3}" fill="${kind === 'a' ? A : M}">${esc(right)}</text></g>`;
}
const ROLE: Record<string, string> = {
	leader: 'leader',
	follower: 'follower',
	'never-leads': 'never leads',
	main: 'main',
	standby: 'standby',
};
const COLS = [470, 608, 746];

/** A copy's right-hand words in its node: its share, out, or "—" when its server is out or nothing is measured. */
function copyRight(c: LbCopy): string {
	if (c.state === 'out-you' || c.state === 'out-failing') return 'out';
	if (c.state !== 'in' || c.share === null) return '—';
	return `${Math.round(c.share)}%`;
}
function behindRight(b: LbBehind): string {
	if (b.part === 'mongo' || b.part === 'redis') return b.role ? (ROLE[b.role] as string) : '—';
	return b.part === 'worker' ? 'jobs' : '';
}

/** The Overview map's SVG for the model, with one server's box marked as chosen. */
export function mapSvg(m: LbModel, chosen: string | null, P = 'ov'): string {
	let y = 44;
	let srv = '';
	let links = '';
	let addr = '';
	const mids: number[] = [];
	const geom: { y: number; h: number }[] = [];
	const cf = !m.local;
	m.servers.forEach((s, i) => {
		const vis = m.copies.filter((c) => c.server === s.name);
		const beh = m.behind.filter((b) => b.server === s.name);
		const vr = Math.ceil(vis.length / 3);
		const br = Math.ceil(beh.length / 3);
		const h = 30 + (vr + br) * 36 + 6;
		const out = s.rotation === 'out-auto' || s.rotation === 'out-you';
		const state = m.local
			? 'THIS MAC'
			: !s.names.length
				? 'NOT IN CLOUDFLARE'
				: s.rotation === 'in'
					? 'IN ROTATION'
					: s.rotation === 'out-you'
						? 'OUT · BY YOU'
						: s.rotation === 'out-auto'
							? 'OUT · AUTOMATIC'
							: 'ROTATION NOT READ';
		const label = m.local ? 'THIS MAC' : `${s.name.toUpperCase()} · ${state}`;
		srv += box(300, y, 586, h, label, out ? 'a' : s.names.length ? 'c' : 'v', out, s.name);
		const r0 = y + 30;
		vis.forEach((c, k) => {
			const x = COLS[k % 3] as number;
			const yy = r0 + Math.floor(k / 3) * 36;
			srv += node(x, yy, 128, 28, c.name, copyRight(c), {
				kind: c.state === 'in' ? 'c' : 'a',
				dim: c.state !== 'in',
			});
		});
		beh.forEach((b, k) => {
			const x = COLS[k % 3] as number;
			const yy = r0 + (vr + Math.floor(k / 3)) * 36;
			srv += node(x, yy, 128, 28, b.name, behindRight(b), { kind: 'v', dim: out });
		});
		if (br) srv += lab(314, r0 + vr * 36 + 18, vr ? 'behind Nginx' : 'no public address', V);
		let mid = y + 40;
		if (vis.length) {
			mid = r0 + (vr * 36 - 8) / 2;
			const rate = rateOf(m, s.name);
			srv += `<g data-server="${esc(s.name)}" style="cursor: pointer">${node(314, mid - 17, 124, 34, 'edge-1', out ? '—' : rate === null ? '—' : `${fmt(Math.round(rate))}/s`, { kind: out ? 'a' : 'c', dim: out, sel: s.name === chosen })}</g>`;
			const rowsY = Array.from({ length: vr }, (_, k) => r0 + k * 36 + 14);
			if (!out) {
				links += flow(`M438,${mid} L456,${mid}`, { w: 1.6 });
				links += flow(`M456,${Math.min(...rowsY)} L456,${Math.max(...rowsY)}`, { w: 1.6 });
				for (const ry of rowsY) links += flow(`M456,${ry} L470,${ry}`, { w: 1.6 });
			}
		}
		mids[i] = mid;
		if (cf && s.names.length) {
			addr +=
				node(108, mid - 17, 136, 34, s.address ?? '—', out ? 'out' : s.rotation === 'in' ? 'in' : '—', {
					kind: out ? 'a' : 'c',
					dim: out,
				}) + lab(176, mid + 30, s.names.join(' · '), M, 'middle');
			links += flow(`M244,${mid} L314,${mid}`, { col: out ? A : C, dash: out, dim: out });
		}
		geom[i] = { y, h };
		y += h + 10;
	});
	const link = linkOf(m);
	const H = y + (link ? 30 : 10);
	const pub = m.servers
		.map((s, i) => (cf && s.names.length ? (mids[i] as number) : null))
		.filter((v): v is number => v !== null);
	const vis = m.servers
		.map((s, i) => (s.names.length ? (mids[i] as number) : null))
		.filter((v): v is number => v !== null);
	const anchor = cf ? pub : vis;
	const inY = anchor.length ? Math.round((Math.min(...anchor) + Math.max(...anchor)) / 2) : 120;
	let visitors = `<circle cx="42" cy="${inY}" r="34" fill="url(#${P}glow)"></circle><circle cx="42" cy="${inY}" r="22" fill="#0b2233" stroke="${C}"></circle><text x="42" text-anchor="middle" fill="${T}" y="${inY + 3}"> IN </text><text x="42" text-anchor="middle" fill="${M}" y="${inY + 42}"> Visitors </text>`;
	m.servers.forEach((s, i) => {
		const out = s.rotation === 'out-auto' || s.rotation === 'out-you';
		if (!s.names.length || out) return;
		const to = cf ? 108 : 314;
		links += flow(`M64,${inY} C86,${inY} 86,${mids[i]} ${to},${mids[i]}`, { w: 1.8 });
	});
	visitors += lab(
		42,
		inY - 40,
		m.requests.perS === null ? '—' : `${fmt(Math.round(m.requests.perS))}/s`,
		C,
		'middle',
	);
	let extra = '';
	if (link) {
		const ys = [...link.from, ...link.to].map(
			(k) => (geom[k] as { y: number; h: number }).y + (geom[k] as { y: number; h: number }).h / 2,
		);
		links +=
			flow(`M893,${Math.min(...ys)} L893,${Math.max(...ys)}`, { col: V, dash: true, w: 1.8 }) +
			ys.map((yy) => flow(`M886,${yy} L893,${yy}`, { col: V, dash: true, w: 1.8 })).join('');
		extra += `<g>${flow(`M300,${H - 14} L330,${H - 14}`, { col: V, dash: true, w: 1.8 })}${lab(338, H - 11, link.label, V)}</g>`;
	}
	const steps = cf
		? lab(96, 26, '1 · CLOUDFLARE PICKS A SERVER', T) +
			lab(300, 26, '2 · THAT SERVER’S NGINX PICKS THE LEAST BUSY COPY', T)
		: lab(300, 26, 'NGINX PICKS THE LEAST BUSY COPY', T);
	const column = cf ? box(96, 44, 160, y - 54, 'CLOUDFLARE', 'c', false, null) : '';
	return `<svg role="img" aria-label="Load balancing map" class="xsvg" style="width: 100%; height: auto; display: block;" viewBox="0 0 900 ${H}"><defs><radialGradient id="${P}glow" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="${C}" stop-opacity=".35"></stop><stop offset="1" stop-color="${C}" stop-opacity="0"></stop></radialGradient></defs>${steps}${column}<g fill="none" stroke-linecap="round">${links}</g>${srv}${addr}${visitors}${extra}</svg>`;
}

/** A server's edge rate: its copies' requests a second, or its frame's edge total. */
export function rateOf(m: LbModel, server: string): number | null {
	const s = m.servers.find((x) => x.name === server);
	const r = s?.frame?.requests;
	return r && r.seconds > 0 ? r.count / r.seconds : null;
}

/**
 * The violet line over the private network: the shop's own API calls, from servers that run the shop but not the API to
 * those that run the API; else, with several servers taking visitors, the fallback to a copy on another server.
 */
export function linkOf(m: LbModel): { from: number[]; to: number[]; label: string } | null {
	const shopOnly: number[] = [];
	const api: number[] = [];
	const pub: number[] = [];
	m.servers.forEach((s, i) => {
		if (s.names.includes('shop') && !s.names.includes('api')) shopOnly.push(i);
		if (s.names.includes('api')) api.push(i);
		if (s.names.length) pub.push(i);
	});
	if (shopOnly.length && api.length)
		return { from: shopOnly, to: api, label: 'the shop’s own API calls, over the private network' };
	if (pub.length > 1)
		return {
			from: [pub[0] as number],
			to: pub.slice(1),
			label: 'over the private network, only when no copy on its own server can answer',
		};
	return null;
}

/** The server names in short, for a side panel's words. */
export const shortList = (names: string[]): string => names.map(short).join(', ');
