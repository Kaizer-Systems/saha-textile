import type { AgentEnvelope } from '@saha-textile/release-console-contracts';

/** One signed frame waiting for the console: its number, when it was read (ms) and what travels. */
export interface Buffered {
	seq: number;
	at: number;
	envelope: AgentEnvelope;
}

/** At most this many frames are kept (10 minutes at 2 s, far more than 15 minutes at 30 s). */
export const BUFFER_MAX = 300;
/** The console takes nothing older than 15 minutes, so nothing older is kept. */
export const BUFFER_MAX_AGE_MS = 15 * 60_000;

/**
 * Every frame the console has not taken yet, oldest first (AGENT-PROTOCOL.md "Buffer"): a console outage
 * leaves no gap, because the frames read meanwhile travel, in order, once it answers again. A frame leaves
 * when it is taken (acknowledged) or refused, or when it is too old or one too many.
 */
export class FrameBuffer {
	private list: Buffered[] = [];

	/** The frames kept, oldest first. */
	get items(): readonly Buffered[] {
		return this.list;
	}

	/** The oldest frame kept. */
	first(): Buffered | undefined {
		return this.list[0];
	}

	/** Keeps a new frame (the newest), then lets go of the ones too old or too many. */
	add(item: Buffered, now: number): void {
		this.list.push(item);
		this.prune(now);
	}

	/** Lets go of frames older than 15 minutes, and of the oldest beyond 300. */
	prune(now: number): void {
		this.list = this.list.filter((item) => now - item.at <= BUFFER_MAX_AGE_MS).slice(-BUFFER_MAX);
	}

	/** The console took every frame up to `seq`. */
	removeUpTo(seq: number): void {
		this.list = this.list.filter((item) => item.seq > seq);
	}

	/** Frame `seq` is never sent again (taken by POST, or refused). */
	remove(seq: number): void {
		this.list = this.list.filter((item) => item.seq !== seq);
	}
}
