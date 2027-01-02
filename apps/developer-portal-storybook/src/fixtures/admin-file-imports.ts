import type { FileImportView } from '@saha-textile/contracts';

export const COURIERS_LIST_ID = 'story-parcels-november';

/** A courier's list of 12,480 parcels that is brought in for one of the courier's bills. */
export const couriersList = (over: Partial<FileImportView>): FileImportView => ({
	id: COURIERS_LIST_ID,
	kind: 'parcels',
	placeId: 'story-bill',
	state: 'arriving',
	run: 1,
	file: { name: 'courier-november.csv', bytes: 1_310_720 },
	head: null,
	columns: null,
	at: { byte: 0, line: 1, number: 1, row: 1 },
	rows: null,
	sums: {},
	answered: {},
	marks: {},
	found: {},
	open: 0,
	listed: 0,
	check: {},
	choices: 0,
	begun: 0,
	singlyTo: 0,
	written: false,
	tidied: false,
	waiting: null,
	trouble: null,
	startedBy: 'story-accountant',
	broughtInBy: null,
	startedAt: '2026-12-29T05:10:00.000Z',
	movedAt: '2026-12-29T05:12:00.000Z',
	endedAt: null,
	...over,
});
