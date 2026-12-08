import { Module } from '@nestjs/common';

import { DeliveryBillsController } from './delivery-bills.controller';
import { DeliveryBillsService } from './delivery-bills.service';

/** Delivery partners' bills matched to parcels, and month-end shipping (split-charge brief DB1–DB3, MS1). */
@Module({
	controllers: [DeliveryBillsController],
	providers: [DeliveryBillsService],
})
export class DeliveryBillsModule {}
