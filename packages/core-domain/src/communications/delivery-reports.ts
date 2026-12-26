import type { DeliveryReport, DeliveryReportChannel } from '@saha-textile/contracts';

import type { DeliveryReportReader } from '../ports/notification.port';

/** A reader that answers with the first of `readers`, in order, that knows the body's shape; null when none does. */
export function firstDeliveryReportReader(readers: ReadonlyArray<DeliveryReportReader>): DeliveryReportReader {
	return {
		read(channel: DeliveryReportChannel, body: unknown): DeliveryReport[] | null {
			for (const reader of readers) {
				const reports = reader.read(channel, body);
				if (reports) return reports;
			}
			return null;
		},
	};
}
