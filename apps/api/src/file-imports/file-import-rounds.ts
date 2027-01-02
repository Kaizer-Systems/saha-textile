import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { FileImportRepository } from '@saha-textile/core-domain';

import { defineJob, ScheduledJobs } from '../infra/cluster';
import { FILE_IMPORT_REPOSITORY } from '../infra/tokens';
import { FileImportsService } from './file-imports.service';

/** A file whose rows are all written and checked counts within seconds. */
const LAST_STEP_MS = 3_000;
const FORGOTTEN_MS = 3_600_000;
/** An upload nobody went on with for this long is looked at, and given up when nothing arrived meanwhile. */
const QUIET_MS = 24 * 3_600_000;
const LEASE_MS = 60_000;

/**
 * The API's two timed jobs for files that are brought in. The last step is the API's and not the worker's: it is the one
 * moment at which all of a file counts, with the rules, the turns and the edit log of every other save. Each step is
 * guarded by the import's own record, so a round that outlives its lease does nothing twice.
 */
@Injectable()
export class FileImportRounds implements OnModuleInit {
	private readonly logger = new Logger('FileImportRounds');

	constructor(
		@Inject(FILE_IMPORT_REPOSITORY)
		private readonly imports: Pick<FileImportRepository, 'atLastStep' | 'quietUploads'>,
		private readonly files: FileImportsService,
		private readonly jobs: ScheduledJobs,
	) {}

	onModuleInit(): void {
		this.jobs.register(
			defineJob({
				name: 'file-import-last-steps',
				every: LAST_STEP_MS,
				leaseMs: LEASE_MS,
				record: 'work-only',
				run: async ({ signal }) => {
					const counted = await this.lastSteps(new Date(), signal);
					return counted ? `${counted} brought in` : undefined;
				},
			}),
		);
		this.jobs.register(
			defineJob({
				name: 'file-import-forgotten',
				every: FORGOTTEN_MS,
				leaseMs: LEASE_MS,
				record: 'work-only',
				run: async ({ signal }) => {
					const given = await this.forgotten(new Date(), signal);
					return given ? `${given} given up, never finished in a day` : undefined;
				},
			}),
		);
	}

	/** Each that waits for its last step gets it; one that fails is asked for again later and never stops the others. */
	async lastSteps(now: Date, signal?: AbortSignal): Promise<number> {
		let counted = 0;
		for (const file of await this.imports.atLastStep(now.toISOString())) {
			if (signal?.aborted) break;
			try {
				if ((await this.files.desk.lastStep(file))?.state === 'brought_in') counted += 1;
			} catch (error) {
				this.logger.warn(`The last step of ${file.id} failed: ${String(error)}`);
				await this.files.desk.lastStepFailed(file);
			}
		}
		return counted;
	}

	async forgotten(now: Date, signal?: AbortSignal): Promise<number> {
		let given = 0;
		for (const file of await this.imports.quietUploads(new Date(now.getTime() - QUIET_MS).toISOString())) {
			if (signal?.aborted) break;
			try {
				if (await this.files.desk.giveUpForgotten(file)) given += 1;
			} catch (error) {
				this.logger.warn(`The upload of ${file.id} couldn't be looked at: ${String(error)}`);
			}
		}
		return given;
	}
}
