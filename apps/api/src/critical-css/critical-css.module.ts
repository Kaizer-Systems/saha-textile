import { Module } from '@nestjs/common';
import { MongoCriticalCssStore } from '@saha-textile/adapters-db-mongo';

import { CriticalCssController } from './critical-css.controller';
import { CriticalCssService } from './critical-css.service';
import { CRITICAL_CSS_STORE } from './critical-css.tokens';
import { ShopServerTokenGuard } from './shop-server-token.guard';

/**
 * The shop's critical CSS answers shared by every shop copy (droplet brief round 3, F-SHARED-CSS). The store is
 * MongoDB behind this API; the shop's server never talks to a database. The per-answer work claim uses the cluster's
 * job leases (`ClusterModule`, global).
 */
@Module({
	controllers: [CriticalCssController],
	providers: [
		CriticalCssService,
		ShopServerTokenGuard,
		{ provide: CRITICAL_CSS_STORE, useClass: MongoCriticalCssStore },
	],
})
export class CriticalCssModule {}
