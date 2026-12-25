import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** For specs only: payroll's refusals, and the books', in the sentences the admin ships. Any other word of such a spec stays its key. */
export const PAYROLL_REFUSALS: Record<string, string> = Object.fromEntries(
	Object.entries(
		JSON.parse(readFileSync(resolve('public/assets/i18n/en.json'), 'utf8')) as Record<string, string>,
	).filter(([key]) => /^((payroll|accounts)_problem|books)_/.test(key)),
);
