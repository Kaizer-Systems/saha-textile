import { describe, expect, it } from 'vitest';

import { SystemReader, cgroupUsageUsec, cpuPctBetween, cpuPressure, cpuSample, memAvailableMb } from './system.js';

describe('the host’s figures', () => {
	it('reads CPU time, and the share busy between two readings', () => {
		const before = cpuSample('cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 1 2 3 4\n');
		const after = cpuSample('cpu  200 0 200 1300 300 0 0 0 0 0\n');
		expect(before).toEqual({ busy: 200, total: 1000 });
		expect(cpuPctBetween(before as never, after as never)).toBe(20);
		expect(cpuPctBetween(after as never, after as never)).toBeNull();
		expect(cpuSample('cpu 1 2 3')).toEqual({ busy: 6, total: 6 });
		expect(cpuSample('nothing')).toBeNull();
	});

	it('reads pressure, memory and a copy’s CPU counter', () => {
		expect(
			cpuPressure('some avg10=12.50 avg60=3.00 avg300=1.00 total=1\nfull avg10=0.00 avg60=0 avg300=0 total=0\n'),
		).toBe(12.5);
		expect(cpuPressure('')).toBeNull();
		expect(memAvailableMb('MemTotal:       8000000 kB\nMemAvailable:    2097152 kB\n')).toBe(2048);
		expect(memAvailableMb('')).toBeNull();
		expect(cgroupUsageUsec('usage_usec 123456\nuser_usec 1\n')).toBe(123456);
		expect(cgroupUsageUsec('')).toBeNull();
	});

	it('reads them from the host’s mounts, null for a file it cannot read', async () => {
		const files: Record<string, string> = {
			'/p/stat': 'cpu  1 0 1 8 0 0 0 0\n',
			'/p/pressure/cpu': 'some avg10=1.00 avg60=0 avg300=0 total=0\n',
			'/p/meminfo': 'MemAvailable: 1048576 kB\n',
			'/c/system.slice/docker-a.scope/cpu.stat': 'usage_usec 5\n',
		};
		const reader = new SystemReader('/p', '/c', async (path) => {
			const text = files[path];
			if (text === undefined) throw new Error('missing');
			return text;
		});
		expect(await reader.cpu()).toEqual({ busy: 2, total: 10 });
		expect(await reader.pressure()).toBe(1);
		expect(await reader.memAvailableMb()).toBe(1024);
		expect(await reader.copyUsageUsec('system.slice/docker-a.scope')).toBe(5);
		const empty = new SystemReader('/none', '/none', async () => {
			throw new Error('missing');
		});
		expect([
			await empty.cpu(),
			await empty.pressure(),
			await empty.memAvailableMb(),
			await empty.copyUsageUsec('x'),
		]).toEqual([null, null, null, null]);
		expect(await new SystemReader('/definitely/not/here', '/nope').cpu()).toBeNull();
	});
});
