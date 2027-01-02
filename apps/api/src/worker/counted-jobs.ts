import type { MediaJobHandlers } from '@saha-textile/adapters-queue-bullmq';

/**
 * The worker's jobs, counted while they run. A document is drawn beside them in the same memory: whether one of them ran decides
 * if a document that didn't fit was too large itself.
 */
export function countedJobs(handlers: MediaJobHandlers): { handlers: MediaJobHandlers; atWork: () => boolean } {
	let running = 0;
	const counted =
		<Payload, Result>(run: (job: Payload) => Promise<Result>) =>
		async (job: Payload): Promise<Result> => {
			running += 1;
			try {
				return await run(job);
			} finally {
				running -= 1;
			}
		};
	const named = Object.entries(handlers).map(([type, run]) => [
		type,
		counted(run as (job: unknown) => Promise<unknown>),
	]);
	return { handlers: Object.fromEntries(named) as MediaJobHandlers, atWork: () => running > 0 };
}
