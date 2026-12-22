import type { Order, StockOutNote } from '@saha-textile/contracts';
import { istDay } from '@saha-textile/core-domain';

import type { DocumentData, DocumentRow } from '../documents/document-data';
import { longDate } from '../purchasing/purchase-order-document';

const REASON_WORDS: Record<NonNullable<StockOutNote['rows'][number]['reason']>, string> = {
	damaged: 'Damaged or torn',
	stained: 'Stained',
	missing: 'Missing from the shelf',
	wrong_item: 'Not the item ordered',
	other: 'Other',
};

/**
 * The printed stock-out note (Order to Invoice brief, picture 21): the place's pieces one per row, a Good and a
 * "Can't go" box each, and a line to write what is wrong. A note printed after pieces were marked on screen shows
 * those marks. Documents print in English.
 */
export function stockOutNoteData(
	order: Order,
	note: StockOutNote,
	placeName: string,
	seller: DocumentData['seller'],
): DocumentData {
	const date = longDate(istDay(new Date(note.createdAt)));
	const pieces = note.rows.reduce((sum, row) => sum + row.quantity, 0);
	const rows: DocumentRow[] = note.rows.map((row, at) => {
		const line = order.lines.find((l) => l.lineId === row.lineId);
		const title = line ? (line.title['en'] ?? Object.values(line.title)[0] ?? line.sku) : row.lineId;
		const wrong =
			row.check === 'cant_go' && row.reason
				? [REASON_WORDS[row.reason], row.comment].filter(Boolean).join(': ')
				: '';
		return {
			kind: 'line',
			depth: 0,
			cells: {
				good: row.check === 'good' ? 'yes' : '',
				cantGo: row.check === 'cant_go' ? 'yes' : '',
				index: String(at + 1),
				item: [title, ...Object.values(line?.attributes ?? {})].filter(Boolean).join(' · '),
				qty: String(row.quantity),
				wrong,
			},
			sku: line?.sku ?? '',
		};
	});
	const delivery = order.addresses?.delivery ?? null;
	return {
		doc: 'stockOutNote',
		title: 'Stock-out note',
		number: note.number,
		date,
		seller,
		values: {
			noteNo: note.number,
			orderNo: order.orderNumber,
			date,
			takeFrom: placeName,
			pieces: `${pieces} ${pieces === 1 ? 'piece' : 'pieces'}`,
		},
		parties: delivery
			? {
					shipTo: {
						heading: 'Ship to',
						lines: [
							delivery.fullName,
							[delivery.line1, delivery.line2, delivery.city, delivery.postalCode]
								.filter(Boolean)
								.join(', '),
							delivery.state ?? '',
						].filter(Boolean),
					},
				}
			: {},
		rows,
		signatures: { checkedPackedBy: '' },
	};
}
