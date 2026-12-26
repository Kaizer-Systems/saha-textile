import { DeliveryReport, type DeliveryReportChannel, type DeliveryOutcome } from '@saha-textile/contracts';
import type { DeliveryReportReader } from '@saha-textile/core-domain';

/** Where one channel's MSG91 delivery report keeps what the shop reads, and which state codes are final. */
export interface Msg91ReportFields {
	/** The field holding the id of the message, as MSG91's send answer gave it (the outbox's `providerMessageId`). */
	id: string;
	/** The field holding the state code. A number, or the same number written as text, is read alike. */
	state: string;
	/** Codes for a message that reached the phone or mailbox. */
	delivered: ReadonlyArray<string>;
	/** Codes for a message the carrier or mail server did not take. Any other code says nothing final yet. */
	undelivered: ReadonlyArray<string>;
	/** The field holding MSG91's words for a message not delivered. */
	reason: string;
}

/**
 * MSG91's delivery-report webhooks for SMS and email, as MSG91's help pages describe them ("How to Receive SMS
 * Delivery Reports via Webhook (New)" and the same page for email). Every field name and code here comes from those
 * pages, which contradict themselves in places, and none has been seen in a call from the shop's own MSG91 account. So
 * all of it sits in this one table: checking it against one real call of each channel changes this table and nothing
 * else.
 *
 * What the pages establish, and the reader relies on: the body is JSON; MSG91 calls once per recipient, with one
 * object (a list of objects is read too); the account chooses the webhook's address and may add its own headers.
 *
 * What must be confirmed against a real call before the reports are relied on:
 *
 * - `id`: that this field carries the id MSG91's send answer gave the message. For email that is the send answer's
 *   `data.unique_id`, which the outbox keeps; the page's sample of `requestId` is a UUID while its text calls it a
 *   time, and `msgId` and `uuid` are also offered. For SMS the outbox keeps the Flow answer's `message` when it is 24
 *   hexadecimal characters (`flowMessageId` in tools/sms-flow.tool.ts): documented in MSG91's Send SMS reference as
 *   the 200 answer, not called an id there, to be confirmed by one real send.
 * - `state`: the codes. SMS `status`: 0 Sent, 1 Delivered, 2 Failed, 9 NDNC, 16 and 25 Rejected, 17 Blocked number,
 *   20 Country code blocked. Email `eventId`: 1 Queued, 2 Accepted, 4 Delivered, 5 Opened, 9 Failed.
 * - `reason`: the field with MSG91's words for a failure.
 *
 * A report whose id or state field is missing is not MSG91's shape for the channel, and the whole call is refused.
 */
export const MSG91_DELIVERY_REPORT_FORMAT: Readonly<Record<DeliveryReportChannel, Msg91ReportFields>> = {
	sms: {
		id: 'requestId',
		state: 'status',
		delivered: ['1'],
		undelivered: ['2', '9', '16', '17', '20', '25'],
		reason: 'failureReason',
	},
	email: {
		id: 'requestId',
		state: 'eventId',
		delivered: ['4'],
		undelivered: ['9'],
		reason: 'reason',
	},
};

/** A text value trimmed, or a finite number as text; anything else is not a value. */
function textOf(value: unknown): string | null {
	if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function outcomeOf(fields: Msg91ReportFields, code: string): DeliveryOutcome | null {
	if (fields.delivered.includes(code)) return 'delivered';
	if (fields.undelivered.includes(code)) return 'undelivered';
	return null;
}

/**
 * Reads MSG91's delivery-report call for a channel into the shop's reports, by `MSG91_DELIVERY_REPORT_FORMAT`. Each
 * report is checked against the `DeliveryReport` contract; a state that is not final is left out. Null when any
 * object in the call lacks the channel's id or state field, or is not an object.
 */
export const msg91DeliveryReports: DeliveryReportReader = {
	read(channel: DeliveryReportChannel, body: unknown): DeliveryReport[] | null {
		const fields = MSG91_DELIVERY_REPORT_FORMAT[channel];
		const items: unknown[] = Array.isArray(body) ? body : [body];
		const reports: DeliveryReport[] = [];
		for (const item of items) {
			if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
			const record = item as Record<string, unknown>;
			const id = textOf(record[fields.id]);
			const code = textOf(record[fields.state]);
			if (id === null || code === null) return null;
			const outcome = outcomeOf(fields, code);
			if (!outcome) continue;
			const report = DeliveryReport.safeParse({
				providerMessageId: id,
				outcome,
				reason: outcome === 'undelivered' ? textOf(record[fields.reason]) : null,
			});
			if (!report.success) return null;
			reports.push(report.data);
		}
		return reports;
	},
};
