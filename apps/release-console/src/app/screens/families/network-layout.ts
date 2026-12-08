import type { NetFlow, NetNode, NetVpc } from '@saha-textile/release-console-contracts';

/**
 * DigitalOcean › Networking's live map (Servers Anywhere brief R2, desktop frame 13), laid out from a real VPC: load
 * balancers at the left, then the servers, the servers holding only data, and the peered networks at the right, each
 * column's boxes stacked around the middle; a line for each flow, dotted and moving (`.xflow`). With the picture's
 * own boxes (a balancer, two servers, a database server, a peer) every box, line and label lands where it draws them.
 */

export interface MapBox {
	key: string;
	x: number;
	y: number;
	w: number;
	h: number;
	fill: string;
	stroke: string;
	ink: string;
	text: string;
	tx: number;
	ty: number;
	title: string;
}
export interface MapLine {
	key: string;
	d: string;
	colour: string;
	width: number;
	opacity: string | null;
	dash: string | null;
	slow: boolean;
	label: string | null;
	lx: number;
	ly: number;
}
export interface VpcDrawing {
	key: string;
	height: number;
	head: string;
	boxes: MapBox[];
	lines: MapLine[];
}

interface Look {
	fill: string;
	stroke: string;
	ink: string;
	w: number;
	h: number;
	inset: number;
	lift: number;
}
/** The picture's boxes: fill, edge, words, size, where the words start, and the balancer drawn 3 higher. */
const LOOK: Record<'balancer' | 'server' | 'hot' | 'data' | 'peer', Look> = {
	balancer: { fill: '#0b2233', stroke: '#5ed6ff', ink: '#e2f6ff', w: 120, h: 40, inset: 16, lift: 3 },
	server: { fill: '#0b2233', stroke: '#5ed6ff', ink: '#e2f6ff', w: 110, h: 36, inset: 16, lift: 0 },
	hot: { fill: '#2a1d08', stroke: '#ffb547', ink: '#ffb547', w: 110, h: 36, inset: 16, lift: 0 },
	data: { fill: '#170f2e', stroke: '#9b7bff', ink: '#e2f6ff', w: 110, h: 36, inset: 16, lift: 0 },
	peer: { fill: '#170f2e', stroke: '#ff4fd8', ink: '#e2f6ff', w: 120, h: 36, inset: 14, lift: 0 },
};
/** The picture's lines: web cyan, server to server violet, to a database magenta, a peering slow and sparse. */
const LINE: Record<NetFlow['kind'], { colour: string; width: number; opacity: string | null; dash: string | null }> = {
	web: { colour: '#5ed6ff', width: 2.2, opacity: null, dash: null },
	app: { colour: '#9b7bff', width: 1.6, opacity: '.8', dash: null },
	data: { colour: '#ff4fd8', width: 2.2, opacity: null, dash: null },
	peering: { colour: '#ff4fd8', width: 1.4, opacity: null, dash: '2 8' },
};
/** Where each column's boxes are centred, by how many columns there are (the picture's four: 100, 285, 485, 670). */
const CENTRES: Record<number, number[]> = {
	1: [380],
	2: [285, 485],
	3: [190, 380, 570],
	4: [100, 285, 485, 670],
};
const ROW = 70;
const MID = 113;
const LONGEST = 26;

const lookOf = (n: NetNode): Look =>
	n.kind === 'balancer'
		? LOOK.balancer
		: n.kind === 'peer'
			? LOOK.peer
			: n.hot
				? LOOK.hot
				: n.data
					? LOOK.data
					: LOOK.server;

/** A box's words: the server and the last part of its private address (`web-1 .11`), a balancer, a peer. */
export function boxText(n: NetNode): string {
	const words =
		n.kind === 'peer'
			? `${n.name} peer`
			: n.kind === 'server' && n.address
				? `${n.name} .${n.address.split('.').at(-1)}`
				: n.name;
	return words.length > LONGEST ? `${words.slice(0, LONGEST - 1)}…` : words;
}

