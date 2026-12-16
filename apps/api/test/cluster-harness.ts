import { ChangeSignals } from '../src/infra/cluster/change-signals';
import { Draining } from '../src/infra/cluster/draining';
import { ScheduledJobs } from '../src/infra/cluster/scheduled-jobs';
import { MemoryLeases, MemoryRuns, MemorySignals } from './cluster-memory-ports';

/**
 * The cluster pieces a service needs in a unit test: the timed-job registry on in-memory leases (nothing polls on its
 * own; a test runs a job with `jobs.poll(name)`), change signals on an in-memory change record (`signals.start()`
 * follows it as the change stream would; call `signals.stop()` after), the drain, and this copy's holder name. Pass
 * another harness's `shared` to make a second API copy over the same stores, as two copies share one database.
 */
export function clusterHarness(
	holder = 'copy-a',
	clock: () => number = Date.now,
	shared?: { leases: MemoryLeases; runs: MemoryRuns; records: MemorySignals },
) {
	const draining = new Draining({ drainDelayMs: 0 });
	const leases = shared?.leases ?? new MemoryLeases(clock);
	const runs = shared?.runs ?? new MemoryRuns(clock);
	const records = shared?.records ?? new MemorySignals();
	const signals = new ChangeSignals(records, { timers: false, rereadMs: 30_000 }, draining);
	const jobs = new ScheduledJobs(
		leases,
		runs,
		holder,
		{
			timers: false,
			startupTasks: true,
			pollMs: 5_000,
			speed: 1,
			rereadMs: 30_000,
			drainDelayMs: 0,
			drainJobWaitMs: 20_000,
		},
		draining,
	);
	/** Makes a timed job due now, as if its interval had passed. */
	const due = (name: string) => {
		const row = leases.rows.get(name);
		if (row) leases.rows.set(name, { ...row, nextRunAt: new Date(0) });
	};
	return { jobs, signals, records, draining, holder, leases, runs, due, shared: { leases, runs, records } };
}
