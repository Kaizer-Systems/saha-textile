import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { Agent, type AgentIo } from './agent.js';
import { cgroupDirs, cgroupPathOf, cpuShare, ioBytes, keyed, readCgroup, wholeNumber } from './cgroup.js';
import { signer } from './sign.js';

const KEY = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);

/** A host as the agent sees it: `files` (path → text) written under a new temporary folder. */
function host(files: Record<string, string>): { root: string; proc: string; cg: string } {
	const root = mkdtempSync(join(tmpdir(), 'agent-cgroup-'));
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return { root, proc: join(root, 'proc'), cg: join(root, 'cgroup') };
}

const DEV = [
	'Inter-|   Receive',
	' face |bytes    packets',
	'    lo: 900 9 0 0 0 0 0 0 900 9 0 0 0 0 0 0',
	'  eth0: 1000 10 0 0 0 0 0 0 2000 20 0 0 0 0 0 0',
	'  eth1: 5 1 0 0 0 0 0 0 7 1 0 0 0 0 0 0',
].join('\n');

const read = (path: string) => readFile(path, 'utf8');

describe('a container’s figures from its cgroup v2 files', () => {
	it('reads each file’s own form', () => {
		expect([wholeNumber('5000\n'), wholeNumber('max\n'), wholeNumber(null), wholeNumber('')]).toEqual([
			5000,
			null,
			null,
			null,
		]);
		expect(keyed('usage_usec 500\nuser_usec 3\n', 'usage_usec')).toBe(500);
		expect(keyed('anon 1\ninactive_file 20\n', 'inactive_file')).toBe(20);
		expect([keyed('user_usec 3', 'usage_usec'), keyed(null, 'usage_usec')]).toEqual([null, null]);
		expect(ioBytes('8:0 rbytes=10 wbytes=20 rios=1 wios=2 dbytes=0 dios=0\n8:16 rbytes=5 wbytes=1\n')).toEqual({
			read: 15,
			write: 21,
		});
		expect(ioBytes('')).toEqual({ read: 0, write: 0 });
	});

	it('finds the cgroup: the process’s own path, else systemd’s place, then cgroupfs’s', () => {
		expect(cgroupPathOf(`0::/system.slice/docker-${A}.scope\n`)).toBe(`/system.slice/docker-${A}.scope`);
		// A cgroup v1 line or two before it changes nothing.
		expect(cgroupPathOf(`12:memory:/docker/${A}\n0::/docker/${A}\n`)).toBe(`/docker/${A}`);
		// Seen from a cgroup namespace of its own the path climbs out, and leads nowhere.
		expect(cgroupPathOf(`0::/../../system.slice/docker-${A}.scope\n`)).toBeNull();
		expect([cgroupPathOf('0::/\n'), cgroupPathOf('')]).toEqual([null, null]);
		expect(cgroupDirs('/kubepods/pod1/c1', A)).toEqual(['/kubepods/pod1/c1']);
		expect(cgroupDirs(null, A)).toEqual([`/system.slice/docker-${A}.scope`, `/docker/${A}`]);
	});

	it('works CPU out as a share of one core between two readings', () => {
		// 1 s of CPU time in 2 s.
		expect(cpuShare([2_000_000, 3000], [1_000_000, 1000])).toBe(50);
		expect(cpuShare([1_234_567, 2000], [0, 1000])).toBe(123.5);
		// None on the first reading, when no time passed, or when the container started again.
		expect(cpuShare([5, 1000], undefined)).toBeNull();
		expect(cpuShare([9, 1000], [5, 1000])).toBeNull();
		expect(cpuShare([1, 2000], [5, 1000])).toBeNull();
	});

	it('reads systemd’s, its own and cgroupfs’s places, and nothing where the files are missing', async () => {
		const scope = `cgroup/system.slice/docker-${A}.scope`;
		const h = host({
			[`${scope}/cpu.stat`]: 'usage_usec 1000\nuser_usec 600\nsystem_usec 400\n',
			[`${scope}/memory.current`]: '5000\n',
			[`${scope}/memory.max`]: 'max\n',
			[`${scope}/memory.stat`]: 'anon 4000\ninactive_file 1000\n',
			[`${scope}/io.stat`]: '8:0 rbytes=7 wbytes=9 rios=1 wios=1 dbytes=0 dios=0\n',
			'proc/42/net/dev': DEV,
			// Its own path, with only the two files that must be there.
			'proc/43/cgroup': '0::/kubepods/pod1/c1\n',
			'cgroup/kubepods/pod1/c1/cpu.stat': 'usage_usec 70\n',
			'cgroup/kubepods/pod1/c1/memory.current': '100\n',
			'cgroup/kubepods/pod1/c1/memory.max': '2048\n',
			// cgroupfs's place, the path seen from another namespace; the page cache above the memory used.
			'proc/44/cgroup': `0::/../docker/${C}\n`,
			[`cgroup/docker/${C}/cpu.stat`]: 'usage_usec 3\n',
			[`cgroup/docker/${C}/memory.current`]: '10\n',
			[`cgroup/docker/${C}/memory.stat`]: 'inactive_file 50\n',
			[`cgroup/docker/${C}/io.stat`]: '',
			// A cgroup with no CPU time, or no memory figure, is no use.
			'proc/45/cgroup': '0::/no-time\n',
			'cgroup/no-time/cpu.stat': 'user_usec 1\n',
			'cgroup/no-time/memory.current': '1\n',
			'proc/48/cgroup': '0::/no-memory\n',
			'cgroup/no-memory/cpu.stat': 'usage_usec 1\n',
		});
		const place = (id: string, pid: number) => ({ cgroupRoot: h.cg, hostProc: h.proc, id, pid });
		expect(await readCgroup(read, place(A, 42), () => 123)).toEqual({
			dir: `${h.cg}/system.slice/docker-${A}.scope`,
			usage: [1000, 123],
			figures: { mem: 4000, memLimit: null, netRx: 1005, netTx: 2007, blkRead: 7, blkWrite: 9 },
		});
		expect(await readCgroup(read, place(B, 43), () => 124)).toEqual({
			dir: `${h.cg}/kubepods/pod1/c1`,
			usage: [70, 124],
			figures: { mem: 100, memLimit: 2048, netRx: null, netTx: null, blkRead: null, blkWrite: null },
		});
		expect(await readCgroup(read, place(C, 44), () => 125)).toEqual({
			dir: `${h.cg}/docker/${C}`,
			usage: [3, 125],
			figures: { mem: 0, memLimit: null, netRx: null, netTx: null, blkRead: 0, blkWrite: 0 },
		});
		expect(await readCgroup(read, place(B, 45), () => 126)).toBeNull();
		expect(await readCgroup(read, place(B, 46), () => 127)).toBeNull();
		expect(await readCgroup(read, place(B, 48), () => 128)).toBeNull();
	});

	it('gives the agent each container’s figures from its cgroup, Docker’s stats only when it has none', async () => {
		const scope = `cgroup/system.slice/docker-${A}.scope`;
		const h = host({
			[`${scope}/cpu.stat`]: 'usage_usec 1000000\n',
			[`${scope}/memory.current`]: '5000\n',
			[`${scope}/memory.max`]: '8000\n',
			'proc/42/net/dev': DEV,
		});
		let t = Date.parse('2026-12-06T10:00:00.000Z');
		const stats: string[] = [];
		const io: AgentIo = {
			readFile: read,
			disk: async () => null,
			docker: async (path) => {
				if (path === '/containers/json?all=1')
					return [
						{ Id: A, Names: ['/saha-textile-api-1'] },
						{ Id: B, Names: ['/saha-textile-web-1'] },
					];
				if (path === `/containers/${A}/json`) return { State: { Status: 'running', Pid: 42 } };
				if (path === `/containers/${B}/json`) return { State: { Status: 'running', Pid: 47 } };
				// The volumes' sizes (Run › Layout) are not a container's figures.
				if (path === '/system/df?type=volume') return { Volumes: [] };
				// Nor is Docker's version (the Server page's title).
				if (path === '/version') return { Version: '29.1.2' };
				stats.push(path);
				return { memory_stats: { usage: 300, limit: 900 } };
			},
			dockerLogs: async () => 0,
			now: () => t,
		};
		const agent = new Agent(
			{ server: 'app-1', environment: 'staging', hostProc: h.proc, cgroupRoot: h.cg },
			io,
			signer(KEY),
		);
		const figures = async () =>
			(await agent.frame()).containers.map(({ cpu, mem, memLimit, netRx }) => ({ cpu, mem, memLimit, netRx }));
		expect(await figures()).toEqual([
			{ cpu: null, mem: 5000, memLimit: 8000, netRx: 1005 },
			{ cpu: null, mem: 300, memLimit: 900, netRx: null },
		]);
		// Only the container with no cgroup files asked Docker.
		expect(stats).toEqual([`/containers/${B}/stats?stream=false&one-shot=true`]);
		writeFileSync(join(h.cg, 'system.slice', `docker-${A}.scope`, 'cpu.stat'), 'usage_usec 2500000\n');
		t += 2000;
		expect((await figures())[0]).toEqual({ cpu: 75, mem: 5000, memLimit: 8000, netRx: 1005 });
	});
});
