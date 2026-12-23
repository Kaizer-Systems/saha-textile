import { Module } from '@nestjs/common';

import { LocationsModule } from '../locations/locations.module';
import { OrderRoutingModule } from '../routing/order-routing.module';
import { MoneyHeldController } from './money-held.controller';
import { MoneyHeldService } from './money-held.service';

/** Where held money waits (Order to Invoice brief, round 4): the customer and business pages' reads and the Worklist rows. */
@Module({
	imports: [LocationsModule, OrderRoutingModule],
	controllers: [MoneyHeldController],
	providers: [MoneyHeldService],
	exports: [MoneyHeldService],
})
export class MoneyHeldModule {}
