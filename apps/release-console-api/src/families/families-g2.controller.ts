import { Controller, Get, Param } from '@nestjs/common';
import type {
	BillingView,
	DomainsView,
	PoliciesView,
	SecurityEvents,
	SpacesUsage,
	VendorAnswer,
} from '@saha-textile/release-console-contracts';

import { FamiliesG2Service } from './families-g2.service.js';

/**
 * The R2 pictures of the round of 7 December: reads only, for DigitalOcean › Spaces (G-14), DigitalOcean › Monitoring
 * (G-16), Cloudflare › Security (G-17) and Governance › Costs and quotas (G-24).
 */
@Controller('api/projects/:p/repos/:r/families')
export class FamiliesG2Controller {
	constructor(private readonly families: FamiliesG2Service) {}

	@Get('spaces')
	spaces(@Param('p') p: string, @Param('r') r: string): Promise<VendorAnswer<SpacesUsage>> {
		return this.families.spaces(p, r);
	}

	@Get('policies')
	policies(@Param('p') p: string, @Param('r') r: string): Promise<VendorAnswer<PoliciesView>> {
		return this.families.policies(p, r);
	}

	@Get('security')
	security(@Param('p') p: string, @Param('r') r: string): Promise<VendorAnswer<SecurityEvents>> {
		return this.families.security(p, r);
	}

	@Get('certificates')
	certificates(@Param('p') p: string, @Param('r') r: string): Promise<VendorAnswer<DomainsView>> {
		return this.families.certificates(p, r);
	}

	@Get('costs')
	costs(@Param('p') p: string, @Param('r') r: string): Promise<VendorAnswer<BillingView>> {
		return this.families.costs(p, r);
	}
}
