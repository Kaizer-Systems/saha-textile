import { parentPort, workerData } from 'node:worker_threads';

import { containerMemory } from './container-memory.ts';

/** What the thread is told as it starts. */
export interface Watched {
	/** Where the container's memory is written. */
	folder: string;
	/** The browser's process group; none when the browser didn't say which it is. */
	groups: readonly number[];
	/** Two numbers both threads see, at `DRAWN` and `HELD`. */
	shared: SharedArrayBuffer;
}

/** How many documents are being drawn; `OVER` once the browser is let go. */
export const DRAWN = 0;
/** What the last look saw, in KB; `UNREAD` once it has seen nothing too often. */
export const HELD = 1;
export const OVER = -1;
export const UNREAD = -1;

/**
 * How often the container's memory is looked at while a document is drawn, in milliseconds. A long one takes up to 1 MB in each
 * of them (55 MB in 50 ms, measured on 30 Dec 2026), so it is seen some 20 MB after it has passed the mark.
 */
export const LOOK_EVERY_MS = 20;
/** After so many looks in a row that saw nothing, the browser is ended: a document isn't drawn while nobody watches the memory. */
const UNREAD_AT_MOST = 5;

/**
 * Looks at the container's memory while documents are drawn, and ends the browser with all its parts at once when it is about to
 * be full: asked to close, the browser would need memory that is no longer there.
 *
 * It asks the main thread for nothing. A program that is held up when the memory is nearly full stays so, because its own files
 * are dropped and read again without end; that happened to the main thread, once in 26 papers too long (31 Dec 2026). What runs
 * every few milliseconds stays in memory. So each look also goes the way that ends the browser, with signal 0, which only asks
 * whether it is there: the first time that way is needed is the worst time to read it from the disk.
 */
export function watchMemory({ folder, groups, shared }: Watched, ended: () => void): void {
	const memory = containerMemory(folder);
	const state = new Int32Array(shared);
	let unread = 0;
	for (let drawn = 0; memory && drawn !== OVER; drawn = Atomics.load(state, DRAWN)) {
		if (drawn > 0) {
			const held = memory.held();
			// A container always holds something: at nothing its figures couldn't be read, which the next look may do.
			unread = held ? 0 : unread + 1;
			const blind = unread === UNREAD_AT_MOST;
			const end = blind || held > memory.mark;
			Atomics.store(state, HELD, blind ? UNREAD : Math.ceil(held / 1024));
			for (const group of groups) {
				try {
					process.kill(-group, end ? 'SIGKILL' : 0);
				} catch {
					// It has ended by itself meanwhile.
				}
			}
			if (blind) throw new Error('its figures could not be read');
			if (end) return ended();
		}
		// Asleep until the next look, or until there is something to look at; woken when the count changes.
		Atomics.wait(state, DRAWN, drawn, drawn > 0 ? LOOK_EVERY_MS : Infinity);
	}
}

const told = workerData as Partial<Watched> | null;
if (told?.shared) watchMemory(told as Watched, () => parentPort?.postMessage('ended'));
