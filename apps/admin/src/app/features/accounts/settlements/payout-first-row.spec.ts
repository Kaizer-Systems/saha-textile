import { describe, expect, it } from 'vitest';

import { guessPayoutColumns, payoutRows } from './payout-columns';

import type { StatementDateFormat } from '@saha-textile/contracts';

/**
 * A payout file that names a payout only on its first row (31 Dec 2026), as one saved from a sheet whose payout cells
 * were joined: the rows under it belong to the payout, or are not paid out yet, and nothing in the file tells which. Where
 * the file's first payment has no name, the names may stand on the last rows as well.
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

	/** One payment of the 24th; without a payout it is part of the one beside it, or not paid out yet. */
	const paid = (payout: string, payment: string) => [day, payout, payment, '100'];

	it('waits by itself: the payouts with nothing under them are taken', () => {
		const first = [paid('UTR1', 'T1'), paid('UTR2', 'T2'), paid('', 'T3'), paid('UTR3', 'T4')];
		const seen = {
			taken: [
				['UTR1', 'T1'],
				['UTR3', 'T4'],
			],
			problems: [4],
			waiting: [{ payoutReference: 'UTR2', rows: [4] }],
		};
		expect(read([HEAD, ...first])).toEqual(seen);
		// No line that is no payment stands for the file's first one.
		expect(read([HEAD, ['Paid by NEFT', '', '', ''], ...first]).taken).toEqual(seen.taken);
		expect(read([HEAD, ['', '', 'Total', '400'], ...first]).taken).toEqual(seen.taken);
	});

	describe('or only on its last row', () => {
		it.each(FILES)('is never booked as that one row: $provider', ({ head, first: last, next, refunds }) => {
			const reference = last[guessPayoutColumns([head]).columns.payoutReference!]!;
			expect(read([head, next, next, last], 'DD/MM/YYYY', refunds)).toEqual({
				taken: [],
				problems: [2, 3],
				waiting: [{ payoutReference: reference, rows: [2, 3] }],
			});
		});

		it('waits with the payouts beside a payment without a name, above it and below it, and with no other', () => {
			expect(
				read([
					HEAD,
					paid('', 'T0'),
					paid('UTR1', 'T1'),
					paid('UTR2', 'T2'),
					paid('', 'T3'),
					paid('', 'T4'),
					paid('UTR3', 'T5'),
					paid('UTR4', 'T6'),
				]),
			).toEqual({
				taken: [['UTR4', 'T6']],
				problems: [2, 5, 6],
				waiting: [
					{ payoutReference: 'UTR1', rows: [2] },
					{ payoutReference: 'UTR2', rows: [5, 6] },
					{ payoutReference: 'UTR3', rows: [5, 6] },
				],
			});
		});

		it('is told from a file that names it on every row and begins with one not paid out yet', () => {
			const rows = [HEAD, paid('', 'T0'), paid('UTR1', 'T1'), paid('UTR1', 'T2'), paid('', 'T3')];
			expect(read(rows)).toEqual({
				taken: [
					['UTR1', 'T1'],
					['UTR1', 'T2'],
				],
				problems: [2, 5],
				waiting: [],
			});
		});

		it('may be a total line: what stands above that is no part of the next payout', () => {
			const total = [day, 'UTR1', 'Total', '200'];
			expect(read([HEAD, paid('', 'T1'), paid('', 'T2'), total, paid('UTR2', 'T3')])).toEqual({
				taken: [['UTR2', 'T3']],
				problems: [2, 3, 4],
				waiting: [{ payoutReference: 'UTR1', rows: [2, 3, 4] }],
			});
			// Its own row above, and one that names nothing between them: each row is named once.
			const rows = [paid('', 'T0'), paid('UTR1', 'T1'), paid('', 'T2'), total, paid('UTR2', 'T3')];
			expect(read([HEAD, ...rows]).waiting).toEqual([{ payoutReference: 'UTR1', rows: [2, 4, 5] }]);
		});

		it('goes by the payout’s own day where a row has one', () => {
			const head = ['Settlement date', ...HEAD.slice(1)];
			const next = ['25/11/2026', 'UTR2', 'T3', '100'];
			expect(read([head, paid('', 'T1'), next, paid('UTR1', 'T2')])).toEqual({
				taken: [['UTR2', 'T3']],
				problems: [2],
				waiting: [{ payoutReference: 'UTR1', rows: [2] }],
			});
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

/** A line that adds up the others is no payment, also where it carries the payout's reference (31 Dec 2026). */
describe('a total line that names its payout', () => {
	const day = '24/11/2026';
	const HEAD = ['Settlement Date', 'UTR', 'Payment ID', 'Txn type', 'Amount', 'Fee', 'GST'];
	const read = (...rows: string[][]) => {
		const {
			rows: taken,
			problems,
			waiting,
		} = payoutRows([HEAD, ...rows], 0, guessPayoutColumns([HEAD]).columns, 'DD/MM/YYYY');
		const net = taken.reduce((sum, row) => sum + row.grossPaise - (row.refundPaise ?? 0), 0);
		return { taken: taken.map((row) => row.reference), net, problems, waiting };
	};
	const first = [day, 'UTR1', 'T1', '', '100', '2', '0.36'];
	const second = [day, 'UTR1', 'T2', '', '200', '4', '0.72'];

	it.each([
		['in the payment’s column', [day, 'UTR1', 'Total', '', '300', '6', '1.08']],
		['called a sub-total', [day, 'UTR1', 'UTR1 Sub-total', '', '300', '', '']],
		['in another column', [day, 'UTR1', '', 'TOTAL', '300', '', '']],
		['with its charges alone', ['', 'UTR1', 'Total', '', '', '6', '1.08']],
		['with its charges as a minus', ['', 'UTR1', 'Total', '', '300', '-6', '(1.08)']],
	])('is left out and named, and its payout is taken as its rows say: %s', (_where, total) => {
		expect(read(first, second, total)).toEqual({ taken: ['T1', 'T2'], net: 30_000, problems: [4], waiting: [] });
	});

	it.each([
		['its amount', [day, 'UTR1', 'Total', '', '450', '6', '1.08']],
		['its charges', [day, 'UTR1', 'Total', '', '300', '9', '1.08']],
		['an amount nobody can read', [day, 'UTR1', 'Total', '', 'three hundred', '6', '1.08']],
	])('makes its payout wait when it says another sum than the rows above it: %s', (_what, total) => {
		const other = [day, 'UTR2', 'T3', '', '50', '1', '0.18'];
		expect(read(first, second, total, other)).toEqual({
			taken: ['T3'],
			net: 5_000,
			problems: [4],
			waiting: [{ payoutReference: 'UTR1', rows: [4] }],
		});
	});

	it('counts the rows above it alone, whatever total stands between them', () => {
		const seen = read(first, [day, 'UTR1', 'Sub-total', '', '100'], second, [day, 'UTR1', 'Total', '', '300']);
		expect(seen).toEqual({ taken: ['T1', 'T2'], net: 30_000, problems: [3, 5], waiting: [] });
	});

	it('may have the refunds of its payout taken off, or not', () => {
		const refund = [day, 'UTR1', 'T3', 'Refund', '40'];
		for (const sum of ['340', '260'])
			expect(read(first, second, refund, [day, 'UTR1', 'Total', '', sum])).toEqual({
				taken: ['T1', 'T2', 'T3'],
				net: 26_000,
				problems: [5],
				waiting: [],
			});
	});

	it('makes its payout wait when it stands above all its rows: nothing it adds up has been read', () => {
		expect(read([day, 'UTR1', 'Total', '', '300'], first, second)).toEqual({
			taken: [],
			net: 0,
			problems: [2],
			waiting: [{ payoutReference: 'UTR1', rows: [2] }],
		});
	});

	it('is not held against a payout whose own row can’t be read, beyond that row', () => {
		const unread = [day, 'UTR1', 'T2', '', 'two hundred'];
		expect(read(first, unread, [day, 'UTR1', 'Total', '', '300']).waiting).toEqual([
			{ payoutReference: 'UTR1', rows: [3, 4] },
		]);
	});

	it('takes neither a total of the whole file nor the heading said again for a payout', () => {
		expect(read(first, second, ['', 'Grand total', '', '', '300'], HEAD)).toEqual({
			taken: ['T1', 'T2'],
			net: 30_000,
			problems: [4, 5],
			waiting: [],
		});
	});
});
