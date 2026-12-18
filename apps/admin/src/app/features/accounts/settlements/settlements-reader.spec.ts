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
			[' 24/11/2026 ', ' UTR1 ', 'T1', 'SO-1', '1,180.00', '(23.60)', '-4.25'],
			['', '  '],
			[],
			['25/11/2026', 'UTR2', 'T2', 'SO-2', '₹ 500', '10', '1.80'],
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
		});
	});

	it('names by its line number every row it cannot read', () => {
		const good = ['24/11/2026', 'UTR1', 'T1', 'SO-1', '100', '2', '0.36'];
		const rows = [
			CCAVENUE_HEADING,
			['31/02/2026', 'UTR1', 'T1', 'SO-1', '100', '2', '0.36'],
			['24/11/2026', 'UTR1', 'T1', 'SO-1', 'one hundred', '2', '0.36'],
			['24/11/2026', 'UTR1', 'T1', 'SO-1', '100', '2.005', '0.36'],
			['24/11/2026', 'UTR1', 'T1', 'SO-1', '100', '2', 'n/a'],
			['24/11/2026', ' ', 'T1', 'SO-1', '100', '2', '0.36'],
			['24/11/2026', 'UTR1', '', 'SO-1', '100', '2', '0.36'],
			good,
		];
		const read = payoutRows(rows, 0, ccavenue, 'DD/MM/YYYY');
		expect(read.problems).toEqual([2, 3, 4, 5, 6, 7]);
		expect(read.rows).toEqual([
			{
				payoutReference: 'UTR1',
				date: '2026-11-24',
				reference: 'T1',
				grossPaise: 10000,
				chargesPaise: 200,
				gstPaise: 36,
				salesDate: null,
				keptBackPaise: 0,
			},
		]);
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
		});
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
			problems: [3],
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
				['18/12/2026', 'AX1', 'ST-47', 'Sale', '100', 'none', '0', '0'],
			],
			0,
			columns,
			'DD/MM/YYYY',
		);
		expect(read.problems).toEqual([6]);
		expect(read.rows.map((r) => [r.reference, r.grossPaise, r.refundPaise, r.chargesPaise])).toEqual([
			['ST-51', 450_000, undefined, 8_100],
			['ST-44', 0, 48_000, 280],
			['ST-45', 0, 30_000, 100],
			['ST-46', 0, 20_000, 0],
		]);
		// A courier's file takes no refunds: an amount below nothing reads as the amount, as before.
		const courier = payoutRows(
			[heading, ['18/12/2026', 'AX1', 'ST-46', 'Refund', '-200.00', '50', '0', '0']],
			0,
			columns,
			'DD/MM/YYYY',
			false,
		);
		expect(courier.rows.map((r) => [r.grossPaise, r.refundPaise])).toEqual([[20_000, undefined]]);
	});
});
