import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MB = 1024 * 1024;

/** Where a container sees its own memory (cgroup v2). A computer without it, such as a developer's Mac, has no such folder. */
const CGROUP = '/sys/fs/cgroup';

/**
 * What must stay free beside the memory that programs hold for themselves: room for the files of the programs (node's and the
 * browser's own code), which the kernel reads from the disk and may drop at any time. Once there is less, it drops and reads
 * them again without end. Nothing is out of memory by its count, so it ends no program, and all of them stand still: one stock
 * count of 1,500 items stopped a worker of 1 GB for as long as it was watched, ten minutes, with everything it had to do.
 *
 * Measured on 30 Dec 2026 on workers of 768 MB to 1.5 GB: every paper that ended so had passed this line within three seconds,
 * as the reading began, and of those that printed only two of 3,000 lines, on 1.5 GB, had passed it at all.
 */
const FOR_PROGRAM_FILES = 200 * MB;

/** What the browser takes for the shortest papers, an invoice or a payslip: 216 MB at most, measured in the same runs. */
export const FOR_A_SHORT_PAPER = 220 * MB;
/** What a paper that needed more than there was is given beside it when it is drawn again. */
export const MORE_THAN_BEFORE = 100 * MB;

/** How full the container is; in bytes. */
export interface ContainerMemory {
	/** Where it is written, for a thread that reads it too. */
	folder: string;
	limit: number;
	/** More than this held by programs for themselves, and the container is about to stand still. */
	mark: number;
	/** What programs hold for themselves and share with each other, with what the kernel holds for them: it can't be dropped. */
	held(): number;
}

/**
 * What can't be dropped where there is no swap. The browser shares up to 29 MB between its parts (`shmem`), which stands among the
 * files in the other counts. `kernel` is written since Linux 5.18; our servers run Ubuntu 26.04 with Linux 7. On an older one it
 * would be left out, and a document ended 30 MB later.
 */
const CANT_BE_DROPPED = /^(?:anon|shmem|kernel) (\d+)$/gm;

/** The memory of the container this runs in; null outside one, and in one without a limit. */
export function containerMemory(folder = CGROUP): ContainerMemory | null {
	const read = (name: string) => {
		try {
			return readFileSync(join(folder, name), 'utf8');
		} catch {
			return '';
		}
	};
	// A container without a limit says "max".
	const limit = Number.parseInt(read('memory.max'), 10);
	if (!limit) return null;
	return {
		folder,
		limit,
		mark: limit - FOR_PROGRAM_FILES,
		// Read at once and not by the pool of threads: photos being made keep that busy, and an answer that waits comes too late.
		held: () =>
			[...read('memory.stat').matchAll(CANT_BE_DROPPED)].reduce((sum, [, bytes]) => sum + Number(bytes), 0),
	};
}

export const inMb = (bytes: number): number => Math.round(bytes / MB);
