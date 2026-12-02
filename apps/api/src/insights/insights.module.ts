import { Module } from '@nestjs/common';

import { InsightsContext } from './insights-context';
import { InsightsGlobeController } from './insights-globe.controller';
import { InsightsGlobeService } from './insights-globe.service';
import { InsightsCustomerMapController } from './insights-customer-map.controller';
import { InsightsCustomerMapService } from './insights-customer-map.service';
import { InsightsReportSources } from './insights-report-sources';
import { InsightsSalesService } from './insights-sales.service';
import { InsightsSourceService } from './insights-source.service';
import { InsightsStockService } from './insights-stock.service';
import { InsightsStoreController } from './insights-store.controller';
import { InsightsStoreService } from './insights-store.service';
import { InsightsController } from './insights.controller';

/** Business Insights (admin › Insights). Repositories come from the global persistence module. */
@Module({
	controllers: [InsightsController, InsightsStoreController, InsightsCustomerMapController],
	providers: [
		InsightsContext,
		InsightsGlobeService,
		InsightsCustomerMapService,
		InsightsSalesService,
		InsightsSourceService,
		InsightsStockService,
		InsightsStoreService,
		InsightsReportSources,
	],
	// B3: the report builder's sales, stock, purchase and shipment sources.
	exports: [InsightsReportSources],
})
export class InsightsModule {}
