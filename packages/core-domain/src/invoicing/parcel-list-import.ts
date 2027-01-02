import type {
	FileImport,
	FileImportMark,
	FileImportRow,
	KeptParcelRow,
	ParcelRowReason,
} from '@saha-textile/contracts';

import { amountText, readAmount } from '../file-imports/amount-cell';
import { inOneOrder } from '../file-imports/import-sums';
import type { EarlierRows, ImportKind, ImportWork, ReadRow } from '../file-imports/import-work';
import type { RawRow } from '../file-imports/raw-rows';
import type {
	BillParcelRowRepository,
	BillParcelsRepository,
	ShipmentRepository,
	TaxInvoiceRepository,
	TransactionContext,
} from '../ports/index';

import { ofParcel, parcelFact, trackingKey } from './delivery-bill-rules';

/**
 * A delivery partner's list as a file of any length (split-charge brief DB1; 31 Dec 2026: no limit on rows). Every row comes
 * in: one that matches no parcel, has no tracking number or no readable amount is a row of the bill too, so what the card
 * adds up is what the list says.
 */

/** The largest amount one row can have, in paise: what the books hold on one line. */
const MOST_PAISE = 10n ** 12n;
const TWO_COLUMNS = 'amount,tracking';

/** An amount somebody typed for a row: rupees with two decimals at most, below nil where something was given back. */
function typedPaise(says: unknown): number | null {
	if (typeof says !== 'number') return null;
	const read = readAmount(String(says));
	return read && !read.rounded && within(read.paise) ? Number(read.paise) : null;
}
const within = (paise: bigint) => paise <= MOST_PAISE && paise >= -MOST_PAISE;
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const number = (value: unknown): number | null => (typeof value === 'number' ? value : null);

/** What a row stands on the bill with, in paise: as somebody typed it, else as it was read; null where there is neither. */
const paiseOf = ({ values, answer }: Pick<FileImportRow, 'values' | 'answer'>): number | null =>
	(answer ? typedPaise(answer.says.amountINR) : null) ?? number(values.paise);

/** What can be said of the kind before a row is read: two columns, and an amount as the answer to a marked row. */
export const PARCEL_LIST: ImportKind = {
	kind: 'parcels',
	asksForColumns: true,
	columnsFit: (columns, heading) => {
		const { tracking = -1, amount = -1 } = columns;
		const inHeading = [tracking, amount].every((column) => column >= 0 && column < heading.length);
		return Object.keys(columns).sort().join() === TWO_COLUMNS && inHeading && tracking !== amount;
	},
	answerFits: (says) => Object.keys(says).join() === 'amountINR' && typedPaise(says.amountINR) !== null,
	comesIn: (row) => ({ amount: BigInt(paiseOf(row) ?? 0) }),
};

/** What a bill's list is matched against besides our parcels: the link as it stands, with the reasons given in it. */
export const parcelsBasis = (link: { readonly version: number } | null): string =>
	link ? `version ${link.version}` : 'none yet';

/** What a row was matched to, as it waits with the row. */
type ParcelMatch = ReturnType<typeof ofParcel> & Pick<KeptParcelRow, 'time' | 'reason' | 'note'>;

/** Every reason there is: one that is added later doesn't compile until it stands here. */
const REASONS: Readonly<Record<ParcelRowReason, true>> = {
	return_to_us: true,
	return_pickup: true,
	weight_difference: true,
	cash_collection: true,
	other: true,
};
const isReason = (value: unknown): value is ParcelRowReason =>
	typeof value === 'string' && Object.hasOwn(REASONS, value);

/** A row of the file as the bill keeps it, with what a person typed for it. */
function kept({ row, key, values, match, answer }: FileImportRow, file: FileImport): KeptParcelRow {
	const shipmentId = text(match?.shipmentId);
	return {
		id: `${file.id}:${row}`,
		expenseBillId: file.placeId,
		listId: file.id,
		place: row,
		key,
		time: Number(match?.time),
		trackingNumber: String(values.tracking),
		amountPaise: paiseOf({ values, answer }),
		shipmentId,
		orderId: text(match?.orderId),
		parcelNumber: text(match?.parcelNumber),
		sentOn: text(match?.sentOn),
		chargedPaise: number(match?.chargedPaise),
		reason: isReason(match?.reason) ? match.reason : null,
		note: text(match?.note),
		matchedBy: shipmentId === null ? null : 'tracking',
	};
}

/** The worker's part of a partner's list: how it is read, matched and written. */
export class ParcelListWork implements ImportWork {
	readonly kind = PARCEL_LIST.kind;
	readonly asksForColumns = PARCEL_LIST.asksForColumns;
	readonly columnsFit = PARCEL_LIST.columnsFit;
	readonly answerFits = PARCEL_LIST.answerFits;
	readonly comesIn = PARCEL_LIST.comesIn;

