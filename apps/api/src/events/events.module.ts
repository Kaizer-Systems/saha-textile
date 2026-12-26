import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { AdminEventsController } from './admin-events.controller';
import { AdminOfferSmsHoursController } from './admin-offer-sms-hours.controller';
import { EventCatalog } from './event-catalog';
import { EventClock } from './event-clock';
import { EventMessageJob } from './event-message.job';
import { EventMessenger } from './event-messenger';
import { EventProductsService } from './event-products.service';
import { EventsAdminService } from './events-admin.service';
import { EventsPublicController } from './events-public.controller';
import { EventsPublicService } from './events-public.service';
import { HeldOfferSmsJob } from './held-offer-sms.job';
import { OfferSmsHoursService } from './offer-sms-hours.service';
import { SmsSendWindowSetup } from './sms-send-window.setup';

/** Launch and sale events (owner log § launch and sale events, 2026-11-09). */
@Module({
	imports: [AuthModule, CatalogModule, DateRulesModule],
	controllers: [EventsPublicController, AdminEventsController, AdminOfferSmsHoursController],
	providers: [
		EventCatalog,
		EventClock,
		EventMessageJob,
		EventMessenger,
		EventProductsService,
		EventsAdminService,
		EventsPublicService,
		HeldOfferSmsJob,
		OfferSmsHoursService,
		SmsSendWindowSetup,
	],
})
export class EventsModule {}
