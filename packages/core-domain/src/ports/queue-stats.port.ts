/**
 * Read-only counts of the background job queues, for the API's operations address (`/ops`) that the
 * Release Console reads (brief 26gq3NbcbBESea6abRtsa3, screen 8). Counts only: never a job's data.
 */
export interface QueueCounts {
	queue: string;
	waiting: number;
	active: number;
	delayed: number;
	failed: number;
	completed: number;
}

/** When one of the worker's recurring jobs is next due, as the queue has it. */
export interface QueueSchedule {
	scheduler: string;
	nextAt: Date;
}

export interface QueueStatsPort {
	counts(): Promise<QueueCounts[]>;
	/** The recurring jobs the queue holds; none while the queue store does not answer. */
	schedules(): Promise<QueueSchedule[]>;
}
