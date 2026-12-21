import { VISITOR_PARTS } from '@saha-textile/release-console-contracts';

import { type LbModel, fmt, heardWords, short } from './lb-model';

import type { LbFigure } from './lb-figures';
import type { Beat } from '../kit/beats';

/** The last hour's lines of the edge's figures (Fleet's own requests reading): requests a second, p95, errors. */
export interface LbLines {
	requests: number[];
	p95: number[];
	errors: number[];
}

/** Heartbeat bars: the last `n` readings (oldest first), faint before the first, amber where it needed a look. */
export function beatsOf(readings: boolean[], n = 40): Beat[] {
	const kept = readings.slice(-n);
	return [
		...Array.from({ length: n - kept.length }, (): Beat => 'none'),
		...kept.map((ok): Beat => (ok ? 'ok' : 'slow')),
	];
}

const perS = (m: LbModel) => (m.requests.perS === null ? '—' : fmt(Math.round(m.requests.perS)));
const p95 = (m: LbModel) => (m.requests.p95 === null ? '—' : String(Math.round(m.requests.p95)));
const err = (m: LbModel) => (m.requests.errPct === null ? '—' : m.requests.errPct.toFixed(2));
const errTone = (m: LbModel): LbFigure['tone'] =>
	(m.requests.errPct ?? 0) > 1 ? 'r' : (m.requests.errPct ?? 0) > 0.5 ? 'a' : 'g';

/** The visitor parts' copies taking traffic, of all of them. */
function copiesIn(m: LbModel): { live: number; all: number } {
	return { live: m.copies.filter((c) => c.state === 'in').length, all: m.copies.length };
}
/** The servers holding an address, and those in the rotation. */
function rotation(m: LbModel): { pub: number; inRot: number; outName: string | null; back: number } {
	const pub = m.servers.filter((s) => s.names.length);
	const out = pub.filter((s) => s.rotation === 'out-auto' || s.rotation === 'out-you');
	return {
		pub: pub.length,
		inRot: pub.filter((s) => s.rotation === 'in').length,
		outName: out[0] ? short(out[0].name) : null,
		back: m.servers.length - pub.length,
	};
}

/** Overview's five figures (picture 1). */
export function overviewFigures(
	m: LbModel,
	lines: LbLines,
	beats: { rotation: boolean[]; copies: boolean[] },
): LbFigure[] {
	const r = rotation(m);
	const c = copiesIn(m);
	const short4 = r.inRot < r.pub;
	return [
		{
			label: 'Visitors / s',
			value: perS(m),
			sub: m.local ? 'through this Mac’s edge · last 5 min' : 'through Cloudflare · last 5 min',
			tone: 'c',
			line: lines.requests,
			phone: { label: 'visitors/s', value: perS(m) },
		},
		{
			label: 'P95 response',
			value: p95(m),
			unit: m.requests.p95 === null ? '' : 'ms',
			sub: 'all parts behind Nginx',
			tone: 'v',
			line: lines.p95,
		},
		{
			label: 'Errors (5xx)',
			value: err(m),
			unit: m.requests.errPct === null ? '' : '%',
			sub: 'budget 1%',
			tone: errTone(m),
			line: lines.errors,
		},
		{
			label: 'Servers in rotation',
			value: m.local ? '—' : String(r.inRot),
			unit: m.local ? '' : `/ ${r.pub}`,
			sub: m.local
				? 'this Mac isn’t behind Cloudflare'
				: r.back
					? `${r.back} more behind, not in Cloudflare`
					: 'every server takes visitors',
			tone: short4 ? 'a' : 'c',
			subTone: short4 ? 'a' : 'm',
			hot: short4,
			beats: beatsOf(beats.rotation),
			phone: { label: 'servers in', value: m.local ? '—' : `${r.inRot}/${r.pub}` },
		},
		{
			label: 'Copies taking traffic',
			value: String(c.live),
			unit: `/ ${c.all}`,
			sub: 'shop, API and admin copies',
			tone: c.live < c.all ? 'a' : 'c',
			beats: beatsOf(beats.copies),
			phone: { label: 'copies in', value: `${c.live}/${c.all}` },
		},
	];
}

