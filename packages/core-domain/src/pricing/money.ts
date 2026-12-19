/**
 * Round a monetary amount to a fixed number of decimals (default 2), half away from zero, on the amount as written.
 *
 * Owner's money rule (19 Dec 2026): under half rounds down, half and over rounds up, and a negative amount rounds the
 * same way as its positive (−2.345 → −2.35). The rounding reads the shortest decimal text of the number, so an amount
 * that reads 10000.005 rounds to 10000.01 even though its binary value sits a hair below the half.
 */
export function roundMoney(amount: number, decimals = 2): number {
	if (!Number.isFinite(amount)) throw new RangeError('amount must be finite');
	if (!Number.isInteger(decimals) || decimals < 0 || decimals > 6) {
		throw new RangeError('decimals must be a whole number from 0 to 6');
	}
	const size = Math.abs(amount);
	// From 1e21 up a number is already whole and prints with an exponent.
	if (size >= 1e21) return amount;
	// Below 1e-6 a number prints with an exponent; fixed text keeps the digits the rounding needs.
	const text = String(size).includes('e') ? size.toFixed(20) : String(size);
	const [whole = '0', fraction = ''] = text.split('.');
	const kept = BigInt(whole + fraction.slice(0, decimals).padEnd(decimals, '0'));
	const up = (fraction[decimals] ?? '0') >= '5' ? 1n : 0n;
	const rounded = Number(kept + up) / 10 ** decimals;
	return amount < 0 && rounded !== 0 ? -rounded : rounded;
}

/** Convert a canonical INR amount into another currency using its rateFromINR. */
export function convertFromINR(amountINR: number, rateFromINR: number): number {
	if (!Number.isFinite(rateFromINR) || rateFromINR <= 0) throw new RangeError('rateFromINR must be positive');
	if (!Number.isFinite(amountINR) || amountINR < 0) throw new RangeError('amountINR must be non-negative');
	return amountINR * rateFromINR;
}
