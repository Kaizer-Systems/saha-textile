import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import type { DeliveryReportChannel, DeliveryReportsReceived } from '@saha-textile/contracts';
import type { DeliveryReportReader, MessageDeliveryRecorder } from '@saha-textile/core-domain';

import { maskPersonalData } from '../infra/log-masking';

/** The reader of the provider's report bodies (the shop's own shape first, then each provider's). */
export const DELIVERY_REPORT_READER = Symbol('DELIVERY_REPORT_READER');
/** Writes a report on its message's outbox row (`MessageDeliveryRecorder`). */
export const MESSAGE_DELIVERY_RECORDER = Symbol('MESSAGE_DELIVERY_RECORDER');

/**
 * Takes one delivery-report call: reads its body into the shop's reports, then writes each on the outbox row of the
 * message it names. A report reaches no further than that row: the recorder finds it by channel and the provider's id
 * and changes only its delivery state. The answer says how many reports the call held, never which messages exist.
 */
@Injectable()
export class DeliveryReportsService {
	private readonly logger = new Logger(DeliveryReportsService.name);

	constructor(
		@Inject(DELIVERY_REPORT_READER) private readonly reader: DeliveryReportReader,
		@Inject(MESSAGE_DELIVERY_RECORDER) private readonly recorder: MessageDeliveryRecorder,
	) {}

	async receive(channel: DeliveryReportChannel, body: unknown): Promise<DeliveryReportsReceived> {
		const reports = this.reader.read(channel, body);
		if (!reports) throw new BadRequestException('Not a delivery report');
		let unknown = 0;
		for (const report of reports) {
			// The provider's words can quote the address or number the message went to: kept masked.
			const reason = report.reason === null ? null : maskPersonalData(report.reason);
			if ((await this.recorder.recordDelivery({ ...report, reason, channel })) === 'unknown') unknown += 1;
		}
		if (unknown > 0)
			this.logger.warn(`${unknown} of ${reports.length} ${channel} delivery reports named no message`);
		return { received: reports.length };
	}
}
