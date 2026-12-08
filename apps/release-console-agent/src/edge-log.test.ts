import { describe, expect, it } from 'vitest';

import { EdgeReader, MIN_SPAN_MS, TAIL_MAX, TAIL_MIN, edgeHit, nsOf, serviceOfHost, sinceOf } from './edge-log.js';

const T0 = Date.parse('2026-12-07T05:00:00.000Z');
const ID = 'e'.repeat(64);
const ID2 = 'f'.repeat(64);

/** A line as Docker gives it with timestamps: its time, then the edge's JSON (log_format `edge`). */
function line(ms: number, host: string, status: number, seconds: number, nanos = '000000'): string {
	const stamp = new Date(ms).toISOString().replace(/\.(\d{3})Z$/, `.$1${nanos}Z`);
	return `${stamp} ${JSON.stringify({ time: 'x', kind: 'edge', host, status, seconds, uri: '/a', ip: '1.2.3.4' })}`;
}

/** Docker's side: the lines each container holds; a read keeps those at or after `since`, the last `tail` of them. */
function docker(held: Map<string, string[]>) {
	const asked: string[] = [];
	const lines = async (path: string, each: (line: string) => void): Promise<number> => {
		asked.push(path);
		const m =
			/^\/containers\/([0-9a-f]+)\/logs\?stdout=1&stderr=0&timestamps=1&since=(\d+)\.(\d{9})&tail=(\d+)$/.exec(
				path,
			);
		if (!m) throw new Error(`not the log call: ${path}`);
		const all = held.get(m[1] as string);
		if (!all) throw new Error('no such container');
		const since = BigInt(m[2] as string) * 1_000_000_000n + BigInt(m[3] as string);
		const kept = all.slice(-Number(m[4])).filter((l) => {
			const hit = edgeHit(l);
			return hit === null || hit.ns >= since;
		});
		for (const l of kept) each(l);
		return kept.length;
	};
	return { asked, lines };
}

