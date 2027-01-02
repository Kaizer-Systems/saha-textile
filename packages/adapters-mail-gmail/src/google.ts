/** What both ways into Gmail share: a mailbox's own sign-in (`GmailMailbox`) and the add-only key (`GmailMailDrop`). */

export const TOKEN = 'https://oauth2.googleapis.com/token';
export const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
/** Refresh an access token this long before Google says it expires. */
export const EARLY_MS = 60_000;
/** A sign-in Google has not answered by then has failed; the mailbox's next call signs in again. */
export const SIGN_IN_TIMEOUT_MS = 15_000;
/**
 * How long one try of a call may take when a Contact Us message waits for it: the look for an earlier mail, and the import.
 * All calls of one attempt end well inside its claim (`CONTACT_CLAIM_MS`), so a copy that waits for Gmail never places a
 * message another copy has taken over meanwhile.
 */
export const CONTACT_CALL_MS = 20_000;
/**
 * Gmail's import call, whoever signs in for it: never to Spam, and listed by the time it was placed, so a message that
 * waited stands on top and not among the mail of the day it was written.
 */
export const IMPORT_PATH = '/messages/import?neverMarkSpam=true&internalDateSource=receivedTime';

/** Gmail's "slow down": 429, or 403 whose reason is a rate limit (not a refused permission). */
export async function tooFast(response: Response): Promise<boolean> {
	if (response.status === 429) return true;
	if (response.status !== 403) return false;
	const body = await response.clone().text();
	return /rateLimitExceeded|userRateLimitExceeded/.test(body);
}