/** Servers' (and Server rotation's) five figures (picture 4). */
export function rotationFigures(
	m: LbModel,
	lines: LbLines,
	beats: { rotation: boolean[] },
	now = Date.now(),
): LbFigure[] {
	const r = rotation(m);
	// The watchers heard, and the first that has gone quiet (R3-E d); — without the watchers' matrix.
	const heard = m.watchers ? String(m.watchers.filter((w) => !w.silent).length) : '—';
	const quiet = m.watchers?.find((w) => w.silent) ?? null;
	const served = VISITOR_PARTS.filter((p) => m.holders[p].length > 0).length;
	const short4 = r.inRot < r.pub;
	return [
		{
			label: 'Visitors / s',
			value: perS(m),
			sub: 'through Cloudflare · last 5 min',
			tone: 'c',
			line: lines.requests,
		},
		{
			label: 'Cloudflare retries',
			value: '—',
			// Cloudflare tries the next address by itself (521–526) and reports no figure for it.
			sub: 'not measured · Cloudflare’s docs list no count',
			tone: 'v',
			line: [],
			phone: { label: 'retries/h', value: '—' },
		},
		{
			label: 'Names served',
			value: String(served),
			unit: `/ ${VISITOR_PARTS.length}`,
			sub: 'shop · api · admin',
			tone: served < VISITOR_PARTS.length ? 'a' : 'g',
			line: [served, served],
			phone: { label: 'names', value: `${served}/${VISITOR_PARTS.length}` },
		},
		{
			label: 'In rotation',
			value: String(r.inRot),
			unit: `/ ${r.pub} server${r.pub === 1 ? '' : 's'}`,
			sub: r.outName ? `${r.outName} out` : r.back ? `${r.back} more not in Cloudflare` : 'every server',
			tone: short4 ? 'a' : 'c',
			subTone: short4 ? 'a' : 'm',
			hot: short4,
			beats: beatsOf(beats.rotation),
			phone: { label: 'in rotation', value: `${r.inRot}/${r.pub}` },
		},
		{
			label: 'Watchers heard',
			value: heard,
			unit: `/ ${m.servers.length}`,
			sub: quiet
				? `${short(quiet.name)} ${heardWords(quiet, now)}`
				: r.pub === 1
					? 'one server: nothing is ever removed'
					: 'one on every server',
			tone: quiet ? 'a' : 'c',
			subTone: quiet ? 'a' : 'm',
			beats: beatsOf([]),
			phone: { label: 'watchers', value: `${heard}/${m.servers.length}` },
		},
	];
}

/** Copies' five figures (picture 7). */
export function copiesFigures(m: LbModel, lines: LbLines, beats: { copies: boolean[]; behind: boolean[] }): LbFigure[] {
	const c = copiesIn(m);
	return [
		{
			label: 'Requests / s',
			value: perS(m),
			sub: m.servers.length > 1 ? 'through every server’s Nginx · last 5 min' : 'through edge-1 · last 5 min',
			tone: 'c',
			line: lines.requests,
			phone: { label: 'req/s', value: perS(m) },
		},
		{
			label: 'P95 response',
			value: p95(m),
			unit: m.requests.p95 === null ? '' : 'ms',
			sub: 'shop, API and admin',
			tone: 'v',
			line: lines.p95,
		},
		{
			label: 'Errors (5xx)',
			value: err(m),
			unit: m.requests.errPct === null ? '' : '%',
			sub: 'none from Nginx itself',
			tone: errTone(m),
			line: lines.errors,
		},
		{
			label: 'Copies taking traffic',
			value: String(c.live),
			unit: `/ ${c.all}`,
			sub: c.live < c.all ? `${c.all - c.live} not taking traffic` : 'all of them',
			tone: c.live < c.all ? 'a' : 'c',
			subTone: c.live < c.all ? 'a' : 'm',
			hot: c.live < c.all,
			beats: beatsOf(beats.copies),
			phone: { label: 'taking', value: `${c.live}/${c.all}` },
		},
		{
			label: 'Work shared by our code',
			value: String(m.behind.length),
			sub: 'database, queues, search, workers',
			tone: 'v',
			beats: beatsOf(beats.behind),
			phone: { label: 'behind', value: String(m.behind.length) },
		},
	];
}
