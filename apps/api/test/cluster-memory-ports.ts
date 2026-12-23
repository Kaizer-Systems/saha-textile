import { randomUUID } from 'node:crypto';

import type {
	ChangeSignalPort,
	InterruptedRun,
	JobLease,
	JobLeaseAcquireOptions,
	JobLeasePort,
	JobLeaseReleaseOptions,
	JobRun,
	JobRunRecord,
	JobRunRepository,
} from '@saha-textile/core-domain';

/**
 * In-memory stand-ins for the cluster ports, with one shared clock, for tests of the helpers without a database.
 * The real repositories are tested against MongoDB in adapters-db-mongo and in cluster-replica-set.test.ts.
 */
export class MemoryLeases implements JobLeasePort {
	readonly rows = new Map<
		string,
		{
			holder: string | null;
			token: string | null;
			acquiredAt: Date | null;
			until: number;
			nextRunAt: Date | null;
			mark: string | null;
			interrupted?: InterruptedRun | null;
		}
	>();
	constructor(readonly clock: () => number = Date.now) {}

	private view(name: string): JobLease | null {
		const row = this.rows.get(name);
		if (!row) return null;
		return {
			name,
			holder: row.holder ?? '',
			token: row.token ?? '',
			acquiredAt: row.acquiredAt ?? new Date(0),
			until: new Date(row.until),
			nextRunAt: row.nextRunAt,
			mark: row.mark,
			interrupted: row.interrupted ?? null,
		};
	}

	async acquire(name: string, holder: string, ms: number, options: JobLeaseAcquireOptions = {}) {
		const now = this.clock();
		let row = this.rows.get(name);
		if (!row) {
			row = {
				holder: null,
				token: null,
				acquiredAt: null,
				until: 0,
				nextRunAt: options.dueOnly ? (options.firstRunAt ?? new Date(0)) : null,
				mark: null,
			};
			this.rows.set(name, row);
		}
		const free = row.holder === holder || row.until <= now;
		const due = !options.dueOnly || (row.nextRunAt?.getTime() ?? 0) <= now;
		if (!free || !due) return null;
		const interrupted =
			row.token && row.holder && row.acquiredAt
				? { holder: row.holder, token: row.token, startedAt: row.acquiredAt, until: new Date(row.until) }
				: null;
		Object.assign(row, { interrupted, holder, token: randomUUID(), acquiredAt: new Date(now), until: now + ms });
		return this.view(name);
	}

	async renew(lease: JobLease, ms: number) {
		const row = this.rows.get(lease.name);
		if (!row || row.token !== lease.token) return null;
		row.until = this.clock() + ms;
		return this.view(lease.name);
	}

	async release(lease: JobLease, options: JobLeaseReleaseOptions = {}) {
		const row = this.rows.get(lease.name);
		if (!row || row.token !== lease.token) return;
		Object.assign(row, { holder: null, token: null, until: this.clock() });
		if (options.nextRunAt) row.nextRunAt = options.nextRunAt;
		if (options.mark !== undefined) row.mark = options.mark;
	}

	async read(name: string) {
		return this.view(name);
	}
}

export class MemoryRuns implements JobRunRepository {
	readonly rows: JobRun[] = [];
	constructor(readonly clock: () => number = Date.now) {}
	async record(run: JobRunRecord) {
		const finishedAt = new Date(this.clock());
		this.rows.push({
			...run,
			id: `${run.job}:${run.token}`,
			finishedAt,
			ms: finishedAt.getTime() - run.startedAt.getTime(),
		});
	}
	async cutShort(job: string, run: InterruptedRun, detail: string) {
		const id = `${job}:${run.token}`;
		if (this.rows.some((row) => row.id === id)) return;
		const { holder, token, startedAt, until } = run;
		this.rows.push({ id, job, holder, token, startedAt, finishedAt: until, ms: null, outcome: 'lost', detail });
	}
	async recent(job: string, limit: number) {
		return this.rows
			.filter((row) => row.job === job)
			.reverse()
			.slice(0, limit);
	}
}

export class MemorySignals implements ChangeSignalPort {
	readonly versionsOf = new Map<string, number>();
	readonly watchers = new Set<{
		onChange: (topic: string, version: number) => void;
		onError: (error: unknown) => void;
	}>();
	async bump(topic: string) {
		const version = (this.versionsOf.get(topic) ?? 0) + 1;
		this.versionsOf.set(topic, version);
		for (const watcher of this.watchers) watcher.onChange(topic, version);
		return version;
	}
	async versions(topics: readonly string[]) {
		return Object.fromEntries(topics.map((topic) => [topic, this.versionsOf.get(topic) ?? 0]));
	}
	watch(onChange: (topic: string, version: number) => void, onError: (error: unknown) => void) {
		const watcher = { onChange, onError };
		this.watchers.add(watcher);
		return { close: async () => void this.watchers.delete(watcher) };
	}
	/** The stream dies, as a dropped connection would end it. */
	fail(error: unknown) {
		for (const watcher of [...this.watchers]) {
			this.watchers.delete(watcher);
			watcher.onError(error);
		}
	}
}
