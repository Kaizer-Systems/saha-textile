import { expect, it } from 'vitest';

import { limitSaid } from './limit-said';

it('says a limit in crore or lakh, and in full when it is neither', () => {
	const say = (key: string, { n }: { n: number }) => `${key} ${n}`;
	expect([5_00_00_000, 1_50_00_000, 75_00_000, 1_23_45_678, 50_000].map((inr) => limitSaid(inr, say))).toEqual([
		'inr_crore 5',
		'inr_crore 1.5',
		'inr_lakh 75',
		'₹1,23,45,678',
		'₹50,000',
	]);
});
