import { describe, expect, it } from 'vitest';

import { guessPayoutColumns, payoutRows } from './payout-columns';

import type { StatementDateFormat } from '@saha-textile/contracts';

/**
 * A payout file that names a payout only on its first row (31 Dec 2026), as one saved from a sheet whose payout cells
 * were joined: the rows under it belong to the payout, or are not paid out yet, and nothing in the file tells which.
 */
describe('a payout named only on its first row', () => {
	const read = (rows: string[][], format: StatementDateFormat = 'DD/MM/YYYY', refunds = true) => {
		const { headingAt, columns } = guessPayoutColumns(rows);
		const { rows: taken, problems, waiting } = payoutRows(rows, headingAt, columns, format, refunds);
		return { taken: taken.map((row) => [row.payoutReference, row.reference]), problems, waiting };
	};
	const HEAD = ['Date', 'UTR', 'Payment ID', 'Amount'];
	const day = '24/11/2026';

	/** The file of each provider we know: its heading, the payout's first row, and a row as the joined cells leave it. */
	const FILES: Array<{ provider: string; head: string[]; first: string[]; next: string[]; refunds?: boolean }> = [
		{
			provider: 'CCAvenue',
			head: ['Settlement Date', 'UTR No', 'Tracking ID', 'Order No', 'Txn Amount', 'TDR', 'GST'],
			first: [day, 'UTR1', 'T1', 'SO-1', '1,180.00', '23.60', '4.25'],
			next: ['', '', 'T2', 'SO-2', '2,000.00', '40.00', '7.20'],
		},
		{
			provider: 'Razorpay',
			head: ['Transaction type', 'Payment ID', 'Amount', 'Fee', 'Tax', 'Settlement ID', 'Settled at', 'Date'],
			first: ['payment', 'pay_1', '1180', '23.60', '4.25', 'setl_1', day, day],
			next: ['payment', 'pay_2', '2000', '40', '7.20', '', '', day],
		},
		{
			provider: 'PayPal',
			head: ['Withdrawal ID', 'Date', 'Transaction ID', 'Currency', 'Gross', 'Fee', 'Balance recovery'],
			first: ['WD-1', day, 'PP1', 'INR', '1180', '-50', ''],
			next: ['', day, 'PP2', 'INR', '2000', '-80', ''],
		},
		{
			provider: 'an HDFC card machine',
			head: ['Settlement Date', 'UTR', 'Batch No', 'Txn Date', 'Gross', 'MDR', 'GST'],
			first: [day, 'UTR441', '0441', '23/11/2026', '18,500.00', '277.50', '49.95'],
			next: ['', '', '0442', '23/11/2026', '6,200.00', '92.00', '16.56'],
		},
		{
			provider: 'Pine Labs',
			head: ['Payout Date', 'UTR', 'Batch No', 'Terminal ID', 'Txn Amount', 'MDR', 'GST'],
			first: [day, 'PL-1', 'B1', '8812', '9000', '36', '6.48'],
			next: ['', '', 'B2', '8813', '500', '2', '0.36'],
		},
		{
			provider: 'Shiprocket',
			head: ['Remittance ID', 'Remittance Date', 'AWB', 'Order ID', 'COD Amount', 'Charges'],
			first: ['RM-1', day, 'AWB1', 'SO-1', '2,499.00', '50'],
			next: ['', '', 'AWB2', 'SO-2', '999.00', '20'],
			refunds: false,
		},
	];

	it.each(FILES)('is never booked as that one row: $provider', ({ head, first, next, refunds }) => {
		const reference = first[guessPayoutColumns([head]).columns.payoutReference!]!;
		expect(read([head, first, next, next], 'DD/MM/YYYY', refunds)).toEqual({
			taken: [],
			problems: [3, 4],
			waiting: [{ payoutReference: reference, rows: [3, 4] }],
		});
	});

	it('waits by itself: the payouts with nothing under them are taken', () => {
		expect(
			read([
				HEAD,
				[day, '', 'T0', '100'],
				[day, 'UTR1', 'T1', '100'],
				[day, 'UTR2', 'T2', '100'],
				[day, '', 'T3', '100'],
				[day, 'UTR3', 'T4', '100'],
			]),
		).toEqual({
			taken: [
				['UTR1', 'T1'],
				['UTR3', 'T4'],
			],
			problems: [2, 5],
			waiting: [{ payoutReference: 'UTR2', rows: [5] }],
		});
	});

	it('is told from a file that names it on every row, where a row without one is not paid out yet', () => {
		const rows = [HEAD, [day, 'UTR1', 'T1', '100'], [day, 'UTR1', 'T2', '100'], [day, 'UTR2', 'T3', '100']];
		expect(read([...rows, [day, '', 'T4', '100']])).toEqual({
			taken: [
				['UTR1', 'T1'],
				['UTR1', 'T2'],
				['UTR2', 'T3'],
			],
			problems: [5],
			waiting: [],
		});
	});

	it('is not taken for named on every row by its own total line', () => {
		for (const total of [
			[day, 'UTR1', '', '300'],
			[day, 'UTR1', 'Total', '300'],
		]) {
			const rows = [HEAD, [day, 'UTR1', 'T1', '100'], ['', '', 'T2', '200'], total];
			const { taken, waiting } = read([...rows, [day, 'UTR2', 'T3', '100'], ['', '', 'T4', '50']]);
			expect(taken).toEqual([]);
			expect(waiting.map((payout) => payout.payoutReference)).toEqual(['UTR1', 'UTR2']);
		}
	});

	it.each([
		['a total', ['', '', 'Total', '100']],
		['a grand total', ['Grand total:', '', '', '100']],
		['a total with its day', [day, '', 'Sub-total', '100']],
		['the heading again', ['DATE', 'UTR', 'Payment ID', ' Amount']],
		['a note', ['Paid by NEFT', '', '', '']],
	])('does not wait for a line that is no payment: %s', (_what, line) => {
		expect(read([HEAD, [day, 'UTR1', 'T1', '100'], line, [day, 'UTR2', 'T2', '100']])).toEqual({
			taken: [
				['UTR1', 'T1'],
				['UTR2', 'T2'],
			],
			problems: [3],
			waiting: [],
		});
	});

	it.each([
		['money that names nothing', ['', '', '', '100']],
		['an amount nobody can read', ['', '', '', 'one hundred']],
		['a buyer called Total', ['Total Fabrics', '', '', '100']],
		['only a charge', ['', '', '', '', '5']],
	])('waits for a line that may be a payment: %s', (_what, line) => {
		expect(read([[...HEAD, 'Fee'], [day, 'UTR1', 'T1', '100'], line])).toEqual({
			taken: [],
			problems: [3],
			waiting: [{ payoutReference: 'UTR1', rows: [3] }],
		});
	});

	it('goes by the payout’s own day where a row has one', () => {
		const paid = ['Settlement date', 'UTR', 'Payment ID', 'Amount'];
		const rows = (other: string[]) => [
			paid,
			[day, 'UTR1', 'T1', '100'],
			['25/11/2026', 'UTR2', 'T2', '100'],
			other,
		];
		// Of the 24th: in UTR1, though it stands under UTR2. Of another day: in neither.
		expect(read(rows([day, '', 'T3', '100'])).waiting).toEqual([{ payoutReference: 'UTR1', rows: [4] }]);
		expect(read(rows(['26/11/2026', '', 'T3', '100'])).waiting).toEqual([]);
		expect(read(rows([day, '', 'Total', '200'])).waiting).toEqual([]);
		expect(read(rows(['', '', 'T3', '100'])).waiting).toEqual([{ payoutReference: 'UTR2', rows: [4] }]);
	});
});
