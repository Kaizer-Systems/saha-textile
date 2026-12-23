import { Controller, Get, Param, Query } from '@nestjs/common';
import type {
	BackupsView,
	ChecksView,
	DatabaseRings,
	GhcrImages,
	JobLogFigures,
	OpsSwitchesView,
	Outdated,
	Overview,
	ReleaseFlags,
	VendorAnswer,
} from '@saha-textile/release-console-contracts';
import { z } from 'zod';

import { FamilyReads } from './family-reads.js';
import { parseBody } from '../common/parse.js';

const envQuery = z.object({ env: z.string().regex(/^[a-z0-9-]{1,40}$/) });
const checksQuery = z.object({
	ids: z
		.string()
		.max(4000)
		.transform((v) => v.split(',').filter(Boolean).slice(0, 100)),
});
const jobQuery = z.object({ job: z.string().regex(/^\d{1,20}$/) });
const freshQuery = z.object({ fresh: z.enum(['1']).optional() });

/**
 * The remaining screen families' reads (round of 7 Dec 2026, part G, frames G-01 to G-11 but G-06): reads only, for
 * Overview, Job logs, Dependencies, Images, APM's release flags, the beats of Uptime and Health, Database, the nightly
 * backups and Switches.
 */
@Controller('api/projects/:p/repos/:r/families')
export class FamilyReadsController {
	constructor(private readonly families: FamilyReads) {}

	@Get('overview')
	overview(@Param('p') p: string, @Param('r') r: string): Promise<VendorAnswer<Overview>> {
		return this.families.overview(p, r);
	}

	@Get('checks')
	checks(@Query() q: unknown): ChecksView {
		return this.families.checksOf(parseBody(checksQuery, q).ids);
	}

	@Get('job-log')
	jobLog(@Param('p') p: string, @Param('r') r: string, @Query() q: unknown): Promise<VendorAnswer<JobLogFigures>> {
		return this.families.jobLog(p, r, parseBody(jobQuery, q).job);
	}

	@Get('outdated')
	outdated(@Param('p') p: string, @Param('r') r: string, @Query() q: unknown): Promise<VendorAnswer<Outdated>> {
		return this.families.outdated(p, r, parseBody(freshQuery, q).fresh === '1');
	}

	@Get('images')
	images(@Param('p') p: string, @Param('r') r: string): Promise<VendorAnswer<GhcrImages>> {
		return this.families.ghcr(p, r);
	}

	@Get('releases')
	releases(@Param('p') p: string, @Param('r') r: string, @Query() q: unknown): Promise<VendorAnswer<ReleaseFlags>> {
		return this.families.releases(p, r, parseBody(envQuery, q).env);
	}

	@Get('database')
	database(@Param('p') p: string, @Param('r') r: string, @Query() q: unknown): Promise<VendorAnswer<DatabaseRings>> {
		return this.families.database(p, r, parseBody(envQuery, q).env);
	}

	@Get('backups')
	backups(@Param('p') p: string, @Param('r') r: string, @Query() q: unknown): VendorAnswer<BackupsView> {
		return this.families.backups(p, r, parseBody(envQuery, q).env);
	}

	@Get('switches')
	switches(
		@Param('p') p: string,
		@Param('r') r: string,
		@Query() q: unknown,
	): Promise<VendorAnswer<OpsSwitchesView>> {
		return this.families.switches(p, r, parseBody(envQuery, q).env);
	}
}
