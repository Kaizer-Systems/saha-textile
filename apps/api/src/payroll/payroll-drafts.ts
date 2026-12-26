import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import {
	dayBefore,
	indiaClockOf,
	istDay,
	type AttendanceRepository,
	type CompanyRepository,
	type PayrollRunRepository,
} from '@saha-textile/core-domain';

import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import { ATTENDANCE_REPOSITORY, COMPANY_REPOSITORY, PAYROLL_RUN_REPOSITORY } from '../infra/tokens';
import { PayrollService } from './payroll.service';

/** How often the job looks for a month ended with no draft yet. */
export const PAYROLL_DRAFT_SWEEP_MS = 15 * 60_000;

/** The last month a draft may be made for: the one before this month in India, from 06:00 on the 1st. */
export function lastMonthDue(now: Date): string {
	const today = istDay(now);
	const ended = dayBefore(`${today.slice(0, 7)}-01`);
	const waits = today.endsWith('-01') && indiaClockOf(now) < '06:00';
	return (waits ? dayBefore(`${ended.slice(0, 7)}-01`) : ended).slice(0, 7);
}

/**
 * Payslips made at the month's end (brief 26 PE1, PE-D1; approved 2026-11-26): from 06:00 on the 1st, the month just
 * ended gets a draft run worked out by the rules, once its attendance is locked; a month whose attendance is locked
 * later, however late, gets its draft then, the oldest first (a later month's tax reads the months before it). A month
 * from before the books start was paid outside this program and gets none. A run already there (draft or further) is
 * never touched by the job. One copy looks at a time, under the `payroll-drafts` lease (droplet brief round 3, A-03); the draft's save is still version-checked.
 */
@Injectable()
export class PayrollDraftsService implements OnModuleInit {
	private readonly logger = new Logger('PayrollDrafts');

	constructor(
		@Inject(PayrollService) private readonly payroll: Pick<PayrollService, 'prepare'>,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'months'>,
		@Inject(ATTENDANCE_REPOSITORY) private readonly attendance: Pick<AttendanceRepository, 'lockedMonths'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
	) {}

	onModuleInit(): void {
		this.jobs?.register(
			defineJob({
				name: 'payroll-drafts',
				every: PAYROLL_DRAFT_SWEEP_MS,
				leaseMs: 10 * 60_000,
				run: async () => {
					const months = await this.makeDue();
					return months.length ? `drafted ${months.join(', ')}` : undefined;
				},
			}),
		);
	}

	/** Every month ended, locked and still without a run, drafted; one that can't be made does not stop the others. */
	async makeDue(now = new Date()): Promise<string[]> {
		const last = lastMonthDue(now);
		const [locked, run, profile] = await Promise.all([
			this.attendance.lockedMonths(),
			this.runs.months(),
			this.company.getProfile(),
		]);
		const first = profile?.booksStartOn?.slice(0, 7) ?? '';
		const drafted: string[] = [];
		for (const month of locked) {
			if (month < first || month > last || run.includes(month)) continue;
			try {
				await this.payroll.prepare(month, now);
				drafted.push(month);
			} catch (error) {
				this.logger.warn(`Draft for ${month} not made: ${(error as Error).message}`);
			}
		}
		return drafted;
	}
}
