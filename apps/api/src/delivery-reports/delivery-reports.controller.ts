import { Body, Controller, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { DeliveryReportBody, DeliveryReportPath, DeliveryReportsReceived } from '@saha-textile/contracts';

import { Public } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { DeliveryReportTokenGuard } from './delivery-report-token.guard';
import { DeliveryReportsService } from './delivery-reports.service';

/**
 * The address the message provider posts delivery reports to: `POST /notifications/delivery-reports/sms` and
 * `/email`, one address per channel, as the provider's account sets one webhook per service. No session and no
 * cookies: the provider's own servers call it, with the key `MSG91_RECEIPT_TOKEN` (`DeliveryReportTokenGuard`), and
 * it answers 404 while that key is not set.
 */
// The provider's servers call it with a key instead of a session, like the payment gateways' webhooks.
@ApiTags(API_TAGS.operations)
@Public()
@UseGuards(DeliveryReportTokenGuard)
@Controller('notifications/delivery-reports')
export class DeliveryReportsController {
	constructor(private readonly reports: DeliveryReportsService) {}

	@Post(':channel')
	@HttpCode(200)
	@Returns(DeliveryReportsReceived)
	@ApiOperation({
		operationId: 'receiveDeliveryReports',
		summary: "Delivery reports from the message provider: each message's delivery state",
	})
	receive(
		@Param(new ZodValidationPipe(DeliveryReportPath)) path: DeliveryReportPath,
		@Body(new ZodValidationPipe(DeliveryReportBody)) body: DeliveryReportBody,
	): Promise<DeliveryReportsReceived> {
		return this.reports.receive(path.channel, body);
	}
}
