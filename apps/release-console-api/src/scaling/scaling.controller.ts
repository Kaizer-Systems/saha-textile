import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import {
	type ScalingActivityView,
	type ScalingView,
	type ServerRestartStarted,
	type ServerRestartView,
	type VendorAnswer,
	reviewScaleSchema,
	scaleQuerySchema,
	startScaleSchema,
} from '@saha-textile/release-console-contracts';

import { ScalingService } from './scaling.service.js';
import { parseBody } from '../common/parse.js';
import { CloudChange } from '../lock/cloud-routes.js';
import { sessionOf } from '../lock/session.guard.js';

type Req = Parameters<typeof sessionOf>[0];

/**
 * The Copies panel's Scale and Run › Servers › Scaling (droplet brief pictures 2–5): the layout Settings reads, a
 * scale started, followed and approved with the device check, and Activity.
 */
@Controller('api/projects/:p/repos/:r/scaling/:env')
export class ScalingController {
	constructor(private readonly scaling: ScalingService) {}

	@Get()
	view(@Param('p') p: string, @Param('r') r: string, @Param('env') env: string): Promise<VendorAnswer<ScalingView>> {
		return this.scaling.view(p, r, env);
	}

	@Get('activity')
	activity(@Param('p') p: string, @Param('r') r: string, @Param('env') env: string): Promise<ScalingActivityView> {
		return this.scaling.activity(p, r, env);
	}

	@Get('scale')
	scale(
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Query() query: unknown,
	): Promise<ServerRestartView> {
		return this.scaling.scale(p, r, env, parseBody(scaleQuerySchema, query));
	}

	@Post('scale')
	@HttpCode(202)
	// Changes a server's copies: on the console's server it waits 5 s after showing what changes, and is pushed.
	@CloudChange()
	startScale(
		@Req() req: Req,
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Body() body: unknown,
	): Promise<ServerRestartStarted> {
		return this.scaling.startScale(sessionOf(req), p, r, env, parseBody(startScaleSchema, body));
	}

	@Post('scale/review')
	@HttpCode(200)
	@CloudChange()
	reviewScale(
		@Req() req: Req,
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Body() body: unknown,
	): Promise<{ ok: true }> {
		return this.scaling.reviewScale(sessionOf(req), p, r, env, parseBody(reviewScaleSchema, body));
	}
}
