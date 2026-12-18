import assert from 'node:assert/strict';
import test from 'node:test';

import { pullPlugs } from './plug-puller.mjs';

/** Timers run by hand: `due()` lists what waits, `run()` fires the next one. */
function handTimers() {
	const waiting = [];
	return {
		timers: {
			set: (run, ms) => {
				const timer = { run, ms };
				waiting.push(timer);
				return timer;
			},
			clear: (timer) => {
				const at = waiting.indexOf(timer);
				if (at >= 0) waiting.splice(at, 1);
			},
		},
		due: () => waiting.map((timer) => timer.ms),
		run: () => waiting.shift().run(),
	};
}

function copiesLog() {
	const events = [];
	const copy = (label) => ({
		label,
		kill: () => events.push(`kill ${label}`),
		start: () => events.push(`start ${label}`),
	});
	return { events, copies: [copy('API, copy 1'), copy('API, copy 2'), copy('Worker, copy 1')] };
}

test('one copy at a time is killed, started again after backMs, and the next pull is planned', () => {
	const { events, copies } = copiesLog();
	const hand = handTimers();
	const lines = [];
	const rolls = [0.5, 0.99, 0, 0];
	const drill = pullPlugs({
		copies,
		everyMs: [20_000, 40_000],
		backMs: 3_000,
		log: (line) => lines.push(line),
		random: () => rolls.shift() ?? 0,
		timers: hand.timers,
	});
	// The first pull waits between 20 and 40 s: here half way.
	assert.deepEqual(hand.due(), [30_000]);
	hand.run();
	assert.deepEqual(events, ['kill Worker, copy 1']);
	assert.deepEqual(hand.due(), [3_000]);
	hand.run();
	assert.deepEqual(events, ['kill Worker, copy 1', 'start Worker, copy 1']);
	assert.deepEqual(hand.due(), [20_000]);
	hand.run();
	assert.deepEqual(drill.pulled, ['Worker, copy 1', 'API, copy 1']);
	assert.deepEqual(lines, [
		'plug pulled: Worker, copy 1 (back in 3 s)',
		'Worker, copy 1 is back',
		'plug pulled: API, copy 1 (back in 3 s)',
	]);
	// Stopped while a copy is down: it is started at once, and nothing more is planned.
	drill.stop();
	assert.deepEqual(events.slice(-1), ['start API, copy 1']);
	assert.deepEqual(hand.due(), []);
	drill.stop();
	assert.equal(events.length, 4);
});

test('stopped between pulls, nothing is started and the planned pull is dropped', () => {
	const { events, copies } = copiesLog();
	const hand = handTimers();
	const drill = pullPlugs({ copies, everyMs: [1_000, 1_000], backMs: 500, timers: hand.timers });
	assert.deepEqual(hand.due(), [1_000]);
	drill.stop();
	assert.deepEqual(hand.due(), []);
	assert.deepEqual(events, []);
	assert.deepEqual(drill.pulled, []);
});

test('with the real clock and its own randomness, a copy is pulled and put back', async () => {
	const { events, copies } = copiesLog();
	const drill = pullPlugs({ copies: copies.slice(0, 1), everyMs: [5, 5], backMs: 5 });
	await new Promise((done) => setTimeout(done, 40));
	drill.stop();
	assert.ok(events.length >= 2, events.join(', '));
	assert.equal(events[0], 'kill API, copy 1');
	assert.equal(events.at(-1), 'start API, copy 1');
});

test('a drill needs a copy and sensible times', () => {
	assert.throws(() => pullPlugs({ copies: [], everyMs: [1, 2], backMs: 1 }), /at least one copy/);
	const { copies } = copiesLog();
	for (const [everyMs, backMs] of [
		[[0, 2], 1],
		[[3, 2], 1],
		[[1, 2], 0],
	])
		assert.throws(() => pullPlugs({ copies, everyMs, backMs }), /0 < least ≤ most and backMs > 0/);
});
