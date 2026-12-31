import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { SETTLEMENT_KEYS, SettlementsGateway } from '@core/accounts/settlements.gateway';
import { runtimeConfig } from '@core/config/runtime-config';

import { PAYOUT_FIELDS, guessPayoutColumns, payoutRows, type PayoutColumns } from './payout-columns';

/** A gateway's payout file as CCAvenue lays it out, under a one-cell title line. */
const CCAVENUE_HEADING = ['Settlement Date', 'UTR No', 'Tracking ID', 'Order No', 'Txn Amount', 'TDR', 'GST'];
/** A courier's COD remittance as Shiprocket lays it out: no GST column. */
const SHIPROCKET_HEADING = ['Remittance ID', 'Remittance Date', 'AWB', 'Order ID', 'COD Amount', 'Charges'];

const NO_COLUMNS: PayoutColumns = {
	payoutReference: null,
	date: null,
	reference: null,
	gross: null,
	charges: null,
	gst: null,
	salesDate: null,
	keptBack: null,
	terminalId: null,
	cardType: null,
	refund: null,
	rowType: null,
};

describe('guessing a payout file’s columns', () => {
	it('names every field the reader fills, in order', () => {
		expect([...PAYOUT_FIELDS]).toEqual([
			'payoutReference',
			'date',
			'reference',
			'gross',
			'charges',
			'gst',
			'salesDate',
			'keptBack',
			'terminalId',
			'cardType',
			'refund',
			'rowType',
		]);
	});

	it('finds CCAvenue’s heading under its title line and reads each field from its own column', () => {
		const rows = [['CCAvenue settlement report', '', ' '], CCAVENUE_HEADING, ['24/11/2026', 'UTR1', 'T1']];
		expect(guessPayoutColumns(rows)).toEqual({
			headingAt: 1,
			columns: {
				payoutReference: 1,
				date: 0,
				reference: 2,
				gross: 4,
				charges: 5,
				gst: 6,
				salesDate: null,
				keptBack: null,
				terminalId: null,
				cardType: null,
				refund: null,
				rowType: null,
			},
		});
	});

	it('reads Shiprocket’s remittance headings and leaves GST empty when the file has none', () => {
		expect(guessPayoutColumns([SHIPROCKET_HEADING])).toEqual({
			headingAt: 0,
			columns: {
				payoutReference: 0,
				date: 1,
				reference: 2,
				gross: 4,
				charges: 5,
				gst: null,
				salesDate: null,
				keptBack: null,
				terminalId: null,
				cardType: null,
				refund: null,
				rowType: null,
			},
		});
	});

	it('takes each column once: a “Tax amount” column is GST, so the money comes from the next amount', () => {
		expect(guessPayoutColumns([['UTR', 'Date', 'Reference', 'Tax amount', 'Amount']]).columns).toEqual({
			payoutReference: 0,
			date: 1,
			reference: 2,
			gst: 3,
			charges: null,
			gross: 4,
			salesDate: null,
			keptBack: null,
			terminalId: null,
			cardType: null,
			refund: null,
			rowType: null,
		});
		expect(guessPayoutColumns([['UTR', 'Date', 'Reference', 'Tax amount']]).columns.gross).toBeNull();
	});

	it('reads other names gateways and couriers use', () => {
		expect(
			guessPayoutColumns([['Payout ID', 'Payout Date', 'Payment ID', 'Processing fee', 'Service tax', 'Gross']])
				.columns,
		).toEqual({
			payoutReference: 0,
			date: 1,
			reference: 2,
			charges: 3,
			gst: 4,
			gross: 5,
			salesDate: null,
			keptBack: null,
			terminalId: null,
			cardType: null,
			refund: null,
			rowType: null,
		});
		expect(
			guessPayoutColumns([['Settlement Ref', 'Settled Date', 'Transaction ID', 'Commission', 'Txn Amount']])
				.columns,
		).toEqual({
			payoutReference: 0,
			date: 1,
			reference: 2,
			charges: 3,
			gst: null,
			gross: 4,
			salesDate: null,
			keptBack: null,
			terminalId: null,
			cardType: null,
			refund: null,
			rowType: null,
		});
	});

	it('starts at the first row when no row has three cells, and finds nothing in an empty file', () => {
		expect(
			guessPayoutColumns([
				['UTR', 'Date'],
				['  ', 'x', ''],
			]),
		).toEqual({
			headingAt: 0,
			columns: { ...NO_COLUMNS, payoutReference: 0, date: 1 },
		});
		expect(guessPayoutColumns([])).toEqual({ headingAt: 0, columns: NO_COLUMNS });
	});
});

