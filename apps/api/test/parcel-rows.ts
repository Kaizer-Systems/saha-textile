import type { BillParcelRow, BillParcels, FileImport, KeptParcelRow, ParcelRowReason } from '@saha-textile/contracts';
import {
	trackingKey,
	type BillParcelRowRepository,
	type GivenReasons,
	type StandingParcels,
} from '@saha-textile/core-domain';

/**
 * The rows of bills in the plainest way there is: for unit tests, and for the store's own test on a real database, which
 * has to answer as this does (`packages/adapters-db-mongo/test/bill-parcels.persistence.test.ts`).
 */
export class ParcelRows implements BillParcelRowRepository {
	rows: KeptParcelRow[] = [];

	constructor(private readonly links: ReadonlyMap<string, BillParcels>) {}

	private standing = ({ expenseBillId, listId }: StandingParcels) =>
		this.rows
			.filter((row) => row.expenseBillId === expenseBillId && (row.listId === listId || row.listId === null))
			.sort((one, other) => one.place - other.place || (one.id < other.id ? -1 : 1));

	async add(rows: readonly KeptParcelRow[]) {
		this.rows.push(...structuredClone(rows));
	}
	async between(listId: string, from: number, to: number) {
		return this.rows
			.filter((row) => row.listId === listId && row.place >= from && row.place <= to)
			.sort((one, other) => one.place - other.place);
	}
	async totalsBetween(listId: string, from: number, to: number) {
		const rows = await this.between(listId, from, to);
		return { rows: rows.length, paise: String(rows.reduce((sum, row) => sum + (row.amountPaise ?? 0), 0)) };
	}
	async ends(listId: string) {
		const rows = await this.between(listId, 1, Infinity);
		return { first: rows[0]?.place ?? null, last: rows.at(-1)?.place ?? null };
	}
	async given(of: StandingParcels, keys: readonly string[]): Promise<GivenReasons[]> {
		return keys.flatMap((key) => {
			const rows = this.standing(of).filter((row) => row.key === key && row.reason !== null);
			const last = rows.at(-1);
			if (!last) return [];
			const again = rows.filter(({ shipmentId }) => shipmentId !== null);
			return [{ key, last: { reason: last.reason, note: last.note }, again }];
		});
	}
	async takeAway(listId: string, atMost: number) {
		const gone = new Set(this.rows.filter((row) => row.listId === listId).slice(0, atMost));
		this.rows = this.rows.filter((row) => !gone.has(row));
		return gone.size;
	}
	async page(of: StandingParcels, { page, pageSize }: { page: number; pageSize: number }) {
		return this.standing(of).slice((page - 1) * pageSize, page * pageSize);
	}
	async sums(of: StandingParcels) {
		const rows = this.standing(of);
		const paise = (some: readonly KeptParcelRow[]) =>
			String(some.reduce((sum, { amountPaise }) => sum + (amountPaise ?? 0), 0));
		const given = new Set(rows.flatMap(({ reason }) => reason ?? []));
		return {
			rows: rows.length,
			plain: rows.filter((row) => row.shipmentId && !row.reason).length,
			paise: paise(rows),
			reasons: [...given].map((reason: ParcelRowReason) => {
				const some = rows.filter((row) => row.reason === reason);
				return { reason, rows: some.length, paise: paise(some) };
			}),
		};
	}
	async plainAfter(of: StandingParcels, after: { id: string } | undefined, limit: number) {
		const rows = this.standing(of);
		return rows
			.slice(after ? rows.findIndex(({ id }) => id === after.id) + 1 : 0)
			.flatMap(({ id, place, shipmentId, reason }) => (shipmentId && !reason ? [{ id, place, shipmentId }] : []))
			.slice(0, limit);
	}
	async charges(shipmentIds: readonly string[]) {
		return [...this.links.values()]
			.filter(({ mode }) => mode === 'itemised')
			.flatMap((link) => {
				const standing = this.standing(link);
				return [...new Set(shipmentIds)].flatMap((shipmentId) => {
					const rows = standing.filter((row) => row.shipmentId === shipmentId);
					if (!rows.length) return [];
					const plain = rows.filter(({ reason }) => !reason).length;
					const paise = rows.reduce((sum, { amountPaise }) => sum + (amountPaise ?? 0), 0);
					const { expenseBillId, supplierId } = link;
					return [{ shipmentId, expenseBillId, supplierId, plain, paise }];
				});
			});
	}
	async find(of: StandingParcels, id: string) {
		// A copy, as from a database: what was read before a change doesn't follow it.
		return structuredClone(this.standing(of).find((row) => row.id === id) ?? null);
	}
	async firstOf(of: StandingParcels, shipmentIds: readonly string[]) {
		const rows = shipmentIds.flatMap((id) => this.standing(of).find((row) => row.shipmentId === id) ?? []);
		return structuredClone(rows);
	}
	async replace(rows: readonly KeptParcelRow[]) {
		this.rows = this.rows.map((row) => structuredClone(rows.find(({ id }) => id === row.id)) ?? row);
	}
	async giveReason(
		of: StandingParcels,
		which: { id: string } | { key: string },
		given: Pick<BillParcelRow, 'reason' | 'note'>,
	) {
		const rows = this.standing(of).filter((row) =>
			'id' in which ? row.id === which.id : row.key === which.key && !row.shipmentId,
		);
		for (const row of rows) Object.assign(row, given);
		return rows.length;
	}
	async dropPicked(expenseBillId: string, onList: string | null) {
		const listed = this.rows.flatMap((row) => (row.listId === onList && row.shipmentId ? [row.shipmentId] : []));
		this.rows = this.rows.filter(
			(row) =>
				row.expenseBillId !== expenseBillId ||
				row.listId !== null ||
				(onList !== null && !listed.includes(String(row.shipmentId))),
		);
	}
}

