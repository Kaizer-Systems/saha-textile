import { DeliveryReportCall, type DeliveryReport, type DeliveryReportChannel } from '@saha-textile/contracts';
import type { DeliveryReportReader } from '@saha-textile/core-domain';

/**
 * Reads a call written in the shop's own shape (`DeliveryReportCall`: one report, or a list of 1 to 100), for a provider
 * account whose webhook body can be written that way. Any other body is not this shape (null).
 */
export const neutralDeliveryReports: DeliveryReportReader = {
	read(_channel: DeliveryReportChannel, body: unknown): DeliveryReport[] | null {
		const call = DeliveryReportCall.safeParse(body);
		if (!call.success) return null;
		return Array.isArray(call.data) ? call.data : [call.data];
	},
};
