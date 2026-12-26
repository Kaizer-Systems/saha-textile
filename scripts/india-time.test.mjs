import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import * as shop from '../packages/core-domain/src/days/days.ts';

import { INDIA_TIME_ZONE, indiaClock, indiaDay } from './india-time.mjs';

test('the scripts’ day and clock are the shop’s own, on both sides of India’s midnight', () => {
	assert.equal(INDIA_TIME_ZONE, shop.INDIA_TIME_ZONE);
	for (const at of ['2027-03-31T18:29:59.000Z', '2027-03-31T18:30:00.000Z', '2028-02-29T18:29:59.000Z']) {
		assert.equal(indiaDay(at), shop.istDay(at));
		assert.equal(indiaClock(at).slice(0, 5), shop.indiaClockOf(at));
	}
	assert.equal(indiaClock('2027-03-31T18:29:59.000Z'), '23:59:59');
	assert.match(indiaDay(), /^\d{4}-\d{2}-\d{2}$/);
	assert.match(indiaClock(), /^\d{2}:\d{2}:\d{2}$/);
});

test('the computer’s own clock makes no difference', () => {
	const at = fileURLToPath(new URL('./india-time.mjs', import.meta.url));
	const say = `import(${JSON.stringify(at)}).then((m) => console.log(m.indiaDay('2027-03-31T18:30:00Z'), m.indiaClock('2027-03-31T18:30:00Z')))`;
	for (const TZ of ['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Australia/Lord_Howe']) {
		const run = spawnSync(process.execPath, ['-e', say], { encoding: 'utf8', env: { ...process.env, TZ } });
		assert.equal(run.stdout.trim(), '2027-04-01 00:00:00', TZ);
	}
});