describe('reading a payout file’s rows', () => {
	const ccavenue: PayoutColumns = {
		payoutReference: 1,
		date: 0,
		reference: 2,
		gross: 4,
		charges: 5,
		gst: 6,
		salesDate: null,
		keptBack: null,
		terminalId: null,
		cardType: null,
		refund: null,
		rowType: null,
	};

	it('reads each row after the heading in paise, skipping blank rows', () => {
		const rows = [
			['CCAvenue settlement report', '', ''],
			CCAVENUE_HEADING,
			[' 24/11/2026 ', ' UTR1 ', 'T1', 'SO-1', '1,180.00', '(23.60)', '4.25'],
			['', '  '],
			[],
			['25/11/2026', 'UTR2', 'T2', 'SO-2', '₹ 500', '-10', '1.80'],
		];
		expect(payoutRows(rows, 1, ccavenue, 'DD/MM/YYYY')).toEqual({
			rows: [
				{
					payoutReference: 'UTR1',
					date: '2026-11-24',
					reference: 'T1',
					grossPaise: 118000,
					chargesPaise: 2360,
					gstPaise: 425,
					salesDate: null,
					keptBackPaise: 0,
				},
				{
					payoutReference: 'UTR2',
					date: '2026-11-25',
					reference: 'T2',
					grossPaise: 50000,
					chargesPaise: 1000,
					gstPaise: 180,
					salesDate: null,
					keptBackPaise: 0,
				},
			],
			problems: [],
			waiting: [],
		});
	});

	it('reads a column the file lacks, or a cell a short row lacks, as nothing to pay', () => {
		const shiprocket: PayoutColumns = {
			payoutReference: 0,
			date: 1,
			reference: 2,
			gross: 4,
			charges: 5,
			gst: null,
			salesDate: null,
			keptBack: null,
			terminalId: null,
			cardType: null,
			refund: null,
			rowType: null,
		};
		const rows = [SHIPROCKET_HEADING, ['RM-7', '2026-11-20', 'AWB9', 'SO-9', '2,499.00']];
		expect(payoutRows(rows, 0, shiprocket, 'YYYY-MM-DD')).toEqual({
			rows: [
				{
					payoutReference: 'RM-7',
					date: '2026-11-20',
					reference: 'AWB9',
					grossPaise: 249900,
					chargesPaise: 0,
					gstPaise: 0,
					salesDate: null,
					keptBackPaise: 0,
				},
			],
			problems: [],
			waiting: [],
		});
	});

	it('takes no payout with a row it cannot read, and names each such row', () => {
		const rows = [
			CCAVENUE_HEADING,
			['31/02/2026', 'UTR1', 'T1', 'SO-1', '100', '2', '0.36'],
			['24/11/2026', 'UTR1', 'T2', 'SO-2', 'one hundred', '2', '0.36'],
			['24/11/2026', 'UTR1', 'T3', 'SO-3', '100', '2.005', '0.36'],
			['24/11/2026', 'UTR2', 'T4', 'SO-4', '100', '2', 'n/a'],
			['24/11/2026', 'UTR3', '', 'SO-5', '100', '2', '0.36'],
			['24/11/2026', 'UTR1', 'T6', 'SO-6', '100', '2', '0.36'],
			['25/11/2026', 'UTR4', 'T7', 'SO-7', '100', '2', '0.36'],
		];
		const read = payoutRows(rows, 0, ccavenue, 'DD/MM/YYYY');
		expect(read.problems).toEqual([]);
		expect(read.waiting).toEqual([
			{ payoutReference: 'UTR1', rows: [2, 3, 4] },
			{ payoutReference: 'UTR2', rows: [5] },
			{ payoutReference: 'UTR3', rows: [6] },
		]);
		expect(read.rows).toEqual([
			{
				payoutReference: 'UTR4',
				date: '2026-11-25',
				reference: 'T7',
				grossPaise: 10000,
				chargesPaise: 200,
				gstPaise: 36,
				salesDate: null,
				keptBackPaise: 0,
			},
		]);
	});

	it('leaves out a payment not paid out yet, and holds back every payout of the day one was paid out on', () => {
		const rows = (day: string) => [
			[day, 'UTR', 'Payment ID', 'Amount'],
			['24/11/2026', 'UTR1', 'T1', '100'],
			['24/11/2026', 'UTR2', 'T2', '100'],
			['24/11/2026', 'UTR2', 'T3', '100'],
			['25/11/2026', 'UTR3', 'T4', '100'],
			// Not paid out: no day, or a day no payout of the file has. A day's total names no payment.
			['', '', 'T5', '100'],
			['26/11/2026', '', 'T6', '100'],
			['24/11/2026', '', '', '300'],
			['24/11/2026', '', 'T7', '100'],
		];
		const read = (day: string) => payoutRows(rows(day), 0, guessPayoutColumns(rows(day)).columns, 'DD/MM/YYYY');
		expect(read('Settlement date').problems).toEqual([6, 7, 8, 9]);
		expect(read('Settlement date').waiting).toEqual([
			{ payoutReference: 'UTR1', rows: [9] },
			{ payoutReference: 'UTR2', rows: [9] },
		]);
		expect(read('Settlement date').rows.map((row) => row.payoutReference)).toEqual(['UTR3']);
		// A plain date may be the day of the sale: a payment made that day needn't be paid out yet.
		expect(read('Date').problems).toEqual([6, 7, 8, 9]);
		expect(read('Date').waiting).toEqual([]);
		expect(read('Date').rows).toHaveLength(4);
	});

	it('reads no row at all when no column is chosen, as a row needs its day', () => {
		expect(
			payoutRows(
				[
					['h', 'h', 'h'],
					['a', 'b', 'c'],
				],
				0,
				NO_COLUMNS,
				'DD/MM/YYYY',
			),
		).toEqual({
			rows: [],
			problems: [2],
			waiting: [],
		});
		expect(payoutRows([], 0, NO_COLUMNS, 'DD/MM/YYYY')).toEqual({ rows: [], problems: [], waiting: [] });
	});
});

