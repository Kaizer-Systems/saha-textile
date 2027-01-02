/** How long whoever asks waits for Redis. Without a time (the worker, the seeds) they wait until it answers. */
export interface AnswerLimits {
	answerWithinMs?: number;
}

class NoAnswer extends Error {}

/** `work`, or a refusal once it has taken `ms`: a queue's connection waits for Redis for ever (`maxRetriesPerRequest: null`). */
export const within = async <T>(work: Promise<T>, ms: number): Promise<T> => {
	let timer: NodeJS.Timeout | undefined;
	const expired = new Promise<never>((_, refuse) => {
		timer = setTimeout(() => refuse(new NoAnswer(`Redis did not answer within ${ms} ms`)), ms);
	});
	try {
		return await Promise.race([work, expired]);
	} finally {
		clearTimeout(timer);
	}
};

/**
 * Keeps a request from waiting for a Redis that is away. What it has not answered in time is refused. From then on
 * everything else is refused at once, in the same way, so a request with a job for each of a hundred photos waits once
 * and not a hundred times. That ends with Redis's answer to a question of its own (`ask`) on the same connection: no
 * restart and no clock, and whoever asks after that answer is served.
 */
export class AnswerLimit {
	private away = false;

	constructor(
		private readonly limits: AnswerLimits,
		private readonly ask: () => Promise<unknown>,
	) {}

	async keep<T>(work: () => Promise<T>): Promise<T> {
		const { answerWithinMs: ms } = this.limits;
		if (ms === undefined) return work();
		if (this.away) throw new NoAnswer(`Redis has not answered for more than ${ms} ms`);
		try {
			return await within(work(), ms);
		} catch (error) {
			if (error instanceof NoAnswer) this.waitForIt();
			throw error;
		}
	}

	private waitForIt(): void {
		if (this.away) return;
		this.away = true;
		const over = () => void (this.away = false);
		this.ask().then(over, over);
	}
}
