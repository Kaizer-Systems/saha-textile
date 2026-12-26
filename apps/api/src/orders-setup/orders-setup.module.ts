import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { AuthModule } from '../auth/auth.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { DocumentsModule } from '../documents/documents.module';
import { GstModule } from '../gst/gst.module';
import { BusinessDocuments } from './business-documents';
import { OpeningBills } from '../party-openings/opening-bills';
import { SupplierAdvances } from '../purchasing/supplier-advances';
import { SmallSuppliersService } from '../purchasing/small-suppliers.service';
import { SupplierDues } from '../purchasing/supplier-dues';
import { BusinessesService } from './businesses.service';
import { CouponsService } from './coupons.service';
import { DocumentNumbersService } from './document-numbers.service';
import { OrderSettingsService } from './order-settings.service';
import {
	AdminBusinessesController,
	AdminCouponsController,
	AdminOrderSettingsController,
	AdminZonesController,
} from './orders-setup.controller';
import { ZonePricingService } from './zone-pricing.service';
import { ZonesService } from './zones.service';

/** Coupons, zones, order settings and document numbers (orders and checkout brief, approved 2026-11-20). */
@Module({
	// AccountsTemplatesModule: document numbers read GST's financial year from the rule set RS-YEARS.
	// GstModule: a GST voucher is counted by the registration its place falls under (`GstLocations`).
	// DateRulesModule: the days of a coupon, of a zone's rules and of the agreement a business's set-offs stand on.
	imports: [AuthModule, DocumentsModule, AccountsTemplatesModule, GstModule, DateRulesModule],
	controllers: [
		AdminCouponsController,
		AdminZonesController,
		AdminOrderSettingsController,
		AdminBusinessesController,
	],
	providers: [
		CouponsService,
		ZonesService,
		ZonePricingService,
		OrderSettingsService,
		DocumentNumbersService,
		BusinessesService,
		BusinessDocuments,
		SupplierDues,
		SmallSuppliersService,
		SupplierAdvances,
		OpeningBills,
	],
	exports: [
		CouponsService,
		ZonesService,
		ZonePricingService,
		OrderSettingsService,
		DocumentNumbersService,
		BusinessesService,
		SupplierDues,
		SmallSuppliersService,
		SupplierAdvances,
		OpeningBills,
	],
})
export class OrdersSetupModule {}