/** One row as it is kept, with what a test says of it. */
export const keptRow = (over: Partial<KeptParcelRow> = {}): KeptParcelRow => {
	const trackingNumber = over.trackingNumber ?? 'X';
	return {
		id: `row_${trackingNumber}`,
		expenseBillId: 'eb_1',
		listId: null,
		place: 1,
		key: trackingKey(trackingNumber) || null,
		time: 1,
		trackingNumber,
		amountPaise: 0,
		shipmentId: null,
		orderId: null,
		parcelNumber: null,
		sentOn: null,
		chargedPaise: null,
		reason: null,
		note: null,
		matchedBy: null,
		...over,
	};
};

/** A partner's list whose rows are written and checked: what is left is its last step. */
export const listImport = (over: Partial<FileImport> = {}): FileImport => {
	const end = { byte: 90, line: 4, number: 4, row: 4 };
	const at = '2026-11-30T10:00:00.000Z';
	return {
		id: 'imp_1',
		kind: 'parcels',
		placeId: 'eb_1',
		state: 'last_step',
		run: 9,
		file: {
			name: 'delhivery-nov.csv',
			bytes: 90,
			sameness: 's',
			key: 'imports/imp_1/k',
			uploadId: null,
			parts: 0,
			etag: 'e',
		},
		head: {
			letters: 'utf-8',
			separator: ',',
			heading: ['AWB', 'Freight'],
			sorts: [['mixed'], ['amount']],
			filled: [0, 1],
			byte: 12,
			line: 2,
			number: 2,
		},
		columns: { tracking: 0, amount: 1 },
		at: end,
		rows: 3,
		sums: {},
		answered: {},
		marks: {},
		found: {},
		open: 0,
		listed: 0,
		basis: 'none yet',
		check: {},
		choices: 2,
		begun: 0,
		singlyTo: 0,
		written: true,
		tidied: false,
		waiting: null,
		trouble: null,
		startedBy: 'adm_1',
		broughtInBy: 'adm_1',
		startedAt: at,
		movedAt: at,
		endedAt: null,
		...over,
	};
};
