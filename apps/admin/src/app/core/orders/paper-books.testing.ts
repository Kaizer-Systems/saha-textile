import { of } from 'rxjs';
import { vi } from 'vitest';

import { PaperBooksGateway } from './paper-books.gateway';

import type { PaperBookRow } from '@saha-textile/contracts';

/** The Gariahat shop's book of the approved pictures: leaves HB/0001 to HB/0100. */
export const paperBook = (over: Partial<PaperBookRow> = {}): PaperBookRow => ({
	id: 'pb_gar',
	locationId: 'loc_gar',
	locationName: 'Gariahat store',
	gstin: '19AAAAA0000A1Z5',
	prefix: 'HB/',
	first: '0001',
	last: '0100',
	firstNumber: 'HB/0001',
	lastNumber: 'HB/0100',
	started: true,
	revision: 1,
	used: 40,
	cancelled: 0,
	missing: 0,
	unused: 60,
	...over,
});

/** The paper books a page's test reads: none, unless they are given. */
export function paperBooks(...books: PaperBookRow[]) {
	const list = vi.fn(() => of({ books, shops: [], canEdit: false }));
	return { list, provider: { provide: PaperBooksGateway, useValue: { list } } };
}
