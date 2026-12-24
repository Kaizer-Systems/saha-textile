import type { Msg91HttpClient } from '../client.js';
import type { Msg91AdapterConfig, Msg91ToolDispatch, Msg91ToolResult } from '../types.js';

/**
 * `POST https://control.msg91.com/api/v5/flow` — MSG91's v5 Send SMS (template) API, as documented at
 * docs.msg91.com/sms/send-sms (page updated 29 Oct 2026, read 23 Dec 2026): `template_id`, `short_url`,
 * `short_url_expiry`, `recipients` (`mobiles` plus the template's variables).
 *
 * `providerTemplateId` is the MSG91 SMS template id. The TRAI DLT header and template live inside that template in
 * MSG91; we also pass `sender` from env (`MSG91_SENDER_ID`, SAHAT: the header approved on DLT on 26 Nov 2026).
 *
 * ## Sender and foreign numbers (24 Dec 2026)
 *
 * The sender comes from the MSG91 template: each template version holds its own `sender_id` (SAHAT for ours), and
 * MSG91's current Send SMS reference (send-sms.openapi.yml, updated 29 Oct 2026) has no `sender` field. Its older Flow
 * page reads an API sender only when the flow's sender is set to "FromAPI". The `sender` below is that older field,
 * sent unchanged for every number: no per-number sender logic is built on an undocumented field.
 *
 * A foreign number goes with the same body and the same template id: MSG91 works out the country from the number
 * (country code first), so no route or country field is sent. The owner wants SAHAT on Indian numbers only and MSG91's
 * default sender abroad (24 Dec 2026). Which sender MSG91 puts on a SAHAT template sent to a foreign number is not
 * documented and has been asked of MSG91; any change here waits on its answer (`msg91-intl-sender-research.md`).
 *
 * ## Short links (owner, 23 Dec 2026, templates brief question d)
 *
 * A DLT variable holds about 30 characters and our page addresses run to 60–114, so an SMS whose variables carry a web
 * address asks MSG91 to shorten it (`short_url: "1"`): the customer sees `https://m.9m.io/SAHAT/<code>`, which DLT has
 * whitelisted, and lands on our page. Every other SMS says `"0"`, so a code SMS never has anything rewritten. MSG91's
 * URL Shortener is switched on (Enable Service, and Sender mapping for SAHAT, which puts `/SAHAT/` in the link) when
 * the SMS templates are added to MSG91. No `short_url_expiry` is sent, so MSG91's own expiry applies (it allows up to
 * a year). Emails keep the full address. MSG91 never shortens an address on localhost.
 *
 * ## ⚠ PENDING LIVE VERIFICATION — the id field name
 *
 * MSG91 renamed this concept from "Flow" to "Template" across v5, and both `flow_id` and
 * `template_id` have been accepted by that endpoint at different times. The current public
 * documentation (above) names only `template_id`.
 *
 * Both keys are sent deliberately. They carry the SAME value, so whichever name the account's
 * API version honours receives the correct id and the other is surplus — a one-field
 * redundancy that turns a coin-flip into a certainty until the first real send confirms which
 * is live. Drop the loser then; do not guess now.
 *
 * Tracked in `project-progress.mdx` as owed verification against a real MSG91 account.
 */
export async function sendSmsFlowViaMsg91(
	client: Msg91HttpClient,
	config: Msg91AdapterConfig,
	dispatch: Msg91ToolDispatch,
): Promise<Msg91ToolResult> {
	const mobiles = normalizeE164Digits(dispatch.destination);
	const recipient: Record<string, string> = { mobiles };
	const values: string[] = [];
	// DLT templates take text only: lists and yes/no flags belong to email templates.
	for (const [key, value] of Object.entries(dispatch.variables)) {
		if (typeof value === 'string' || typeof value === 'number') {
			recipient[key] = String(value);
			values.push(String(value));
		}
	}
	const body: Record<string, unknown> = {
		// Same value under both names — see the PENDING LIVE VERIFICATION note above.
		template_id: dispatch.providerTemplateId,
		flow_id: dispatch.providerTemplateId,
		short_url: values.some(isWebAddress) ? '1' : '0',
		recipients: [recipient],
	};
	if (config.senderId) {
		body['sender'] = config.senderId;
	}
	return client.postJson('https://control.msg91.com/api/v5/flow', body, flowMessageId);
}

/**
 * The message's id in a successful Flow answer, kept on the outbox row so the SMS delivery report can find it. MSG91's
 * Send SMS reference (send-sms.openapi.yml) answers 200 with `{ "message": "5e1e93cad6fc054d8e759a5b", "type":
 * "success" }`: `message` is read only when `type` is `success`, and kept only when the whole value is 24 hexadecimal
 * characters, so the sentence another answer carries in `message` is never kept as an id. Anything else keeps no id
 * (null). That this is the message's id, and which delivery-report field carries it back, is listed with the other
 * facts to confirm in `MSG91_DELIVERY_REPORT_FORMAT`.
 */
export function flowMessageId(answer: unknown): string | null {
	if (!answer || typeof answer !== 'object') return null;
	const { type, message } = answer as Record<string, unknown>;
	if (type !== 'success' || typeof message !== 'string') return null;
	return /^[0-9a-f]{24}$/i.test(message) ? message : null;
}

/** A whole web address, the kind of value MSG91 shortens: a link to one of our pages. */
export function isWebAddress(value: string): boolean {
	return /^https?:\/\/\S+$/i.test(value);
}

/** Strip non-digits so Flow gets `91…` style mobiles. */
export function normalizeE164Digits(destination: string): string {
	return destination.replace(/\D/g, '');
}
