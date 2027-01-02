import { Module } from '@nestjs/common';

import { FileImportsModule } from '../file-imports/file-imports.module';
import { CourierBills } from './courier-bills';
import { DeliveryBillsController } from './delivery-bills.controller';
import { DeliveryBillsService } from './delivery-bills.service';
import { ParcelListsService } from './parcel-lists.service';

/** Delivery partners' bills matched to parcels, and month-end shipping (split-charge brief DB1–DB3, MS1). */
@Module({
	imports: [FileImportsModule],
	controllers: [DeliveryBillsController],
	providers: [CourierBills, ParcelListsService, DeliveryBillsService],
})
export class DeliveryBillsModule {}
