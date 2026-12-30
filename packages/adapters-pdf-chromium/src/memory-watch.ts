import { extname, join } from 'node:path';
import { Worker } from 'node:worker_threads';

import type { ContainerMemory } from './container-memory';
import { DRAWN, HELD, OVER, UNREAD, type Watched } from './memory-watch-thread';

/** The container was about to be full: its memory, and what it held of it. */
export interface Full {
	memory: ContainerMemory;
	held: number;
}

const THREAD = join(__dirname, `memory-watch-thread${extname(__filename)}`);

/**
 * The thread that watches the container's memory for one browser, seen from the main thread. It is told the browser's process
 * group as it starts, before anything is drawn, and ends the browser without a word from here.
 */
export class MemoryWatch {
	private readonly state = new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT));
	private drawn = 0;
	/** Settles when the thread has ended the browser. Fails when the thread ended otherwise: then nobody watches any more. */
	readonly ended: Promise<void>;

	constructor(
		private readonly memory: ContainerMemory,
		groups: readonly number[],
	) {
		this.ended = this.watched({ folder: memory.folder, groups, shared: this.state.buffer as SharedArrayBuffer });
		// Between two documents nobody waits for it; the next one hears of it.
		this.ended.catch(() => undefined);
	}

	private async watched(told: Watched): Promise<void> {
		const thread = new Worker(THREAD, { workerData: told });
		// It ends with the program, and never keeps it running.
		thread.unref();
		await new Promise<void>((resolve, reject) => {
			thread.once('message', () => resolve());
			thread.once('error', reject);
			thread.once('exit', () => {
				if (this.drawn !== OVER) reject(new Error('its thread ended by itself'));
			});
		});
	}

	/** A document is being drawn, until what this returns is called. */
	drawing(): () => void {
		this.say(this.drawn + 1);
		return () => this.say(this.drawn - 1);
	}

	/**
	 * What the container held, in bytes, when the thread ended the browser; null as long as it has not. The thread writes it down
	 * before it ends the browser, so it is there whichever news of the end the main thread hears first, and however late.
	 */
	full(): Full | null {
		const held = Atomics.load(this.state, HELD) * 1024;
		return held > this.memory.mark ? { memory: this.memory, held } : null;
	}

	/** Whether the thread has ended the browser: the container was full, or its figures could not be read any more. */
	hasEnded(): boolean {
		return this.full() !== null || Atomics.load(this.state, HELD) === UNREAD;
	}

	/** The browser is let go: the thread ends too. */
	end(): void {
		this.say(OVER);
	}

	private say(drawn: number): void {
		// Said once: a document that ends after its browser was let go doesn't call the thread back.
		if (this.drawn === OVER) return;
		this.drawn = drawn;
		Atomics.store(this.state, DRAWN, drawn);
		Atomics.notify(this.state, DRAWN);
	}
}