describe('a card machine’s payout file (revision 6, C2)', () => {
	const HDFC_POS = ['Settlement Date', 'UTR', 'Batch No', 'Txn Date', 'Gross', 'MDR', 'GST'];

	it('finds each batch, its card sales day and the bank’s charges from the machine’s headings', () => {
		expect(guessPayoutColumns([HDFC_POS]).columns).toEqual({
			payoutReference: 1,
			salesDate: 3,
			date: 0,
			reference: 2,
			gst: 6,
			charges: 5,
			gross: 4,
			keptBack: null,
			terminalId: null,
			cardType: null,
			refund: null,
			rowType: null,
		});
	});

	it('reads each batch’s sales day, and names a row whose sales day can’t be read', () => {
		const columns = guessPayoutColumns([HDFC_POS]).columns;
		const read = payoutRows(
			[
				HDFC_POS,
				['12/11/2026', 'UTR441', '0441', '11/11/2026', '18,500.00', '277.50', '49.95'],
				['13/11/2026', 'UTR442', '0442', 'yesterday', '6,200.00', '92.00', '16.56'],
			],
			0,
			columns,
			'DD/MM/YYYY',
		);
		expect(read).toEqual({
			rows: [
				{
					payoutReference: 'UTR441',
					date: '2026-11-12',
					reference: '0441',
					grossPaise: 1_850_000,
					chargesPaise: 27_750,
					gstPaise: 4_995,
					salesDate: '2026-11-11',
					keptBackPaise: 0,
				},
			],
			problems: [],
			waiting: [{ payoutReference: 'UTR442', rows: [3] }],
		});
	});
});

