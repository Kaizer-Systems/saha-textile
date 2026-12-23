import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { test } from 'node:test';

import { coreShares } from './inspect.mjs';
import { cpuTicks } from './mac-stats.mjs';
import { macNow } from './runner.mjs';

test('reads each core’s busy and total time from Node’s cores, idle being the only time not busy', () => {
	const times = (user, nice, sys, idle, irq) => ({ model: 'm', speed: 1, times: { user, nice, sys, idle, irq } });
	assert.deepEqual(cpuTicks([times(100, 0, 50, 850, 0), times(10, 5, 5, 970, 10)]), [
		[150, 1000],
		[30, 1000],
	]);
	// Two readings apart give each core's share in between.
	const before = cpuTicks([times(100, 0, 50, 850, 0)]);
	const after = cpuTicks([times(400, 0, 150, 1450, 0)]);
	assert.deepEqual(coreShares(before, after), [40]);
});

test('the Mac now carries one share per core, each between 0 and 100 (R2, G-13)', async () => {
	const mac = await macNow();
	assert.equal(mac.cores.length, cpus().length);
	assert.ok(mac.cores.every((v) => Number.isInteger(v) && v >= 0 && v <= 100));
});
