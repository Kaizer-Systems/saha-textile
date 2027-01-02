import { type ContainerMemory, FOR_A_SHORT_PAPER, type OtherWork } from '@saha-textile/adapters-pdf-chromium';
import type { MediaJobHandlers } from '@saha-textile/adapters-queue-bullmq';
import type { MediaAsset } from '@saha-textile/contracts';
import {
	type MediaAssetRepository,
	PHOTO_FORMATS,
	type PhotoKind,
	type StoragePort,
	lookAtStoredPhoto,
	maxMegapixels,
	maxPhotoBytes,
} from '@saha-textile/core-domain';

import { countedJobs } from './counted-jobs';

const MB = 1024 * 1024;

/** What the worker holds for itself with nothing to do; 252 MB at most, measured on 31 Dec 2026. */
const THE_WORKER_ITSELF = 260 * MB;
/**
 * What a photo takes beside its own bytes, for each of its pixels: a JPEG written in passes ("progressive") is unpacked whole. 7.5
 * at most, measured on photos of 50 megapixels. Most others take a third of it.
 */
const BYTES_A_PIXEL = 8;
/** The kinds that take more, by the most measured on 31 Dec 2026; `MEGAPIXELS_BY_TYPE` keeps the largest of them out. */
const MORE_A_PIXEL: Readonly<Partial<Record<PhotoKind, number>>> = { jxl: 74, jp2: 35, avif: 29, bmp: 22, psd: 15 };

/** A photo to be opened: where it is, what its sender said it is, and the longest file one for its purpose may be. */
interface ToOpen {
	key: string;
	contentType: string;
	limit: number;
	/** A worker took it before and never finished it. */
	again: boolean;
}

/**
 * What a photo takes while its pictures are made, by the file itself: what its sender said may be wrong. One that doesn't tell its
 * size at its start counts as the largest of its kind, and one that will be refused takes no more than its bytes.
 */
async function taking(storage: Pick<StoragePort, 'listKeys' | 'readStream'>, photo: ToOpen): Promise<number> {
	const file = await lookAtStoredPhoto(storage, photo.key);
	if (!file || file.bytes > photo.limit) return 0;
	const { bytes, kind, pixels } = file;
	const most = maxMegapixels(photo.contentType) * 1_000_000;
	if (!kind || kind !== PHOTO_FORMATS[photo.contentType] || (pixels ?? 0) > most) return bytes;
	return bytes + (pixels ?? most) * (MORE_A_PIXEL[kind] ?? BYTES_A_PIXEL);
}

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

	constructor(readonly size: number) {}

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

/** Lets other work of the worker in beside the photos, for as many bytes as it takes at most. */
export type Beside = <Result>(bytes: number, work: () => Promise<Result>) => Promise<Result>;

/**
 * The jobs that open a photo, each let in when its photo fits beside those being made. Two photos of 100 MB at once left a worker
 * of 1 GB 24 MB, and the invoice after them stood still; two ordinary ones go side by side as before. How many do follows from the
 * container's memory. A photo or a Replace whose worker stopped once has the whole room to itself the next time: it may be what
 * ended that worker, and then it ends nobody else's work. Where there is no limit, as on a developer's Mac, nothing waits.
 */
export function photosThatFit(
	handlers: MediaJobHandlers,
	assets: Pick<MediaAssetRepository, 'findById'>,
	storage: Pick<StoragePort, 'listKeys' | 'readStream'>,
	memory: Pick<ContainerMemory, 'mark'> | null,
): { handlers: MediaJobHandlers; others?: OtherWork; beside: Beside } {
	if (!memory) return { handlers, beside: (_bytes, work) => work() };
	const room = new Room(memory.mark - THE_WORKER_ITSELF);
	let besideThem = 0;
	// Counted while they run and not while they wait here: a paper would wait for a photo that waits for it.
	const { handlers: counted, atWork } = countedJobs(handlers);
	// A photo whose start can't be read now counts as the largest: the job itself says what is wrong with it.
	const within = async <Result>(photo: ToOpen | null, work: () => Promise<Result>): Promise<Result> =>
		room.with(!photo ? 0 : photo.again ? room.size : await taking(storage, photo).catch(() => room.size), work);
	const original = (photo: MediaAsset | null, takenFor = photo): ToOpen | null => {
		if (!photo?.originalStorageKey || !takenFor) return null;
		const { state, attempts } = takenFor.processing;
		return {
			key: photo.originalStorageKey,
			contentType: photo.originalFormat,
			limit: maxPhotoBytes(photo.purpose),
			again: state !== 'ready' && attempts > 0,
		};
	};
	const fitting: MediaJobHandlers = {
		...counted,
		process: async (job) => within(original(await assets.findById(job.assetId)), () => counted.process(job)),
		reprocess: async (job) => within(original(await assets.findById(job.assetId)), () => counted.reprocess(job)),
		replace: async (job) => {
			const photo = await assets.findById(job.assetId);
			const next = photo?.replacing;
			const file = next
				? {
						key: next.key,
						contentType: next.contentType,
						limit: maxPhotoBytes(photo.purpose),
						again: !!next.stops,
					}
				: null;
			return within(file, () => counted.replace(job));
		},
		// A cut is made from the photo it was cut from.
		cut: async (job) => {
			const cut = await assets.findById(job.assetId);
			const from = cut?.cutFrom ? await assets.findById(cut.cutFrom.assetId) : null;
			return within(original(from, cut), () => counted.cut(job));
		},
	};
	return {
		handlers: fitting,
		others: {
			atWork: () => atWork() || besideThem > 0,
			leavesNoRoom: () => room.leavesNoRoom(),
			holdBack: (what) => room.holdBack(what),
		},
		beside: (bytes, work) =>
			room.with(bytes, async () => {
				besideThem += 1;
				try {
					return await work();
				} finally {
					besideThem -= 1;
				}
			}),
	};
}
