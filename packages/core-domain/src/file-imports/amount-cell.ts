/** An amount read from a cell of a file: in paise, and whether the file's had more than two decimals. */
export interface ReadAmount {
	readonly paise: bigint;
	readonly rounded: boolean;
}

/** No amount is longer than this, so a long text is never searched for one. */
const LONGEST = 60;
const AMOUNT = /^'?(\()?([-−])?(?:₹|rs\.?|inr)?([-−])?(\d[\d,]*)?(?:\.(\d*))?(?:\/-)?([-−])?(?:₹|rs\.?|inr)?(\))?$/i;
/** Commas as they are set in India and elsewhere: two or three digits between them, three after the last. */
const GROUPED = /^\d{1,3}(?:,\d{2,3})*,\d{3}$/;

/**
 * An amount in rupees as a file writes it: "₹1,234.50", "Rs. 1,23,456", "1250/-", "-45", "45.00-", "(45.00)". Null when it
 * isn't one for sure: "1.234,50", "12,50", "1 250" or "1.2E+03" could each be something else than they look. What goes
 * beyond the paisa is rounded, half a paisa away from nil.
 */
export function readAmount(text: string): ReadAmount | null {
	const said = text.trim();
	if (said.length > LONGEST || /\d\s+\d/.test(said)) return null;
	const [match, open, before, within, whole, decimals = '', after, close] =
		AMOUNT.exec(said.replace(/\s/g, '')) ?? [];
	if (match === undefined || (!whole && !decimals) || (whole?.includes(',') && !GROUPED.test(whole))) return null;
	const minus = [before, within, after, open].filter(Boolean).length;
	if (!!open !== !!close || minus > 1) return null;
	const hundredths = BigInt((whole ?? '').replaceAll(',', '') + decimals.slice(0, 2).padEnd(2, '0'));
	const rest = decimals.slice(2);
	const paise = hundredths + (rest >= '5' ? 1n : 0n);
	return { paise: minus ? -paise : paise, rounded: /[1-9]/.test(rest) };
}

/** An amount in paise as a plain number of rupees: "-1250.46". */
export function amountText(paise: bigint): string {
	const digits = String(paise < 0n ? -paise : paise).padStart(3, '0');
	return `${paise < 0n ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
