import { normalisePhone } from '@saha-textile/contracts/values';

/** India's phone code. */
const INDIA = '91';

/**
 * A phone typed beside a phone-code picker as one text with its country's code (`+447700900123`); empty when nothing was
 * typed. One typed or pasted with its own + keeps its own code, and an Indian number may start with 0 or 91. Whether a 0
 * in front belongs to the number of another country is the server's to say: the number it read is the one that is saved.
 */
export function typedPhone(phoneCode: string, typed: string): string {
	const text = typed.trim();
	if (!text) return '';
	const own = text.startsWith('+') || phoneCode === INDIA ? normalisePhone(text) : '';
	return own.startsWith('+') ? own : normalisePhone(`+${phoneCode}${text}`);
}
