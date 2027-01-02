import { FileImportEngine, type ImportEngineParts } from '@saha-textile/core-domain';

import type { Beside } from './room-for-photos';

/** What a round holds in the memory: a batch of 2 MB at most, several times over while it is checked, and a piece of the file. */
export const IMPORT_BYTES = 30 * 1024 * 1024;
/** A round ends after this, so a photo or a paper that needs the whole room never waits longer for it. */
export const ROUND_MS = 20_000;

const pause = (ms: number): Promise<void> =>
	new Promise((resume) => {
		setTimeout(resume, ms);
	});

/**
 * One round of files that are brought in, as the worker's timed job runs it: let in beside the photos as they fit, and ended
 * when the worker is told to stop or its time is over. What it did stands in each import's record, so the next round goes on
 * there, in whichever worker that is.
 */
export function fileImportRound(
	parts: Pick<ImportEngineParts, 'imports' | 'rows' | 'files' | 'transactions' | 'database' | 'works' | 'onFault'>,
	beside: Beside,
): (signal: AbortSignal) => Promise<void> {
	const engine = new FileImportEngine({
		...parts,
		now: () => new Date(),
		rest: pause,
		read: (bytes, letters) => new TextDecoder(letters, { ignoreBOM: true }).decode(bytes),
	});
	return (signal) =>
		beside(IMPORT_BYTES, async () => {
			const until = Date.now() + ROUND_MS;
			await engine.round(() => signal.aborted || Date.now() >= until);
		});
}