function titleOf(n: NetNode): string {
	if (n.kind === 'balancer') return `${n.name} · load balancer${n.address ? ` · ${n.address}` : ''}`;
	if (n.kind === 'peer') return `${n.name} · peered network${n.address ? ` · ${n.address}` : ''}`;
	const parts = n.parts.length ? n.parts.join(', ') : 'parts not known yet';
	return `${n.name} · ${n.address ?? 'no private address'} · ${parts} · ${n.live ? 'its agent sends' : 'no agent sending'}`;
}

/** "Cloud Firewall: 6 rules", or that none applies. */
export function vpcHead(v: NetVpc): string {
	const wall = v.firewall
		? `Cloud Firewall: ${v.firewall.rules} rule${v.firewall.rules === 1 ? '' : 's'}`
		: 'no Cloud Firewall';
	return `VPC ${v.name} · ${v.range} · ${wall}`;
}

/** One VPC as the map draws it. */
export function vpcDrawing(v: NetVpc): VpcDrawing {
	const columns = [
		v.nodes.filter((n) => n.kind === 'balancer'),
		v.nodes.filter((n) => n.kind === 'server' && !n.data),
		v.nodes.filter((n) => n.kind === 'server' && n.data),
		v.nodes.filter((n) => n.kind === 'peer'),
	].filter((c) => c.length > 0);
	const tallest = Math.max(1, ...columns.map((c) => c.length));
	const span = (tallest - 1) * ROW + 36;
	const mid = Math.max(MID, 44 + span / 2);
	const height = Math.max(230, mid + span / 2 + 34);
	const centres = CENTRES[columns.length] ?? [];
	const boxes: (MapBox & { column: number })[] = columns.flatMap((column, ci) =>
		column.map((n, i) => {
			const look = lookOf(n);
			const text = boxText(n);
			const w = Math.max(look.w, Math.round(text.length * 5.6 + 32));
			const x = Math.round((centres[ci] as number) - w / 2);
			const y = Math.round(mid + (i - (column.length - 1) / 2) * ROW - look.h / 2 - look.lift);
			return {
				key: n.key,
				column: ci,
				x,
				y,
				w,
				h: look.h,
				fill: look.fill,
				stroke: look.stroke,
				ink: look.ink,
				text,
				tx: x + look.inset,
				ty: y + look.h / 2 + 5,
				title: titleOf(n),
			};
		}),
	);
	const byKey = new Map(boxes.map((b) => [b.key, b]));
	// A peering leaves the network from its last column before the peers.
	const peerColumn = v.nodes.some((n) => n.kind === 'peer') ? columns.length - 1 : columns.length;
	const anchor = boxes.find((b) => b.column === peerColumn - 1);
	const lines = v.flows.flatMap((f): MapLine[] => {
		const a = f.kind === 'peering' ? anchor : byKey.get(f.from);
		const b = byKey.get(f.to);
		if (!a || !b) return [];
		const look = LINE[f.kind];
		const y1 = a.y + a.h / 2;
		const y2 = b.y + b.h / 2;
		let d: string;
		let x1: number;
		if (a.column === b.column) {
			x1 = a.x + a.w;
			d = `M${x1},${y1} C${x1 + 40},${y1} ${x1 + 40},${y2} ${x1},${y2}`;
		} else {
			const ahead = b.column > a.column;
			x1 = ahead ? a.x + a.w : a.x;
			const x2 = ahead ? b.x : b.x + b.w;
			const mx = Math.round((x1 + x2) / 2);
			d = y1 === y2 ? `M${x1},${y1} L${x2},${y2}` : `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
		}
		const label =
			f.kind === 'web'
				? f.perSecond === null
					? null
					: `${f.perSecond} req/s`
				: f.kind === 'peering'
					? 'peering'
					: f.connections === null
						? null
						: `${f.connections} open`;
		const [dx, dy] = f.kind === 'web' ? [10, -14] : f.kind === 'peering' ? [8, -8] : [32, -8];
		return [
			{
				key: `${f.from}>${f.to}`,
				d,
				colour: look.colour,
				width: look.width,
				opacity: look.opacity,
				dash: look.dash,
				slow: f.kind === 'peering',
				label,
				lx: x1 + dx,
				ly: y1 + dy,
			},
		];
	});
	return {
		key: v.id,
		height,
		head: vpcHead(v),
		boxes: boxes.map(({ column: _column, ...b }) => b),
		lines,
	};
}
