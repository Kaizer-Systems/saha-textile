import type { AnswerLimits } from '@saha-textile/adapters-queue-bullmq';

/** The one limit on how long a request waits for Redis to take a job. A healthy one answers within milliseconds. */
export const REDIS_ANSWER = { answerWithinMs: 2_000 } satisfies AnswerLimits;
