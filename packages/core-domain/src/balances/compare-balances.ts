import {
	BALANCE_FIGURES,
	type BalanceComparisonPort,
	type BalanceDifference,
	type BalanceFigure,
} from '../ports/balance-comparison.port';

/** So many are read at once: small enough that no night's run holds a large part of the books in memory. */
export const BALANCES_AT_ONCE = 200;
/** So many differences are kept for the run's own words; every one is told as it is found. */
const NAMED = 20;

export interface ComparedFigure {
	readonly figure: BalanceFigure;
	readonly checked: number;
	readonly different: number;
	/** Why it was not compared to the end; null when it was. */
	readonly stopped: string | null;
}

export interface BalanceComparisonResult {
	readonly figures: readonly ComparedFigure[];
	/** The first differences found, in the order of the figures. */
	readonly named: readonly BalanceDifference[];
}

/**
 * Compares every kept figure with what it was added up from, and names each that differs. It corrects none: which side is
 * right is for a person to say. A figure that can't be read is said so and does not keep the others from being compared.
 */
export async function compareBalances(deps: {
	balances: BalanceComparisonPort;
	/** Told of every difference as it is found. */
	found?: (figure: BalanceFigure, difference: BalanceDifference) => void;
	atOnce?: number;
}): Promise<BalanceComparisonResult> {
	const { balances, found, atOnce = BALANCES_AT_ONCE } = deps;
	const figures: ComparedFigure[] = [];
	const named: BalanceDifference[] = [];
	for (const figure of BALANCE_FIGURES) {
		let checked = 0;
		let different = 0;
		let stopped: string | null = null;
		try {
			let after: string | null = null;
			do {
				const page = await balances.page(figure, after, atOnce);
				checked += page.checked;
				different += page.differences.length;
				for (const difference of page.differences) {
					found?.(figure, difference);
					if (named.length < NAMED) named.push(difference);
				}
				after = page.next;
			} while (after !== null);
		} catch (error) {
			stopped = error instanceof Error ? error.message : String(error);
		}
		figures.push({ figure, checked, different, stopped });
	}
	return { figures, named };
}

const WORDS: Record<BalanceFigure, string> = {
	stock: 'stock',
	wallet: 'wallets',
	gift_card: 'gift cards',
	coupon: 'coupons',
	order: 'orders',
	purchase_bill: 'purchase bills',
	expense_bill: 'expense bills',
	self_invoice: 'self-invoices',
	opening_bill: 'opening bills',
	refund: 'refunds',
	staff_advance: 'staff advances',
	launch: 'launches',
	option_value: 'product values',
};

/** The run in one line: what differs first, then what was looked at. */
export function describeBalances({ figures, named }: BalanceComparisonResult): string {
	const total = figures.reduce((sum, figure) => sum + figure.different, 0);
	const looked = figures.map(({ figure, checked }) => `${WORDS[figure]} ${checked}`).join(', ');
	const stopped = figures.flatMap(({ figure, stopped: why }) => (why === null ? [] : [`${WORDS[figure]} (${why})`]));
	return [
		...(stopped.length ? [`Not compared to the end: ${stopped.join(', ')}`] : []),
		total
			? `${total} to look at, nothing changed: ${named.map(({ name, says }) => `${name}: ${says}`).join('; ')}${
					total > named.length ? `; and ${total - named.length} more in the worker’s log` : ''
				}`
			: `Every ${stopped.length ? 'other ' : ''}balance is what its entries add up to`,
		`Looked at: ${looked}`,
	].join('. ');
}
