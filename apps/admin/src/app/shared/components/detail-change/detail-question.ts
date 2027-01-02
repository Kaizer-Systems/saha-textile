import { documentLink } from '@core/accounts/document-pages';

import type { DetailPaper, DetailSubject } from '@saha-textile/contracts';

/** The details papers carry, as the form shows them: an address on one line, a State by its name. */
export interface DetailParts {
	/** The legal name; a location's and an employee's only name. */
	name?: string | null;
	tradeName?: string | null;
	gstin?: string | null;
	pan?: string | null;
	address?: string | null;
	state?: string | null;
	/** A location's GST registration, by its GSTIN. */
	registration?: string | null;
}

/** A save that may have to say what kind of change it is. */
export interface DetailQuestion {
	subject: DetailSubject;
	was: DetailParts;
	is: DetailParts;
	/** A business's new State, which decides its open orders' tax. */
	stateCode?: string;
	/** Whether the business then has a GSTIN, which decides it too. */
	registered?: boolean;
}

/** What the window's sentences speak of: one thing by its name, or "the details" where several changed. */
export type DetailWords = 'name' | 'gstin' | 'both' | 'address' | 'details';

export interface DetailAsked {
	/** Old and new, one line for each detail that changed. */
	lines: { was: string; is: string }[];
	words: DetailWords;
	/** What the title names. */
	title: string;
}

const PARTS = ['name', 'tradeName', 'gstin', 'pan', 'address', 'state', 'registration'] as const;
const text = (value: string | null | undefined): string => (value ?? '').trim();

/** What changed, and how the window speaks of it. A new GSTIN brings its own PAN and State, which are not said again. */
export function askedAbout({ subject, was, is }: DetailQuestion): DetailAsked {
	const all = PARTS.filter((part) => is[part] !== undefined && text(was[part]) !== text(is[part]));
	const changed = all.includes('gstin') ? all.filter((part) => part !== 'pan' && part !== 'state') : all;
	const only = (...parts: (typeof PARTS)[number][]) => changed.every((part) => parts.includes(part));
	const named = changed.includes('name') || changed.includes('tradeName');
	const words: DetailWords = only('name', 'tradeName')
		? 'name'
		: only('gstin')
			? 'gstin'
			: only('name', 'tradeName', 'gstin') && named
				? 'both'
				: only('address', 'state')
					? 'address'
					: 'details';
	return {
		lines: changed.map((part) => ({ was: text(was[part]) || '-', is: text(is[part]) || '-' })),
		words,
		title: words === 'name' ? nameTitle(subject.kind, changed) : only('pan') ? 'pan' : words,
	};
}

/** A location and a person have one name; the others a legal name and a trade name. */
function nameTitle(kind: DetailSubject['kind'], changed: readonly string[]): string {
	if (kind === 'location' || kind === 'employee') return 'name';
	if (changed.length > 1) return 'names';
	return changed[0] === 'tradeName' ? 'trade_name' : 'legal_name';
}

/** Where a paper's number leads in "See the papers"; null for a number nothing says the record of. */
export function paperLink({ opens }: Pick<DetailPaper, 'opens'>): string[] | null {
	if (!opens) return null;
	const { page, id } = opens;
	switch (page) {
		case 'order':
			return ['/order/details', id];
		case 'business':
			return ['/businesses', id];
		case 'purchaseOrder':
			return ['/purchase-orders', id];
		case 'payslip': {
			const [month = '', employee = ''] = id.split(':');
			return ['/payroll/runs', month, 'payslips', employee];
		}
		default:
			return documentLink({ type: page, id });
	}
}
