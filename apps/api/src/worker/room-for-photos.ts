import { type ContainerMemory, FOR_A_SHORT_PAPER, type OtherWork } from '@saha-textile/adapters-pdf-chromium';
import type { MediaJobHandlers } from '@saha-textile/adapters-queue-bullmq';
import { MEDIA_INGEST_POLICY, type MediaAssetRepository } from '@saha-textile/core-domain';

import { countedJobs } from './counted-jobs';

const MB = 1024 * 1024;

/** What the worker holds for itself with nothing to do; 252 MB at most, measured on 31 Dec 2026. */
const THE_WORKER_ITSELF = 260 * MB;
/**
 * What a photo takes beside its own bytes, for each of its pixels: a JPEG written in passes ("progressive") is unpacked whole. 7.5
 * at most, measured on photos of 50 megapixels. Others take a third of it, but only the file itself tells which kind it is.
 */
const BYTES_A_PIXEL = 8;

/** What a photo of this size takes while its pictures are made; one whose size isn't known counts as the largest allowed. */
const taking = (bytes: number, width: number | null, height: number | null): number =>
	bytes + ((width ?? 0) * (height ?? 0) || MEDIA_INGEST_POLICY.maxMegapixels * 1_000_000) * BYTES_A_PIXEL;

/**
 * Photos, let in as they fit in the memory: in the order they came, and one at a time where even one is more than there is.
 * Papers are drawn in the same memory. A short paper goes side by side with ordinary photos. A photo that leaves it no room takes
 * turns with it, and so do all photos with a paper that lacked room beside them.
 */
export class Room {
	private taken = 0;
	/** How many of the photos being made leave a short paper no room. */
	private large = 0;
	/** How many papers hold photos back now. */
	private readonly held = { large: 0, all: 0 };
	private readonly waiting: Array<{ bytes: number; enter: () => void }> = [];

	constructor(private readonly size: number) {}

	async with<Result>(bytes: number, work: () => Promise<Result>): Promise<Result> {
		await new Promise<void>((enter) => {
			this.waiting.push({ bytes, enter });
			this.letIn();
		});
		try {
			return await work();
		} finally {
			// Node keeps what is done with, such as the file of this photo, until it runs short itself; a paper needs that room.
			globalThis.gc?.();
			this.taken -= bytes;
			if (this.isLarge(bytes)) this.large -= 1;
			this.letIn();
		}
	}

	leavesNoRoom(): boolean {
		return this.large > 0;
	}

	holdBack(what: 'large' | 'all'): () => void {
		this.held[what] += 1;
		return () => {
			this.held[what] -= 1;
			this.letIn();
		};
	}

	private letIn(): void {
		for (let [next] = this.waiting; next && this.fits(next.bytes); [next] = this.waiting) {
			this.waiting.shift();
			this.taken += next.bytes;
			if (this.isLarge(next.bytes)) this.large += 1;
			next.enter();
		}
	}

	private isLarge(bytes: number): boolean {
		return bytes > this.size - FOR_A_SHORT_PAPER;
	}

	private fits(bytes: number): boolean {
		if (this.held.all > 0) return false;
		if (this.held.large > 0) return this.taken + bytes <= this.size - FOR_A_SHORT_PAPER;
		return this.taken === 0 || this.taken + bytes <= this.size;
	}
}

/**
 * The jobs that open a photo, each let in when its photo fits beside those being made. Two photos of 100 MB at once left a worker
 * of 1 GB 24 MB, and the invoice after them stood still; two ordinary ones go side by side as before. How many do follows from the
 * container's memory. Where there is no limit, as on a developer's Mac, nothing waits.
 */
export function photosThatFit(
	handlers: MediaJobHandlers,
	assets: Pick<MediaAssetRepository, 'findById'>,
	memory: Pick<ContainerMemory, 'mark'> | null,
): { handlers: MediaJobHandlers; others?: OtherWork } {
	if (!memory) return { handlers };
	const room = new Room(memory.mark - THE_WORKER_ITSELF);
	// Counted while they run and not while they wait here: a paper would wait for a photo that waits for it.
	const { handlers: counted, atWork } = countedJobs(handlers);
	const original = async (assetId: string): Promise<number> => {
		const photo = await assets.findById(assetId);
		return photo ? taking(photo.originalByteSize, photo.width, photo.height) : 0;
	};
	const fitting: MediaJobHandlers = {
		...counted,
		process: async (job) => room.with(await original(job.assetId), () => counted.process(job)),
		reprocess: async (job) => room.with(await original(job.assetId), () => counted.reprocess(job)),
		replace: async (job) => {
			const next = (await assets.findById(job.assetId))?.replacing;
			return room.with(next ? taking(next.byteSize, next.width, next.height) : 0, () => counted.replace(job));
		},
		// A cut is made from the photo it was cut from.
		cut: async (job) => {
			const from = (await assets.findById(job.assetId))?.cutFrom?.assetId;
			return room.with(from ? await original(from) : 0, () => counted.cut(job));
		},
	};
	return {
		handlers: fitting,
		others: { atWork, leavesNoRoom: () => room.leavesNoRoom(), holdBack: (what) => room.holdBack(what) },
	};
}
