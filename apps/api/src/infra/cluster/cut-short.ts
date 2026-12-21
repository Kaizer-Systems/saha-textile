import type { JobLease, JobRunRepository } from '@saha-textile/core-domain';

import { errorText } from './cluster-config';
import { copyOf } from './copy-name';

/** The hour and minute in India, as the run records' words give a time. */
const indianTime = new Intl.DateTimeFormat('en-GB', {
	timeZone: 'Asia/Kolkata',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23',
});

/**
 * Records the run a lease was taken over from, when its copy never gave it back (it was killed, or hung past its lease):
 * that copy cannot write the row itself, so the copy that runs the job next does, once per run. A run this same process
 * started is left out: it did end, and only giving its lease back failed. A failure to record never stops the job.
 */
export async function recordCutShort(
	runs: Pick<JobRunRepository, 'cutShort'>,
	job: string,
	lease: JobLease,
	/** This process's holder name, without a run's own part. */
	holder: string,
	warn: (message: string) => void,
): Promise<void> {
	const run = lease.interrupted;
	if (!run || run.holder === holder || run.holder.startsWith(`${holder}:`)) return;
	const words = `${copyOf(run.holder)} stopped part-way; ${copyOf(holder)} ran it again at ${indianTime.format(lease.acquiredAt)}`;
	try {
		await runs.cutShort(job, run, words);
	} catch (error) {
		warn(`${job}: a run that was cut short was not recorded (${errorText(error)}).`);
	}
}
