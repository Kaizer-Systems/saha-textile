import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { DateRulesModule } from '../date-rules/date-rules.module';

import { AssetSales } from './asset-sales';
import { CreditReturns } from './credit-returns';
import { GstBillCreditController } from './gst-bill-credit.controller';
import { GstByMonthController } from './gst-by-month.controller';
import { GstByMonthService } from './gst-by-month.service';
import { GstLocations } from './gst-locations';
import { GstHsnRatesController, GstRatesController } from './gst-rates.controller';
import { GstReturnTurns } from './gst-return-turns';
import { GstReturnsController } from './gst-returns.controller';
import { GstReturnsService } from './gst-returns.service';
import { GstSchemesService } from './gst-schemes.service';
import { Gstr2bController } from './gstr2b.controller';
import { Gstr2bService } from './gstr2b.service';
import { Gstr3bInputs } from './gstr3b-inputs';
import { InputTaxDocuments } from './input-tax-documents';
import { LateInputClaims } from './late-input-claims';
import { IssuedPapers } from './issued-papers';
import { OpeningGstCredit } from './opening-gst-credit';
import { PaperMonths } from './paper-months';

/** GST returns from the books and GSTR-2B against our purchases (accounts brief G). */
@Module({
	imports: [AccountsTemplatesModule, DateRulesModule],
	controllers: [
		GstReturnsController,
		Gstr2bController,
		GstBillCreditController,
		GstByMonthController,
		GstRatesController,
		GstHsnRatesController,
	],
	providers: [
		GstReturnTurns,
		GstReturnsService,
		GstSchemesService,
		CreditReturns,
		InputTaxDocuments,
		Gstr2bService,
		Gstr3bInputs,
		LateInputClaims,
		GstByMonthService,
		OpeningGstCredit,
		GstLocations,
		IssuedPapers,
		AssetSales,
		PaperMonths,
	],
	exports: [
		AssetSales,
		CreditReturns,
		GstReturnsService,
		Gstr3bInputs,
		GstLocations,
		InputTaxDocuments,
		LateInputClaims,
		OpeningGstCredit,
		PaperMonths,
	],
})
export class GstModule {}
