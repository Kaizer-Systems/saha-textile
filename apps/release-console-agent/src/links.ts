/**
 * Who calls whom among a server's containers (brief D2.2's live map): each container's own TCP table
 * (`/proc/<pid>/net/tcp` and `tcp6` of its main process, read through the host's /proc), every open
 * connection counted once, by the listening port it reached.
 */

const MAPPED_V4 = '0000000000000000FFFF0000';

/** A TCP table address (`0100007F:1F90`) → `[ip, port]`; a true IPv6 peer → null. */
export function tcpAddress(hex: string): [string, number] | null {
	const [ip = '', port = ''] = hex.split(':');
	const v4 = ip.length === 32 && ip.toUpperCase().startsWith(MAPPED_V4) ? ip.slice(24) : ip;
	if (v4.length !== 8) return null;
	const parts = (v4.match(/../g) as string[]).reverse().map((x) => parseInt(x, 16));
	return [parts.join('.'), parseInt(port, 16)];
}

interface Row {
	local: [string, number] | null;
	remote: [string, number] | null;
	state: string;
}
function rowsOf(text: string): Row[] {
	return text
		.split('\n')
		.map((l) => l.trim().split(/\s+/))
		.filter((p) => /^\d+:$/.test(p[0] as string))
		.map((p) => ({ local: tcpAddress(p[1] ?? ''), remote: tcpAddress(p[2] ?? ''), state: p[3] ?? '' }));
}

/** Each container's table and every container's address → who calls whom, with how many connections. */
export function linksOf(
	tables: { name: string; text: string }[],
	ips: Map<string, string>,
): { from: string; to: string; port: number; connections: number }[] {
	const rows = tables.map((t) => ({ name: t.name, rows: rowsOf(t.text) }));
	const listening = new Map(
		rows.map((t) => [
			t.name,
			new Set(t.rows.filter((r) => r.state === '0A' && r.local).map((r) => (r.local as [string, number])[1])),
		]),
	);
	const seen = new Set<string>();
	const count = new Map<string, number>();
	for (const t of rows)
		for (const r of t.rows) {
			if (r.state !== '01' || !r.local || !r.remote) continue;
			const peer = ips.get(r.remote[0]);
			if (!peer || peer === t.name) continue;
			const out = listening.get(peer)?.has(r.remote[1]);
			const into = listening.get(t.name)?.has(r.local[1]);
			if (!out && !into) continue;
			const [from, to, port, key] = out
				? [t.name, peer, r.remote[1], `${r.local.join(':')}>${r.remote.join(':')}`]
				: [peer, t.name, r.local[1], `${r.remote.join(':')}>${r.local.join(':')}`];
			if (seen.has(key)) continue;
			seen.add(key);
			const k = `${from}|${to}|${port}`;
			count.set(k, (count.get(k) ?? 0) + 1);
		}
	return [...count.entries()]
		.map(([k, n]) => {
			const [from = '', to = '', port = '0'] = k.split('|');
			return { from, to, port: Number(port), connections: n };
		})
		.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.port - b.port);
}

/** A container's addresses on its networks, from its facts (`NetworkSettings.Networks.*.IPAddress`). */
export function addressesOf(facts: unknown): string[] {
	const nets = (facts as { NetworkSettings?: { Networks?: Record<string, { IPAddress?: unknown }> } })
		?.NetworkSettings?.Networks;
	return Object.values(nets ?? {})
		.map((n) => n.IPAddress)
		.filter((ip): ip is string => typeof ip === 'string' && ip.length > 0);
}