	constructor(
		private readonly links: Pick<BillParcelsRepository, 'forBill'>,
		private readonly rows: Pick<
			BillParcelRowRepository,
			'add' | 'between' | 'totalsBetween' | 'ends' | 'takeAway' | 'given'
		>,
		private readonly shipments: Pick<ShipmentRepository, 'findByTrackingNumbers'>,
		private readonly invoices: Pick<TaxInvoiceRepository, 'findByShipments'>,
	) {}

	read({ cells, fault }: RawRow, { columns }: Pick<FileImport, 'columns'>): ReadRow {
		// The common part says what is wrong with it, and it waits for its amount.
		if (fault) return { key: null, values: { tracking: '', paise: null }, marks: [], sums: {} };
		// A row with fewer cells than the heading has nothing in the last ones.
		const cell = (name: string) => cells[Number(columns?.[name])] ?? '';
		const marks: FileImportMark[] = [];
		const mark = (code: string, what: string, made: string | null) =>
			marks.push({ code, said: what, made, stops: false });

		const tracking = cell('tracking').trim().replace(/^'/, '').trim();
		const key = trackingKey(tracking) || null;
		if (key === null) mark('tracking_missing', cell('tracking'), null);

		const amount = cell('amount');
		const read = readAmount(amount);
		const paise = read && within(read.paise) ? read.paise : null;
		if (!amount.trim()) mark('amount_missing', amount, null);
		else if (paise === null) mark('amount_unreadable', amount, null);
		else if (read?.rounded) mark('amount_rounded', amount, amountText(paise));
		return {
			key,
			values: { tracking, paise: paise === null ? null : Number(paise) },
			marks,
			sums: { amount: paise ?? 0n },
		};
	}

	/** Nothing is wrong with a list as a whole: each of its rows stands by itself. */
	wrong(): null {
		return null;
	}

	async basis({ placeId }: Pick<FileImport, 'placeId'>): Promise<string> {
		return parcelsBasis(await this.links.forBill(placeId));
	}

	/**
	 * Each row's parcel, by its tracking number. A reason somebody gave on the list before this one stays: on the row that
	 * charges for a parcel again, the second for the second; on a row that matches none, the last one given to its number.
	 */
	async lookUp(rows: readonly FileImportRow[], file: FileImport, earlier: EarlierRows) {
		const keys = [...new Set(rows.flatMap(({ key }) => key ?? []))];
		const parcels = await this.shipments.findByTrackingNumbers(keys);
		const invoices = await this.invoices.findByShipments(parcels.map(({ id }) => id));
		// Of two parcels with one number it is the one sent last.
		const parcelOf = new Map(
			parcels
				.map((parcel) => parcelFact(parcel, invoices))
				.sort((one, other) => inOrder(one.sentOn, other.sentOn) || inOrder(one.shipmentId, other.shipmentId))
				.map((parcel) => [trackingKey(parcel.trackingNumber), parcel]),
		);
		const link = await this.links.forBill(file.placeId);
		const given = new Map(link ? (await this.rows.given(link, keys)).map((one) => [one.key, one]) : []);
		const times = new Map((await earlier(keys)).map(({ key, match }) => [key, Number(match?.time)]));
		return rows.map(({ key }) => {
			const time = (times.get(key) ?? 0) + 1;
			// A row without a number is the first of its own.
			if (key !== null) times.set(key, time);
			const parcel = parcelOf.get(key ?? '') ?? null;
			const before = given.get(key ?? '');
			const reason = parcel
				? before?.again.find((one) => one.time === time && one.shipmentId === parcel.shipmentId)
				: before?.last;
			const match: ParcelMatch = {
				...ofParcel(parcel),
				time,
				reason: reason?.reason ?? null,
				note: reason?.note ?? null,
			};
			return { match, found: [], needs: false };
		});
	}

	async write(rows: readonly FileImportRow[], file: FileImport, context: TransactionContext): Promise<void> {
		await this.rows.add(
			rows.map((row) => kept(row, file)),
			context,
		);
	}

	expected(row: FileImportRow, file: FileImport): string {
		return inOneOrder(kept(row, file));
	}

	async written({ id }: Pick<FileImport, 'id'>, from: number, to: number) {
		return (await this.rows.between(id, from, to)).map((row) => ({ row: row.place, text: inOneOrder(row) }));
	}

	async writtenTotals({ id }: Pick<FileImport, 'id'>, from: number, to: number) {
		const { rows, paise } = await this.rows.totalsBetween(id, from, to);
		return { rows, sums: { amount: paise } };
	}

	async writtenEnds({ id }: Pick<FileImport, 'id'>) {
		return this.rows.ends(id);
	}

	async takeAway({ id }: Pick<FileImport, 'id'>, atMost: number, context: TransactionContext): Promise<number> {
		return this.rows.takeAway(id, atMost, context);
	}
}

const inOrder = (one: string, other: string): number => (one < other ? -1 : Number(one > other));
