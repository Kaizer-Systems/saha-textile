import { Draining } from '../src/infra/cluster/draining';
import { ScheduledJobs } from '../src/infra/cluster/scheduled-jobs';
import { MemoryLeases, MemoryRuns } from './cluster-memory-ports';

/**
 * The timed-job pieces a service needs in a unit test: the registry on in-memory leases (nothing polls on its own;
 * a test runs a job with `jobs.poll(name)`), the drain, and this copy's holder name. Pass another harness's `shared`
 * to make a second API copy over the same lease and run stores, as two copies share one database.
 */
export function clusterHarness(
	holder = 'copy-a',
	clock: () => number = Date.now,
	shared?: { leases: MemoryLeases; runs: MemoryRuns },
) {
	const draining = new Draining({ drainDelayMs: 0 });
	const leases = shared?.leases ?? new MemoryLeases(clock);
	const runs = shared?.runs ?? new MemoryRuns(clock);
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
	return { jobs, draining, holder, leases, runs, due, shared: { leases, runs } };
}