describe('the settlements gateway', () => {
	it('names its query keys after the list it reads', () => {
		const query = {
			kind: 'cod',
			from: '2026-11-01',
			to: '2026-11-30',
			page: 2,
			pageSize: 20,
			show: 'all',
		} as const;
		expect(SETTLEMENT_KEYS.all).toEqual(['settlements']);
		expect(SETTLEMENT_KEYS.list(query)).toEqual(['settlements', 'list', query]);
	});

	it('calls each settlements route', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(SettlementsGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/accounts/settlements`;
		const calls: [() => unknown, string, string][] = [
			[
				() =>
					gateway.list({
						kind: 'gateway',
						from: '2026-11-01',
						to: '2026-11-30',
						page: 1,
						pageSize: 20,
						show: 'differences',
					}),
				'GET',
				'?kind=gateway&from=2026-11-01&to=2026-11-30&page=1&pageSize=20&show=differences',
			],
			[() => gateway.one('st/1'), 'GET', '/st%2F1'],
			[() => gateway.preview({} as never), 'POST', '/preview'],
			[() => gateway.import({} as never), 'POST', ''],
		];
		for (const [call, method, path] of calls) {
			(call() as { subscribe: () => void }).subscribe();
			http.expectOne((req) => req.method === method && req.urlWithParams === api + path).flush({});
		}
		http.verify();
	});
});

describe('a card machine provider’s file with terminal IDs (brief 26 revision 9, F5)', () => {
	it('finds the terminal column and keeps each batch’s terminal ID', () => {
		const heading = ['Settlement Date', 'UTR', 'Batch No', 'Terminal ID', 'Txn Amount', 'MDR', 'GST'];
		const guessed = guessPayoutColumns([heading]);
		expect(guessed.columns.terminalId).toBe(3);
		const rows = [
			heading,
			['2026-12-01', 'PL-1', 'B1', '8812', '9000', '36', '6.48'],
			['2026-12-01', 'PL-1', 'B2', '', '500', '2', '0.36'],
		];
		const read = payoutRows(rows, 0, guessed.columns, 'YYYY-MM-DD');
		expect(read.rows.map((r) => r.terminalId)).toEqual(['8812', undefined]);
	});
});

describe('a card machine file’s card type (brief 26 revision 10, R10-D7)', () => {
	it('finds the card type column and keeps each row’s type, none when the cell is empty', () => {
		const heading = ['Settlement Date', 'UTR', 'Batch No', 'TID', 'Card Type', 'Txn Amount', 'MDR', 'GST'];
		const guessed = guessPayoutColumns([heading]);
		expect(guessed.columns.cardType).toBe(4);
		expect(guessPayoutColumns([['Date', 'UTR', 'Network', 'Amount']]).columns.cardType).toBe(2);
		const rows = [
			heading,
			['2026-12-01', 'PL-1', 'B1', '8812', 'RuPay Debit', '9000', '0', '0'],
			['2026-12-01', 'PL-1', 'B2', '8812', '', '500', '2', '0.36'],
		];
		const read = payoutRows(rows, 0, guessed.columns, 'YYYY-MM-DD');
		expect(read.rows.map((r) => r.cardType)).toEqual(['RuPay Debit', undefined]);
	});
});

describe('refunds a gateway or card machine took out of a payout (F1, 19 Dec 2026)', () => {
	it('finds a Refund taken column and a row type column, never taking a refund’s reference, day or fee for its money', () => {
		const heading = [
			'Settlement Date',
			'UTR',
			'Order No',
			'Txn Type',
			'Txn Amount',
			'Chargeback Refund',
			'TDR',
			'GST',
		];
		expect(guessPayoutColumns([heading]).columns).toMatchObject({ rowType: 3, gross: 4, refund: 5, charges: 6 });
		expect(
			guessPayoutColumns([['UTR', 'Date', 'Refund Reference', 'Refund date', 'Refund fee', 'Refund amount']])
				.columns,
		).toMatchObject({ reference: 2, refund: 5, charges: 4 });
		expect(guessPayoutColumns([['UTR', 'Date', 'Order No', 'Transaction type', 'Amount']]).columns.rowType).toBe(3);
	});

	it('reads a refund from its own column, a row its type calls a refund, or an amount below nothing', () => {
		const heading = ['Settlement Date', 'UTR', 'Order No', 'Txn Type', 'Txn Amount', 'Refund', 'TDR', 'GST'];
		const columns = guessPayoutColumns([heading]).columns;
		const read = payoutRows(
			[
				heading,
				['18/12/2026', 'AX1', 'ST-51', 'Sale', '4,500.00', '', '81.00', '14.58'],
				['18/12/2026', 'AX1', 'ST-44', 'Sale', '', '480.00', '2.80', '0.50'],
				['18/12/2026', 'AX1', 'ST-45', 'REFUND', '300.00', '', '1.00', '0.18'],
				['18/12/2026', 'AX1', 'ST-46', 'Sale', '-200.00', '', '0', '0'],
				['18/12/2026', 'AX2', 'ST-47', 'Sale', '100', 'none', '0', '0'],
			],
			0,
			columns,
			'DD/MM/YYYY',
		);
		expect(read.waiting).toEqual([{ payoutReference: 'AX2', rows: [6] }]);
		expect(read.rows.map((r) => [r.reference, r.grossPaise, r.refundPaise, r.chargesPaise])).toEqual([
			['ST-51', 450_000, undefined, 8_100],
			['ST-44', 0, 48_000, 280],
			['ST-45', 0, 30_000, 100],
			['ST-46', 0, 20_000, 0],
		]);
	});
});

describe('money a payout file doesn’t say plainly (31 Dec 2026)', () => {
	const heading = ['Settlement Date', 'UTR', 'Order No', 'Amount', 'Fee', 'GST', 'Reserve', 'Refund'];
	const read = (rows: string[][], refunds = true, head = heading) =>
		payoutRows([head, ...rows], 0, guessPayoutColumns([head]).columns, 'DD/MM/YYYY', refunds);
	const line = (payout: string, ...money: string[]) => ['18/12/2026', payout, `ST-${payout}`, ...money];

	it('takes no payout with a row in another currency, and reads a file that names none as before', () => {
		const named = ['Settlement Date', 'UTR', 'Order No', 'Txn Currency', 'Amount'];
		const rows = ['INR', 'inr', '₹', 'Rs.', 'Indian Rupees', '356', 'USD', '', 'EUR'].map((currency, at) =>
			line(`P${at}`, currency, '100'),
		);
		const seen = read([...rows, line('P0', 'GBP', '5')], true, named);
		expect(seen.rows.map((row) => row.payoutReference)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5']);
		expect(seen.waiting).toEqual([
			{ payoutReference: 'P6', rows: [8] },
			{ payoutReference: 'P7', rows: [9] },
			{ payoutReference: 'P8', rows: [10] },
			{ payoutReference: 'P0', rows: [11] },
		]);
		expect(read([line('P0', '100', '2', '0.36')]).rows).toHaveLength(1);
	});

	it('never takes a currency column for money, and a sum said in a currency for a currency column', () => {
		const names = ['UTR', 'Date', 'Order No', 'Fee Currency', 'Fee', 'Amount Currency', 'Amount', 'currency_code'];
		expect(guessPayoutColumns([names]).columns).toMatchObject({ charges: 4, gross: 6 });
		const all = [
			['P1', '1/12/2026', 'ST-1', 'INR', '2', 'INR', '100', 'INR'],
			['P2', '1/12/2026', 'ST-2'],
		];
		expect(read(all, true, names).rows.map((row) => row.payoutReference)).toEqual(['P1']);
		// Two currencies in one row: the money may be in either.
		expect(read([['P1', '1/12/2026', 'ST-1', 'INR', '2', 'INR', '100', 'USD']], true, names)).toMatchObject({
			rows: [],
			waiting: [{ payoutReference: 'P1', rows: [2] }],
		});
		const said = ['UTR', 'Date', 'Order No', 'Amount in settlement currency'];
		expect(guessPayoutColumns([said]).columns.gross).toBe(3);
		expect(read([['P1', '1/12/2026', 'ST-1', '100']], true, said).rows).toHaveLength(1);
	});

	it('never counts what a courier took off as money it collected', () => {
		const courier = read([line('RM-1', '500', '50'), line('RM-1', '-200', '0'), line('RM-2', '300', '30')], false);
		expect(courier.rows.map((row) => row.payoutReference)).toEqual(['RM-2']);
		expect(courier.waiting).toEqual([{ payoutReference: 'RM-1', rows: [3] }]);
		// A gateway's minus is a refund it took out, as before.
		expect(read([line('AX1', '500', '5'), line('AX1', '-200', '0')]).rows.map((row) => row.refundPaise)).toEqual([
			undefined,
			20_000,
		]);
	});

	it('reads a charge with or without a minus, and takes no payout in which one is given back', () => {
		for (const [taken, given] of [
			['-2', '2'],
			['2', '(2)'],
		] as const)
			for (const column of [1, 2, 3]) {
				const money = (value: string) => ['100', '', '', ''].map((cell, at) => (at === column ? value : cell));
				const seen = read([
					line('P1', ...money(taken)),
					line('P2', ...money(taken)),
					line('P3', ...money(taken)),
					line('P3', ...money(given)),
				]);
				expect(seen.waiting).toEqual([{ payoutReference: 'P3', rows: [5] }]);
				expect(seen.rows.map((row) => row.chargesPaise + row.gstPaise + row.keptBackPaise)).toEqual([200, 200]);
			}
		// A refund given back stands against the other refunds.
		const refunds = read([
			line('P1', '', '', '', '', '50'),
			line('P2', '', '', '', '', '50'),
			line('P3', '', '', '', '', '-50'),
		]);
		expect([refunds.rows.length, refunds.waiting]).toEqual([2, [{ payoutReference: 'P3', rows: [4] }]]);
	});

	it('goes by the payments’ charges, not by the more numerous refunds’, and takes neither when they are even', () => {
		const seen = read([
			line('P1', '100', '-2'),
			line('P2', '100', '0'),
			line('P2', '-40', '1'),
			line('P3', '100', '0'),
			line('P3', '-40', '1'),
		]);
		expect(seen.rows.map((row) => row.payoutReference)).toEqual(['P1']);
		expect(seen.waiting).toEqual([
			{ payoutReference: 'P2', rows: [4] },
			{ payoutReference: 'P3', rows: [6] },
		]);
		const even = read([line('P1', '100', '-2'), line('P2', '100', '2'), line('P3', '100', '0')]);
		expect(even.rows.map((row) => row.payoutReference)).toEqual(['P3']);
		expect(even.waiting).toHaveLength(2);
	});
});
