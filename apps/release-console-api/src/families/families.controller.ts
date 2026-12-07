import { Controller, Get, Param } from '@nestjs/common';
import type {
	DropletFigure,
	EdgeHours,
	NetworkMap,
	PipelinesView,
	VendorAnswer,
} from '@saha-textile/release-console-contracts';

import { FamiliesService } from './families.service.js';

/**
 * The screen families' live pictures (Servers Anywhere brief R2, desktop carousel frames 9 to 13): reads only, for
 * DigitalOcean › Droplets, DigitalOcean › Networking, Cloudflare › Analytics and GitHub › Pipelines.
 */
@Controller('api/projects/:p/repos/:r/families')
export class FamiliesController {
	constructor(private readonly families: FamiliesService) {}

	@Get('droplets')
	droplets(@Param('p') p: string, @Param('r') r: string): Promise<VendorAnswer<DropletFigure[]>> {
		return this.families.droplets(p, r);
	}

	@Get('network')
	network(@Param('p') p: string, @Param('r') r: string): Promise<VendorAnswer<NetworkMap>> {
		return this.families.network(p, r);
	}

	@Get('analytics')
	analytics(@Param('p') p: string, @Param('r') r: string): Promise<VendorAnswer<EdgeHours>> {
		return this.families.analytics(p, r);
	}

	@Get('pipelines')
	pipelines(@Param('p') p: string, @Param('r') r: string): Promise<VendorAnswer<PipelinesView>> {
		return this.families.pipelines(p, r);
	}
}
