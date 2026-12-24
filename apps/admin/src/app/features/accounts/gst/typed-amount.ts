/** An amount typed in rupees, in paise; it can lower a figure, so "−1,500" or "-1500" is kept negative. */
export function signedPaise(value: string): number {
	const n = Number(value.replace(/[,₹\s]/g, '').replace('−', '-'));
	return Number.isFinite(n) ? Math.round(n * 100) : 0;
}
