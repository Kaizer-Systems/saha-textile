import { Module } from '@nestjs/common';
import { MongoMessageOutboxRepository } from '@saha-textile/adapters-db-mongo';
import { msg91DeliveryReports } from '@saha-textile/adapters-notifications-msg91';
import { firstDeliveryReportReader } from '@saha-textile/core-domain';

import { DeliveryReportTokenGuard } from './delivery-report-token.guard';
import { DeliveryReportsController } from './delivery-reports.controller';
import { DELIVERY_REPORT_READER, DeliveryReportsService, MESSAGE_DELIVERY_RECORDER } from './delivery-reports.service';
import { neutralDeliveryReports } from './neutral-delivery-reports';

/**
 * Delivery reports from the message provider, written on the outbox row of each message. A body in the shop's own
 * shape is read first (for a provider account that can write it), then MSG91's (`msg91DeliveryReports`). The recorder
 * is the outbox's MongoDB repository, which keeps no state of its own.
 */
@Module({
	controllers: [DeliveryReportsController],
	providers: [
		DeliveryReportsService,
		DeliveryReportTokenGuard,
		{
			provide: DELIVERY_REPORT_READER,
			useValue: firstDeliveryReportReader([neutralDeliveryReports, msg91DeliveryReports]),
		},
		{ provide: MESSAGE_DELIVERY_RECORDER, useFactory: () => new MongoMessageOutboxRepository() },
	],
})
export class DeliveryReportsModule {}
