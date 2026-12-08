import { describe, expect, it } from 'vitest';

import { MAX_PIDS, type ProcTicks, argsOf, pidsOf, procStat, readProcesses, rssKbOf } from './processes.js';

/** A `/proc/<pid>/stat` line: utime, stime, threads, start (ticks) and resident pages where Linux puts them. */
const stat = (pid: number, name: string, utime: number, stime: number, threads = 1, start = 1000, pages = 10) =>
	`${pid} (${name}) S 1 1 1 0 -1 4194560 100 0 0 0 ${utime} ${stime} 0 0 20 0 ${threads} 0 ${start} 1000000 ${pages} 0`;

describe('the processes inside a container, from the host’s /proc', () => {
	it('reads stat, status and process lists', () => {
		expect(procStat(stat(7, 'node', 300, 100, 11, 5000, 40))).toEqual({
			command: 'node',
			ticks: 400,
			threads: 11,
			start: 5000,
			pages: 40,
		});
		// The name may hold spaces and brackets.
		expect(procStat(stat(8, 'a) b (c', 1, 1))?.command).toBe('a) b (c');
		expect([
			procStat(''),
			procStat('7 node S'),
			procStat('7 (x) S 1'),
			procStat(stat(7, 'x', Number.NaN, 1)),
		]).toEqual([null, null, null, null]);
		expect(procStat(') 7 (')).toBeNull();
		expect([rssKbOf('Name:\tnode\nVmRSS:\t  9216 kB\n'), rssKbOf('Name:\tkthreadd\n')]).toEqual([9216, null]);
		expect(pidsOf('12\n0\n13\nx\n')).toEqual([12, 13]);
		expect(pidsOf('5 6 ')).toEqual([5, 6]);
		expect(pidsOf(Array.from({ length: 100 }, (_, i) => i + 1).join('\n'))).toHaveLength(MAX_PIDS);
	});

	it('hides every value of a secret-looking name on a command line', () => {
		const cmd = (...words: string[]) => `${words.join('\0')}\0`;
		expect(argsOf(cmd('node', '--max-old-space-size=384', 'dist/main.js'))).toBe(
			'node --max-old-space-size=384 dist/main.js',
		);
		expect(argsOf(cmd('redis-server', '--requirepass', 'hunter2', '--appendonly', 'yes'))).toBe(
			'redis-server --requirepass {{requirepass}} --appendonly yes',
		);
		expect(argsOf(cmd('app', 'MONGO_PASSWORD=hunter2', '--api-key=abc'))).toBe(
			'app MONGO_PASSWORD={{MONGO_PASSWORD}} --api-key={{api-key}}',
		);
		expect(argsOf(cmd('mongosh', 'mongodb://app:hunter2@mongo:27017/db'))).toBe(
			'mongosh mongodb://app:{{password}}@mongo:27017/db',
		);
		// When unsure, hidden: a flag that may take a value hides the word after it.
		expect(argsOf(cmd('mongod', '--auth', '--bind_ip_all'))).toBe('mongod --auth {{auth}}');
		expect(argsOf(cmd('x', '--token'))).toBe('x --token');
		expect(argsOf(cmd('a'.repeat(300)))).toHaveLength(240);
		expect(argsOf('')).toBe('');
	});

	it('hides each form the review found shown (review R2 #3)', () => {
		const cmd = (...words: string[]) => `${words.join('\0')}\0`;
		const cases: [string, string][] = [
			[cmd('redis-cli', '-a', 'hunter2', 'ping'), 'redis-cli -a {{a}} ping'],
			[cmd('mongosh', '-u', 'root', '-p', 'hunter2'), 'mongosh -u root -p {{p}}'],
			[cmd('mysql', '-phunter2'), 'mysql -p{{p}}'],
			[cmd('curl', '-u', 'user:hunter2', 'https://x.test'), 'curl -u user:{{password}} https://x.test'],
			[cmd('curl', '--user', 'user:hunter2'), 'curl --user user:{{password}}'],
			[cmd('app', '--db', 'redis://:hunter2@redis:6379'), 'app --db redis://:{{password}}@redis:6379'],
			[cmd('app', 'redis://user:pa@ss@host/0'), 'app redis://user:{{password}}@host/0'],
			[
				cmd('curl', 'https://api.test/x?a=1&token=hunter2&b=2'),
				'curl https://api.test/x?a=1&token={{token}}&b=2',
			],
			[cmd('curl', '-H', 'Authorization: Bearer hunter2'), 'curl -H Authorization: Bearer {{secret}}'],
			[cmd('curl', '-H', 'X-Api-Key: hunter2'), 'curl -H X-Api-Key: {{secret}}'],
			[cmd('curl', '-H', 'Cookie: sid=hunter2'), 'curl -H Cookie: {{secret}}'],
			[cmd('app', '--jwt', 'eyJhbGciOi'), 'app --jwt {{jwt}}'],
			[cmd('app', 'SESSION_COOKIE=hunter2'), 'app SESSION_COOKIE={{SESSION_COOKIE}}'],
			[cmd('app', '--password', '-hunter2'), 'app --password {{password}}'],
			[
				cmd('sh', '-c', "mongosh --password hunter2 --eval 'db.x()'"),
				"sh -c mongosh --password {{password}} --eval 'db.x()'",
			],
			[
				cmd('sh', '-c', "curl -H 'Authorization: Basic aHVudGVyMg==' x"),
				"sh -c curl -H 'Authorization: Basic {{secret}} x",
			],
		];
		for (const [line, shown] of cases) {
			expect(argsOf(line)).toBe(shown);
			expect(argsOf(line)).not.toContain('hunter2');
		}
	});

	it('lists the busiest first, with CPU since the frame before, from the cgroup or the main process', async () => {
		const files: Record<string, string> = {
			'/cg/app/cgroup.procs': '10\n11\n12\n',
			'/proc/10/stat': stat(10, 'node', 100, 0, 11, 2000, 50),
			'/proc/10/status': 'VmRSS:\t 2048 kB\n',
			'/proc/10/cmdline': 'node\0dist/main.js\0',
			'/proc/11/stat': stat(11, 'sh', 10, 0, 1, 1000, 5),
			'/proc/11/status': 'VmRSS:\t 512 kB\n',
			// 12 went away between the list and its stat.
		};
		const read = async (path: string) => {
			const text = files[path];
			if (text === undefined) throw new Error('gone');
			return text;
		};
		const place = { hostProc: '/proc', cgroupDir: '/cg/app', pid: 10 };
		let before = new Map<number, ProcTicks>();
		let next = new Map<number, ProcTicks>();
		const first = await readProcesses(read, place, before, next, 1000, 100);
		// No CPU on the first reading: the larger one first. A kernel-like process with no command line keeps its name.
		expect(first).toEqual([
			{ pid: 10, command: 'node', args: 'node dist/main.js', cpu: null, rssKb: 2048, threads: 11, elapsedS: 80 },
			{ pid: 11, command: 'sh', args: 'sh', cpu: null, rssKb: 512, threads: 1, elapsedS: 90 },
		]);
		expect([...next.keys()]).toEqual([10, 11]);
		before = next;
		next = new Map();
		// Two seconds later: 11 spent half a core, 10 nothing; 11 comes first.
		files['/proc/10/stat'] = stat(10, 'node', 100, 0, 11, 2000, 50);
		files['/proc/11/stat'] = stat(11, 'sh', 60, 50, 1, 1000, 5);
		const second = await readProcesses(read, place, before, next, 3000, null);
		expect(second.map((p) => [p.pid, p.cpu, p.elapsedS])).toEqual([
			[11, 50, null],
			[10, 0, null],
		]);
		// A counter that went back (a new process with the same pid), or no time passed: no CPU figure.
		before = next;
		files['/proc/11/stat'] = stat(11, 'sh', 1, 0);
		const again = await readProcesses(read, place, before, new Map(), 3000, null);
		expect(again.map((p) => p.cpu)).toEqual([null, null]);
		// No cgroup folder (Docker's stats stood in): the main process and its children.
		files['/proc/10/task/10/children'] = '11 ';
		const main = await readProcesses(read, { ...place, cgroupDir: null }, new Map(), new Map(), 1000, 100);
		expect(main.map((p) => p.pid)).toEqual([10, 11]);
		// An empty cgroup list falls back the same way; nothing readable is nothing.
		files['/cg/app/cgroup.procs'] = '';
		expect((await readProcesses(read, place, new Map(), new Map(), 1000, 100)).map((p) => p.pid)).toEqual([10, 11]);
		expect(await readProcesses(read, { ...place, pid: 99 }, new Map(), new Map(), 1000, 100)).toEqual([]);
	});

	it('reads the main process and its children where the cgroup lists other pids as 0, as deployed (review R2 #4)', async () => {
		// The agent's own PID namespace: the kernel shows the container's pids in cgroup.procs as 0.
		const files: Record<string, string> = {
			'/cg/app/cgroup.procs': '0\n0\n0\n',
			'/proc/10/task/10/children': '11',
			'/proc/10/stat': stat(10, 'node', 1, 0),
			'/proc/11/stat': stat(11, 'sh', 1, 0),
		};
		const read = async (path: string) => files[path] ?? Promise.reject(new Error('gone'));
		const list = await readProcesses(
			read,
			{ hostProc: '/proc', cgroupDir: '/cg/app', pid: 10 },
			new Map(),
			new Map(),
			1000,
			100,
		);
		expect(list.map((p) => p.pid)).toEqual([10, 11]);
	});

	it('never compares a pid used again by another process, nor lends one process another’s words (review R2 #13)', async () => {
		let stats = 0;
		const files: Record<string, string> = {
			'/cg/app/cgroup.procs': '10\n11\n',
			'/proc/10/stat': stat(10, 'node', 100, 0, 1, 2000),
			'/proc/11/stat': stat(11, 'sh', 10, 0, 1, 1000),
			'/proc/11/cmdline': 'sh\0',
		};
		const read = async (path: string) => {
			// Between the first look and the second, pid 10 ends and another process starts with its pid.
			if (path === '/proc/10/stat' && ++stats > 1) return stat(10, 'other', 999, 0, 1, 9000);
			return files[path] ?? Promise.reject(new Error('gone'));
		};
		const place = { hostProc: '/proc', cgroupDir: '/cg/app', pid: 10 };
		const before = new Map<number, ProcTicks>([
			[10, [50, 0, 2000]],
			// pid 11 was another process last frame (it started at another time): no CPU figure from it.
			[11, [1, 0, 500]],
		]);
		const next = new Map<number, ProcTicks>();
		const list = await readProcesses(read, place, before, next, 1000, 100);
		// pid 10 changed under the reads: left out, never shown with the other one's command line.
		expect(list.map((p) => [p.pid, p.cpu])).toEqual([[11, null]]);
		expect(next.get(11)).toEqual([10, 1000, 1000]);
	});
});
