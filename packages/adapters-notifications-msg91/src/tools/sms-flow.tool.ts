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
 * ## Sender: SAHAT for Indian numbers only (owner, 24 Dec 2026)
 *
 * SAHAT is an Indian DLT header and cannot be used abroad (MSG91, 23 Dec 2026). The owner: SAHAT "should go only on
 * Indian numbers, letting MSG91 use its default sender elsewhere". So `sender` goes only with a number in India (+91);
 * for any other number it is left out and MSG91's international route sends from its own default sender, at that
 * country's price. MSG91's current Send SMS reference (send-sms.openapi.yml, read 24 Dec 2026) lists no `sender`
 * field: the sender belongs to the template (`sender_id` when it is added), so leaving it out abroad never sends a
 * wrong header. Countries where MSG91 has no default sender fail at MSG91 and the outbox records the failure.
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
	if (config.senderId && isIndianDestination(dispatch.destination)) {
		body['sender'] = config.senderId;
	}
	return client.postJson('https://control.msg91.com/api/v5/flow', body);
}

/**
 * Whether an SMS goes to a number in India, the only place the DLT header may be used. A number written with `+` is
 * Indian when its country code is 91 (country codes never begin with one another, so +91 is India alone). A number
 * without `+` is Indian when it starts with 91 or is a bare 10-digit mobile, which MSG91 reads as Indian.
 */
export function isIndianDestination(destination: string): boolean {
	const digits = normalizeE164Digits(destination);
	if (digits.startsWith('91')) return true;
	return !destination.trim().startsWith('+') && digits.length === 10;
}

/** A whole web address, the kind of value MSG91 shortens: a link to one of our pages. */
export function isWebAddress(value: string): boolean {
	return /^https?:\/\/\S+$/i.test(value);
}

/** Strip non-digits so Flow gets `91…` style mobiles. */
export function normalizeE164Digits(destination: string): string {
	return destination.replace(/\D/g, '');
}
