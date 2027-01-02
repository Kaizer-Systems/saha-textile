import { rupees } from '@core/purchasing/purchasing-format';

/** ₹1 crore and ₹1 lakh, the units a limit is said in. */
const UNITS = [
	['inr_crore', 1e7],
	['inr_lakh', 1e5],
] as const;

/** A limit as people say it, "₹5 crore" or "₹75 lakh"; one with more than two decimals of a lakh is written in full. */
export function limitSaid(inr: number, say: (key: string, params: { n: number }) => string): string {
	const unit = UNITS.find(([, size]) => inr >= size && Number.isInteger((inr / size) * 100));
	return unit ? say(unit[0], { n: inr / unit[1] }) : rupees(inr);
}
