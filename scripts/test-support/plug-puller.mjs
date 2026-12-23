/**
 * The pull-the-plug drill (NCOPY-DESIGN §3.6) on one machine: every so often one copy of an app part is killed outright,
 * as a crash or `docker kill` would, and started again a moment later, as a container's restart policy would. One copy
 * is down at a time, so the others keep answering, as the edge skips a copy that refuses. Test support only: the e2e
 * stack's `--pull-the-plug` uses it; nothing shipped imports it.
 *
 *   const drill = pullPlugs({ copies, everyMs: [20_000, 40_000], backMs: 3_000, log });
 *   …
 *   drill.stop(); // a copy that is down is started again at once
 *
 * Each copy is `{ label, kill(), start() }`: `kill` ends it at once (SIGKILL), `start` starts a new one in its place.
 */

/**
 * Starts the drill; its `pulled` list names each copy as it is killed, and `stop()` ends the drill.
 * @param {{
 *   copies: Array<{ label: string, kill: () => void, start: () => void }>,
 *   everyMs: [number, number],
 *   backMs: number,
 *   log?: (line: string) => void,
 *   random?: () => number,
 *   timers?: { set: (run: () => void, ms: number) => unknown, clear: (timer: unknown) => void },
 * }} options
 */
export function pullPlugs({
	copies,
	everyMs: [least, most],
	backMs,
	log = () => {},
	random = Math.random,
	timers = { set: (run, ms) => setTimeout(run, ms), clear: (timer) => clearTimeout(timer) },
}) {
	if (copies.length === 0) throw new Error('pullPlugs needs at least one copy');
	if (!(least > 0 && most >= least && backMs > 0)) throw new Error('pullPlugs needs 0 < least ≤ most and backMs > 0');
	const pulled = [];
	let timer = null;
	let down = null;
	let stopped = false;

	const back = () => {
		const copy = down;
		down = null;
		copy.start();
		log(`${copy.label} is back`);
	};
	const pull = () => {
		down = copies[Math.floor(random() * copies.length)];
		down.kill();
		pulled.push(down.label);
		log(`plug pulled: ${down.label} (back in ${backMs / 1000} s)`);
		timer = timers.set(() => {
			back();
			next();
		}, backMs);
	};
	const next = () => {
		timer = timers.set(pull, least + Math.floor(random() * (most - least + 1)));
	};
	next();

	return {
		pulled,
		stop() {
			if (stopped) return;
			stopped = true;
			timers.clear(timer);
			if (down) back();
		},
	};
}
