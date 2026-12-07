import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ALLOWED, DockerRefused, LOG_CALL, LOG_MAX_LINE, LogLines, dockerGet, dockerLogLines } from './docker.js';

const ID = 'e'.repeat(64);
const PATH = `/containers/${ID}/logs?stdout=1&stderr=0&timestamps=1&since=1765083600.000000000&tail=256`;

/** One frame of Docker's multiplexed stream: the stream (1 = standard output), three zeros, the length, the bytes. */
function frame(text: string, stream = 1): Buffer {
	const body = Buffer.from(text, 'utf8');
	const head = Buffer.alloc(8);
	head[0] = stream;
	head.writeUInt32BE(body.length, 4);
	return Buffer.concat([head, body]);
}

function collect(): { lines: string[]; reader: LogLines } {
	const lines: string[] = [];
	return { lines, reader: new LogLines((l) => lines.push(l)) };
}

describe('Docker’s fifth call: the edge’s log', () => {
	it('is on the fixed list exactly, and only as the log call', async () => {
		expect(ALLOWED).toHaveLength(5);
		expect(LOG_CALL.test(PATH)).toBe(true);
		for (const bad of [
			PATH.replace('stderr=0', 'stderr=1'),
			PATH.replace('stdout=1&', ''),
			`${PATH}&follow=1`,
			PATH.replace('tail=256', 'tail=all'),
			PATH.replace('since=1765083600.000000000', 'since=0'),
			`/containers/${ID}/logs?stdout=1&stderr=0&timestamps=1&since=1.000000000&tail=123456`,
		])
			expect(LOG_CALL.test(bad)).toBe(false);
		await expect(dockerLogLines('/nowhere', `/containers/${ID}/json`, () => undefined)).rejects.toBeInstanceOf(
			DockerRefused,
		);
		// The log call never goes through the JSON reader.
		await expect(dockerGet('/nowhere', PATH)).rejects.toBeInstanceOf(DockerRefused);
	});

	it('reads lines out of frames, however the chunks cut them', () => {
		const { lines, reader } = collect();
		const stream = Buffer.concat([frame('2026 a\n'), frame('2026 b\n2026 c'), frame('d\n'), frame('2026 é\n')]);
		// Cut into 3-byte chunks: a frame's head, its body and a character are all split somewhere.
		for (let i = 0; i < stream.length; i += 3) reader.push(stream.subarray(i, i + 3));
		reader.push(Buffer.alloc(0));
		reader.end();
		expect(lines).toEqual(['2026 a', '2026 b', '2026 cd', '2026 é']);
	});

	it('joins a line Docker cut into stamped pieces, held across chunks (review R2 #8)', () => {
		const lines: string[] = [];
		const reader = new LogLines((l) => lines.push(l), true);
		const stamp = (n: number) => `2026-12-07T05:00:00.00000000${n}Z `;
		const stream = Buffer.concat([
			frame(`${stamp(1)}{"kind":"edge",`),
			frame(`${stamp(2)}"status":502,`),
			frame(`${stamp(3)}"seconds":0.1}\n`),
			frame(`${stamp(4)}next\n`),
			// An empty frame changes nothing.
			frame(''),
		]);
		for (let i = 0; i < stream.length; i += 5) reader.push(stream.subarray(i, i + 5));
		reader.end();
		expect(lines).toEqual([`${stamp(1)}{"kind":"edge","status":502,"seconds":0.1}`, `${stamp(4)}next`]);
		// Without stamps (a raw reader), pieces are joined as they come.
		const plain = collect();
		plain.reader.push(frame('a'));
		plain.reader.push(frame('b\n'));
		expect(plain.lines).toEqual(['ab']);
	});

	it('skips every line over the cap, whole, even one complete inside a frame (review R2 #9)', () => {
		const { lines, reader } = collect();
		// 200,000 characters arriving in one frame, then a short line: only the short one passes.
		reader.push(frame(`2026 ${'x'.repeat(200_000)}\n2026 short\n`));
		// A line of exactly the cap passes.
		const fits = `2026 ${'y'.repeat(LOG_MAX_LINE - 5)}`;
		reader.push(frame(`${fits}\n`));
		expect(lines).toEqual(['2026 short', fits]);
		// A frame cut short by the end of the stream: what came is its line.
		const cut = collect();
		const head = Buffer.alloc(8);
		head[0] = 1;
		head.writeUInt32BE(100, 4);
		cut.reader.push(Buffer.concat([head, Buffer.from('2026 cut')]));
		cut.reader.end();
		expect(cut.lines).toEqual(['2026 cut']);
	});

	it('reads a raw stream (a container with a terminal), and its last line without a break', () => {
		const { lines, reader } = collect();
		const text = Buffer.from('2026 x\n2026 é\n2026 last', 'utf8');
		for (let i = 0; i < text.length; i += 4) reader.push(text.subarray(i, i + 4));
		reader.end();
		reader.end();
		expect(lines).toEqual(['2026 x', '2026 é', '2026 last']);
	});

	it('skips a line too long to keep, whole', () => {
		const { lines, reader } = collect();
		reader.push(Buffer.from(`2026 ${'x'.repeat(LOG_MAX_LINE)}`));
		reader.push(Buffer.from('still the long one\n2026 next\n2026 '));
		reader.push(Buffer.from('y'.repeat(LOG_MAX_LINE)));
		// The rest of that long line, with no break before the stream ends, is not a line either.
		reader.push(Buffer.from('tail of it'));
		reader.end();
		expect(lines).toEqual(['2026 next']);
	});

	it('reads from the socket, stops at its byte limit, and gives up on a Docker that refuses or never answers', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'agent-logs-'));
		const sock = join(dir, 'd.sock');
		const server = createServer((req, res) => {
			if (req.url?.includes('tail=500')) {
				res.statusCode = 404;
				return res.end('no such container');
			}
			if (req.url?.includes('tail=999')) {
				// Far more than the limit, in many writes: the read stops early and uses what came.
				res.write(frame('2026 a\n2026 b\n'));
				const timer = setInterval(() => res.write(frame(`2026 ${'z'.repeat(100)}\n`)), 1);
				res.on('close', () => clearInterval(timer));
				return;
			}
			res.end(Buffer.concat([frame('2026 one\n'), frame('2026 two\n')]));
		});
		await new Promise<void>((r) => server.listen(sock, r));
		const seen: string[] = [];
		expect(await dockerLogLines(sock, PATH, (l) => seen.push(l))).toBe(2);
		expect(seen).toEqual(['2026 one', '2026 two']);
		await expect(dockerLogLines(sock, PATH.replace('tail=256', 'tail=500'), () => undefined)).rejects.toThrow(
			'Docker answered 404',
		);
		const cut: string[] = [];
		const count = await dockerLogLines(sock, PATH.replace('tail=256', 'tail=999'), (l) => cut.push(l), 5000, 2000);
		expect(cut.slice(0, 2)).toEqual(['2026 a', '2026 b']);
		expect(count).toBe(cut.length);
		expect(count).toBeLessThan(40);
		await expect(dockerLogLines(join(dir, 'none.sock'), PATH, () => undefined)).rejects.toThrow();
		server.closeAllConnections();
		server.close();
		const silent = join(dir, 'silent.sock');
		const mute = createServer(() => undefined);
		await new Promise<void>((r) => mute.listen(silent, r));
		await expect(dockerLogLines(silent, PATH, () => undefined, 50)).rejects.toThrow('did not answer in time');
		mute.closeAllConnections();
		mute.close();
	});
});