describe('the edge’s request log, read through Docker', () => {
	it('reads one request of a timestamped line, and nothing of anything else', () => {
		expect(edgeHit(line(T0, 'api.sahatextile.com', 502, 0.25, '123456'))).toEqual({
			ns: nsOf(T0) + 123_456n,
			service: 'api',
			status: 502,
			ms: 250,
		});
		// A stamp without its fraction; a missing host is the shop's.
		expect(edgeHit(`2026-12-07T05:00:01Z {"kind":"edge","status":200,"seconds":0}`)).toMatchObject({
			ns: nsOf(T0 + 1000),
			service: 'storefront',
		});
		for (const text of [
			'no stamp at all',
			'2026-13-45T99:00:00Z {"kind":"edge","status":200,"seconds":0}',
			'2026-12-07T05:00:00Z not json',
			'2026-12-07T05:00:00Z null',
			'2026-12-07T05:00:00Z "text"',
			'2026-12-07T05:00:00Z {"kind":"app","status":200,"seconds":0}',
			'2026-12-07T05:00:00Z {"kind":"edge","status":"x","seconds":0}',
			'2026-12-07T05:00:00Z {"kind":"edge","status":200,"seconds":-1}',
			'2026-12-07T05:00:00Z {"kind":"edge","status":200}',
		])
			expect(edgeHit(text)).toBeNull();
	});

	it('names services and times as Docker and this Mac’s request log do', () => {
		expect(
			['api-staging.sahatextile.com', 'Admin.sahatextile.com', 'sahatextile.com', ''].map(serviceOfHost),
		).toEqual(['api', 'admin', 'storefront', 'storefront']);
		expect(sinceOf(nsOf(T0) + 5n)).toBe(`${T0 / 1000}.000000005`);
		expect(nsOf(1.9)).toBe(1_000_000n);
	});

	it('marks where to start on its first read, then counts each request once', async () => {
		const held = new Map([[ID, [line(T0 - 500, 'sahatextile.com', 200, 0.01)]]]);
		const d = docker(held);
		const edge = new EdgeReader(d.lines);
		let t = T0;
		const clock = () => t;
		// The first read only marks the start: nothing is asked of Docker.
		expect(await edge.read([ID], clock)).toBeNull();
		expect(d.asked).toEqual([]);
		held.set(ID, [
			...(held.get(ID) as string[]),
			line(T0 + 100, 'sahatextile.com', 200, 0.02),
			line(T0 + 200, 'api.sahatextile.com', 503, 1.5),
			line(T0 + 300, 'admin.sahatextile.com', 404, 0.3),
			'2026-12-07T05:00:00.400000000Z nginx said something',
		]);
		t = T0 + 2000;
		const first = await edge.read([ID], clock);
		expect(d.asked[0]).toBe(
			`/containers/${ID}/logs?stdout=1&stderr=0&timestamps=1&since=${sinceOf(nsOf(T0))}&tail=${TAIL_MIN}`,
		);
		expect(first).toMatchObject({ seconds: 2, count: 3, e5: 1, e4: 1, errorShare: 1 / 3 });
		expect(first?.buckets).toEqual([1, 0, 0, 0, 1, 0, 1, 0, 0, 0]);
		expect(first?.services.map((s) => [s.service, s.count, s.e5, s.e4])).toEqual([
			['admin', 1, 0, 1],
			['api', 1, 1, 0],
			['storefront', 1, 0, 0],
		]);
		expect(first?.p95).toBeGreaterThan(1000);
		// The next read starts at the last line it counted, and counts nothing twice.
		held.set(ID, [...(held.get(ID) as string[]), line(T0 + 2500, 'sahatextile.com', 200, 0.001)]);
		t = T0 + 4000;
		const next = await edge.read([ID], clock);
		expect(d.asked[1]).toContain(`since=${sinceOf(nsOf(T0 + 300))}`);
		expect(next).toMatchObject({ seconds: 2, count: 1, e5: 0, errorShare: 0 });
		// A quiet two seconds: no requests, the same span read.
		t = T0 + 6000;
		expect(await edge.read([ID], clock)).toMatchObject({ seconds: 2, count: 0, p95: null, services: [] });
		// A clock that did not move still covers a whole second, never a few milliseconds.
		expect((await edge.read([ID], clock))?.seconds).toBe(MIN_SPAN_MS / 1000);
	});

	it('asks for more lines after a full read, and the figures cover only what it held', async () => {
		const held = new Map([[ID, [] as string[]]]);
		const d = docker(held);
		const edge = new EdgeReader(d.lines);
		let t = T0;
		await edge.read([ID], () => t);
		// 300 requests in the last second, more than the 256 a read takes.
		held.set(
			ID,
			Array.from({ length: 300 }, (_, i) => line(T0 + 1000 + i, 'sahatextile.com', 200, 0.01)),
		);
		t = T0 + 2000;
		// Its oldest line was at T0 + 1044: the 256 requests span 0.956 s, counted over a whole second at least.
		expect(await edge.read([ID], () => t)).toMatchObject({ count: 256, seconds: 1 });
		t = T0 + 4000;
		await edge.read([ID], () => t);
		expect(d.asked[1]).toContain(`tail=${TAIL_MIN * 4}`);
		// A quiet read shrinks the ask back, never under TAIL_MIN.
		t = T0 + 6000;
		await edge.read([ID], () => t);
		expect(d.asked[2]).toContain(`tail=${TAIL_MIN}`);
	});

	it('never takes a full read’s rate over less than a second, even when its lines come after the clock read (review R2 #5)', async () => {
		const held = new Map([[ID, [] as string[]]]);
		const d = docker(held);
		let t = T0;
		// The read itself takes time: the clock moves while Docker answers.
		const slow = async (path: string, each: (l: string) => void) => {
			const n = await d.lines(path, each);
			t += 300;
			return n;
		};
		const edge = new EdgeReader(slow);
		await edge.read([ID], () => t);
		t = T0 + 2000;
		// 256 requests stamped after the frame began (T0 + 2000), all inside 255 ms: a full read.
		held.set(
			ID,
			Array.from({ length: 256 }, (_, i) => line(T0 + 2100 + i, 'sahatextile.com', 200, 0.01)),
		);
		const burst = await edge.read([ID], () => t);
		// Not 256,000 a second (0.001 s): over a second at least, from its oldest line to the end of the read.
		expect(burst).toMatchObject({ count: 256, seconds: 1 });
		expect((burst?.count as number) / (burst?.seconds as number)).toBeLessThanOrEqual(256);
	});

	it('never asks for more than TAIL_MAX, and grows with a busy shop', async () => {
		const held = new Map([[ID, [] as string[]]]);
		const d = docker(held);
		const edge = new EdgeReader(d.lines);
		let t = T0;
		await edge.read([ID], () => t);
		for (let round = 0; round < 6; round++) {
			t += 2000;
			held.set(
				ID,
				// TAIL_MAX + 1 lines: every read comes back full, so the tail keeps growing up to its cap.
				Array.from({ length: TAIL_MAX + 1 }, (_, i) =>
					line(t - 1000 + i / 100, 'sahatextile.com', 200, 0.01, ''),
				),
			);
			await edge.read([ID], () => t);
		}
		expect(d.asked.at(-1)).toContain(`tail=${TAIL_MAX}`);
		// A busy but not full read asks for four times what came.
		const calm = new EdgeReader(d.lines);
		held.set(ID, []);
		await calm.read([ID], () => t);
		held.set(
			ID,
			Array.from({ length: 100 }, (_, i) => line(t + 1 + i, 'sahatextile.com', 200, 0.01)),
		);
		const at = t;
		await calm.read([ID], () => at + 2000);
		await calm.read([ID], () => at + 4000);
		expect(d.asked.at(-1)).toContain('tail=400');
		// Tens of thousands of log lines are made and parsed: a slow CI machine needs more than the default 5 s.
	}, 20_000);

	it('keeps each edge’s own cursor and time: one not read this frame is counted over its own time next (review R2 #6)', async () => {
		const held = new Map([
			[ID, [] as string[]],
			[ID2, [] as string[]],
		]);
		const d = docker(held);
		let refuse = '';
		const edge = new EdgeReader((path, each) =>
			path.includes(refuse) && refuse ? Promise.reject(new Error('down')) : d.lines(path, each),
		);
		let t = T0;
		await edge.read([ID, ID2], () => t);
		// Two edges at 10 requests a second each, every frame 2 s.
		const tenASecond = (from: number, to: number) =>
			Array.from({ length: (to - from) / 100 }, (_, i) =>
				line(from + i * 100 + 50, 'sahatextile.com', 200, 0.01),
			);
		const rate = (r: { count: number; seconds: number } | null) => (r ? r.count / r.seconds : null);
		held.set(ID, tenASecond(T0, T0 + 2000));
		held.set(ID2, tenASecond(T0, T0 + 2000));
		t = T0 + 2000;
		expect(rate(await edge.read([ID, ID2], () => t))).toBe(20);
		// The second edge cannot be read this frame: the first one's own 10 a second.
		held.set(ID, tenASecond(T0, T0 + 4000));
		held.set(ID2, tenASecond(T0, T0 + 4000));
		refuse = ID2;
		t = T0 + 4000;
		expect(rate(await edge.read([ID, ID2], () => t))).toBe(10);
		// Both again: the second's 4 s of lines over its own 4 s, so 20 a second, not 30.
		held.set(ID, tenASecond(T0, T0 + 6000));
		held.set(ID2, tenASecond(T0, T0 + 6000));
		refuse = '';
		t = T0 + 6000;
		const both = await edge.read([ID, ID2], () => t);
		expect(rate(both)).toBe(20);
		expect(both?.seconds).toBe(4);
		// None read at all: nothing this frame, and their time waits.
		refuse = 'logs';
		t = T0 + 8000;
		expect(await edge.read([ID, ID2], () => t)).toBeNull();
	});

	it('reads a new edge from where the last read ended, and none at all is no figures', async () => {
		const held = new Map([
			[ID, [] as string[]],
			[ID2, [] as string[]],
		]);
		const d = docker(held);
		const edge = new EdgeReader(d.lines);
		let t = T0;
		await edge.read([ID], () => t);
		// The new edge appears (a deploy replacing one): it is read from where the last read ended.
		held.set(ID2, [line(T0 + 100, 'sahatextile.com', 200, 0.01)]);
		held.set(ID, [line(T0 + 200, 'sahatextile.com', 200, 0.01)]);
		t = T0 + 2000;
		expect(await edge.read([ID, ID2], () => t)).toMatchObject({ count: 2, seconds: 2 });
		expect(d.asked.at(-1)).toContain(`since=${sinceOf(nsOf(T0))}`);
		// The old edge gone: only the new one is read.
		held.set(ID2, []);
		t = T0 + 4000;
		await edge.read([ID2], () => t);
		expect(d.asked.at(-1)).toContain(ID2);
		// No edge at all: nothing, and the next one is counted from then.
		t = T0 + 8000;
		expect(await edge.read([], () => t)).toBeNull();
		held.set(ID, [line(T0 + 8500, 'sahatextile.com', 200, 0.01)]);
		t = T0 + 10_000;
		expect(await edge.read([ID], () => t)).toMatchObject({ count: 1, seconds: 2 });
	});

	it('says nothing, never a false zero, when the lines that came are none of them requests (review R2 #10)', async () => {
		const held = new Map([
			[ID, [] as string[]],
			[ID2, [] as string[]],
		]);
		const d = docker(held);
		const edge = new EdgeReader(d.lines);
		let t = T0;
		await edge.read([ID, ID2], () => t);
		// Another log format: stamps without Z, and lines of another kind.
		const other = [
			'2026-12-07T05:00:01.000000000+00:00 {"kind":"edge","status":200,"seconds":0.01}',
			'2026-12-07T05:00:01.100000000Z {"status":200,"seconds":0.01}',
		];
		held.set(ID, other);
		t = T0 + 2000;
		expect(await edge.read([ID], () => t)).toBeNull();
		// It is read again from the same place next time; another edge that reads well still counts.
		held.set(ID2, [line(T0 + 3000, 'sahatextile.com', 200, 0.01)]);
		t = T0 + 4000;
		const one = await edge.read([ID, ID2], () => t);
		expect(one).toMatchObject({ count: 1 });
		expect(d.asked.filter((p) => p.includes(ID)).every((p) => p.includes(`since=${sinceOf(nsOf(T0))}`))).toBe(true);
	});

	it('scales an edge whose lines cover less time than the frame, and caps the frame at a week', async () => {
		const held = new Map([
			[ID, [] as string[]],
			[ID2, [] as string[]],
		]);
		const d = docker(held);
		let refuse = false;
		const edge = new EdgeReader((path, each) =>
			refuse && path.includes(ID) ? Promise.reject(new Error('down')) : d.lines(path, each),
		);
		let t = T0;
		await edge.read([ID, ID2], () => t);
		// A full read on the first edge (256 lines in 0.5 s) beside a calm 2 s on the second: the first counts as
		// its rate over the frame's 2 s.
		held.set(
			ID,
			Array.from({ length: 300 }, (_, i) => line(T0 + 1000 + i * 2, 'sahatextile.com', 200, 0.01)),
		);
		held.set(ID2, [line(T0 + 500, 'api.sahatextile.com', 200, 0.01)]);
		t = T0 + 2000;
		const mixed = await edge.read([ID, ID2], () => t);
		expect(mixed?.seconds).toBe(2);
		expect(mixed?.services.map((s) => [s.service, s.count])).toEqual([
			['api', 1],
			['storefront', 512],
		]);
		// The first edge unreadable for ten days: its next figures say a week at most.
		refuse = true;
		t = T0 + 10 * 86_400_000;
		await edge.read([ID, ID2], () => t);
		refuse = false;
		held.set(ID, [line(t - 1000, 'sahatextile.com', 200, 0.01)]);
		expect((await edge.read([ID, ID2], () => t))?.seconds).toBe(7 * 86_400);
	});
});
