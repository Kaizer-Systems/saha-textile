import { Module } from '@nestjs/common';

import { InsightsContext } from './insights-context';
import { InsightsReportSources } from './insights-report-sources';
import { InsightsSalesService } from './insights-sales.service';
import { InsightsSourceService } from './insights-source.service';
import { InsightsStockService } from './insights-stock.service';
import { InsightsStoreController } from './insights-store.controller';
import { InsightsStoreService } from './insights-store.service';
import { InsightsController } from './insights.controller';

/** Business Insights (admin › Insights). Repositories come from the global persistence module. */
@Module({
	controllers: [InsightsController, InsightsStoreController],
	providers: [
		InsightsContext,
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
