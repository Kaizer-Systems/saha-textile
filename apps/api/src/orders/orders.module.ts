import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { OrderPictures } from './order-pictures';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Module({
	imports: [AuthModule],
	controllers: [OrdersController],
	providers: [OrderPictures, OrdersService],
	exports: [OrdersService],
})
export class OrdersModule {}
