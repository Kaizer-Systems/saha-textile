import type { ContainerMemory } from '@saha-textile/adapters-pdf-chromium';
import type { MediaJobHandlers } from '@saha-textile/adapters-queue-bullmq';
import { MEDIA_INGEST_POLICY, type MediaAssetRepository } from '@saha-textile/core-domain';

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

/** Work that takes memory, let in as it fits: in the order it came, and one at a time where even one is more than there is. */
export class Room {
	private taken = 0;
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
			this.taken -= bytes;
			this.letIn();
		}
	}

	private letIn(): void {
		for (let [next] = this.waiting; next && this.fits(next.bytes); [next] = this.waiting) {
			this.waiting.shift();
			this.taken += next.bytes;
			next.enter();
		}
	}

	private fits(bytes: number): boolean {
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
): MediaJobHandlers {
	if (!memory) return handlers;
	const room = new Room(memory.mark - THE_WORKER_ITSELF);
	const original = async (assetId: string): Promise<number> => {
		const photo = await assets.findById(assetId);
		return photo ? taking(photo.originalByteSize, photo.width, photo.height) : 0;
	};
	return {
		...handlers,
		process: async (job) => room.with(await original(job.assetId), () => handlers.process(job)),
		reprocess: async (job) => room.with(await original(job.assetId), () => handlers.reprocess(job)),
		replace: async (job) => {
			const next = (await assets.findById(job.assetId))?.replacing;
			return room.with(next ? taking(next.byteSize, next.width, next.height) : 0, () => handlers.replace(job));
		},
		// A cut is made from the photo it was cut from.
		cut: async (job) => {
			const from = (await assets.findById(job.assetId))?.cutFrom?.assetId;
			return room.with(from ? await original(from) : 0, () => handlers.cut(job));
		},
	};
}
