import { DELIVERY_BILL_KEYS } from '@core/accounts/delivery-bills.gateway';

import type { FileImportKind, FileImportRow, FileImportView } from '@saha-textile/contracts';
import type { QueryKey } from '@tanstack/angular-query-experimental';

/** What the tray, the bell and the lists know of a kind of file. */
export interface ImportKindWords {
	/** What is brought in, as it is called before the file's name. */
	readonly title: string;
	/** The page it belongs to. */
	readonly page: (placeId: string) => readonly string[];
	/** What is read again once all of it counts. */
	readonly shows: (placeId: string) => QueryKey;
	/** Whoever may bring one in. */
	readonly permission: string;
	/** What its last step can be refused with, and the words for it. */
	readonly refusals: Readonly<Record<string, string>>;
	/** The heading of what a row is known by, and that itself. */
	readonly knownBy: string;
	readonly known: (row: Pick<FileImportRow, 'values'>) => string;
	/** The amount a row comes in with, in rupees: as the file says it, or as somebody typed it; null where there is none. */
	readonly amount: (row: Pick<FileImportRow, 'values' | 'answer'>) => number | null;
	/** What an amount above nil is, and one below. */
	readonly sides: readonly [string, string];
}

/** The mark in a page's address with which it opens the import that is under way there. */
export const OPEN_IMPORT = 'import';

const numberOf = (value: unknown): number | null => (typeof value === 'number' ? value : null);

const KINDS: Readonly<Record<FileImportKind, ImportKindWords>> = {
	parcels: {
		title: 'bp_title',
		page: (billId) => ['/expense-bills', billId],
		shows: DELIVERY_BILL_KEYS.parcels,
		permission: 'expense_bill.create',
		refusals: {
			bill_parcels_changed: 'bp_import_parcels_changed',
			bill_parcels_bill_not_posted: 'bp_problem_bill_parcels_bill_not_posted',
			bill_parcels_not_delivery_partner: 'bp_problem_bill_parcels_not_delivery_partner',
		},
		knownBy: 'bp_col_tracking',
		known: ({ values }) => String(values['tracking'] ?? ''),
		amount: ({ values, answer }) => {
			const paise = numberOf(values['paise']);
			return numberOf(answer?.says['amountINR']) ?? (paise === null ? null : paise / 100);
		},
		sides: ['bp_amount_charged', 'bp_amount_back'],
	},
};

export const importKind = ({ kind }: Pick<FileImportView, 'kind'>): ImportKindWords => KINDS[kind];

/** Who can have an import of any kind under way. */
export const IMPORT_PERMISSIONS: readonly string[] = Object.values(KINDS).map(({ permission }) => permission);
