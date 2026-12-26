/**
 * "This supplier paper is already in the books": the API's refusal when a supplier bill, a supplier's note or a bill
 * photo is already held by another document (a purchase entry, an expense bill, a petty cash expense, a claim). Its
 * message names the holder, `bill_seen_before:<paper|photo>:<holder kind>[:draft]:<number>`; here it becomes a word
 * key with the number to show. `bill_seen_meanwhile` is a save that met another save of the same paper at the same
 * moment. Null for any other message.
 */
const SEEN = /^bill_seen_before:(paper|photo):([A-Za-z]+):(?:(draft):)?(.*)$/;

export function billSeenKey(message: string): { key: string; params: Record<string, string> } | null {
	if (message === 'bill_seen_meanwhile') return { key: 'bill_seen_meanwhile', params: {} };
	const seen = SEEN.exec(message);
	if (!seen) return null;
	const [, by, kind, draft, number] = seen;
	return { key: `bill_seen_${by}_${kind}${draft ? '_draft' : ''}`, params: { number: String(number) } };
}
