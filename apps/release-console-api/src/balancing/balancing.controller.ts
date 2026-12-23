import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import {
	type BalancingView,
	type ServerRestartStarted,
	type ServerRestartView,
	type VendorAnswer,
	reviewRotationSchema,
	reviewTrafficSchema,
	rotationQuerySchema,
	startRotationSchema,
	startTrafficSchema,
	trafficQuerySchema,
} from '@saha-textile/release-console-contracts';

import { BalancingService } from './balancing.service.js';
import { parseBody } from '../common/parse.js';
import { CloudChange } from '../lock/cloud-routes.js';
import { sessionOf } from '../lock/session.guard.js';

type Req = Parameters<typeof sessionOf>[0];

/**
 * Run › Load balancing and Edge › Cloudflare › Server rotation (droplet brief Part 6 and 7, R5-A): the environment's
 * names, servers and changes; a copy out of traffic or back, and a server out of the rotation or back, each a GitHub
 * workflow started and approved with the device check.
 */
@Controller('api/projects/:p/repos/:r/balancing/:env')
export class BalancingController {
	constructor(private readonly balancing: BalancingService) {}

	@Get()
	view(
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
	): Promise<VendorAnswer<BalancingView>> {
		return this.balancing.view(p, r, env);
	}

	@Get('traffic')
	traffic(
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Query() query: unknown,
	): Promise<ServerRestartView> {
		return this.balancing.traffic(p, r, env, parseBody(trafficQuerySchema, query));
	}

	@Post('traffic')
	@HttpCode(202)
	// Changes a server's traffic: on the console's server it waits 5 s after showing what changes, and is pushed.
	@CloudChange()
	startTraffic(
		@Req() req: Req,
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Body() body: unknown,
	): Promise<ServerRestartStarted> {
		return this.balancing.startTraffic(sessionOf(req), p, r, env, parseBody(startTrafficSchema, body));
	}

	@Post('traffic/review')
	@HttpCode(200)
	@CloudChange()
	reviewTraffic(
		@Req() req: Req,
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Body() body: unknown,
	): Promise<{ ok: true }> {
		return this.balancing.reviewTraffic(sessionOf(req), p, r, env, parseBody(reviewTrafficSchema, body));
	}

	@Get('rotation')
	rotation(
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Query() query: unknown,
	): Promise<ServerRestartView> {
		return this.balancing.rotation(p, r, env, parseBody(rotationQuerySchema, query));
	}

	@Post('rotation')
	@HttpCode(202)
	// Changes Cloudflare's DNS records: the 5-second wait on the console's server, and the change-made push.
	@CloudChange()
	startRotation(
		@Req() req: Req,
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Body() body: unknown,
	): Promise<ServerRestartStarted> {
		return this.balancing.startRotation(sessionOf(req), p, r, env, parseBody(startRotationSchema, body));
	}

	@Post('rotation/review')
	@HttpCode(200)
	@CloudChange()
	reviewRotation(
		@Req() req: Req,
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Body() body: unknown,
	): Promise<{ ok: true }> {
		return this.balancing.reviewRotation(sessionOf(req), p, r, env, parseBody(reviewRotationSchema, body));
	}
}
