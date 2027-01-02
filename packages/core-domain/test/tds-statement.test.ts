import { describe, expect, it } from 'vitest';

import {
	matchTdsStatement,
	read26asText,
	readAisCsv,
	readTdsStatement,
	sameParty,
	statementDay,
	type TdsStatementRow,
} from '../src/ledger/tds-statement';

import { TDS_DUE_DATES } from '../src/templates/starter-packs';
import { tdsReturnPeriod } from '../src/ledger/tds-due-rules';

import type { TdsReceivable } from '@saha-textile/contracts';

/** The return period a day falls in, by the TDS due-date rules as shipped (RS-TDS-DUE): its last month. */
const periodOf = (day: string) => tdsReturnPeriod(TDS_DUE_DATES.entries, day.slice(0, 7))?.to ?? null;

/**
 * Brief 26 revision 10, H7: Form 26AS (TRACES' text export, laid out as TRACES' own e-tutorial shows it) and the AIS
 * (the portal's CSV) tick "In 26AS" on the TDS customers deducted from us.
 */

const FORM_26AS = [
	'^Annual Tax Statement^',
	'',
	'File Creation Date^Permanent Account Number (PAN)^Current Status of PAN^Financial Year^Assessment Year^Name of Assessee^Address Line 1',
	'15-01-2027^DBYPS6736R^ACTIVE^2026-2027^2027-2028^K R MARKETING^Barasat',
	'',
	'^PART-I - Details of Tax Deducted at Source^',
	'Sr. No.^Name of Deductor^TAN of Deductor^^^^^Total Amount Paid / Credited(Rs.)^Total Tax Deducted(Rs.)^Total TDS Deposited(Rs.)',
	'1^BHARAT WEAVES PRIVATE LIMITED^CALB12345C^^^^^60000.00^60.00^60.00^',
	'^Sr. No.^Section^Transaction Date^Status of Booking^Date of Booking^Remarks^Amount Paid / Credited(Rs.)^Tax Deducted(Rs.)^TDS Deposited(Rs.)',
	'^1^194Q^12-Nov-2026^F^28-Jan-2027^-^50000.00^50.00^50.00^',
	'^2^194Q^31-Dec-2026^U^-^-^10000.00^10.00^10.00^',
	'^3^194Q^not a day^F^-^-^1.00^1.00^1.00^',
	'2^STUDIO TANT^CALS54321D^^^^^12000.00^120.00^120.00^',
	'^Sr. No.^Section^Transaction Date^Status of Booking^Date of Booking^Remarks^Amount Paid / Credited(Rs.)^Tax Deducted(Rs.)^TDS Deposited(Rs.)',
	'^1^194C^05-Oct-2026^F^24-Jan-2027^-^12000.00^120.00^120.00^',
	'',
	'^PART-II - Details of Tax Deducted at Source for 15G / 15H^',
	'Sr. No.^Name of Deductor^TAN of Deductor^^^^Total Amount Paid / Credited(Rs.)^Total Tax Deducted(Rs.)^Total TDS Deposited(Rs.)',
	'1^SOMEONE ELSE^CALX11111X^^^^^5000.00^5.00^5.00^',
	'^1^194A^05-Oct-2026^F^24-Jan-2027^-^5000.00^5.00^5.00^',
].join('\n');

const receivable = (id: string, over: Partial<TdsReceivable> = {}): TdsReceivable =>
	({
		id,
		date: '2026-11-12',
		businessId: 'biz_1',
		partyName: 'Bharat Weaves Pvt Ltd',
		section: '194Q',
		amountINR: 50,
		receiptId: 'rc_1',
		receiptNumber: 'RC/26-27/000004',
		in26as: false,
		in26asOn: null,
		reversed: false,
		createdAt: '2026-11-12T06:00:00.000Z',
		createdBy: null,
		...over,
	}) as TdsReceivable;

describe('reading Form 26AS as TRACES exports it', () => {
	it('reads Part I’s deductors and their transactions, and nothing of the other parts', () => {
		const read = read26asText(FORM_26AS);
		expect(read?.unread).toEqual([
			{
				deductor: 'BHARAT WEAVES PRIVATE LIMITED',
				tan: 'CALB12345C',
				section: '194Q',
				status: 'F',
				date: null,
				taxINR: 1,
				line: 12,
			},
		]);
		expect(read?.rows).toEqual([
			{
				deductor: 'BHARAT WEAVES PRIVATE LIMITED',
				tan: 'CALB12345C',
				section: '194Q',
				date: '2026-11-12',
				status: 'F',
				amountPaidINR: 50_000,
				taxINR: 50,
			},
			{
				deductor: 'BHARAT WEAVES PRIVATE LIMITED',
				tan: 'CALB12345C',
				section: '194Q',
				date: '2026-12-31',
				status: 'U',
				amountPaidINR: 10_000,
				taxINR: 10,
			},
			{
				deductor: 'STUDIO TANT',
				tan: 'CALS54321D',
				section: '194C',
				date: '2026-10-05',
				status: 'F',
				amountPaidINR: 12_000,
				taxINR: 120,
			},
		]);
	});

	it('is no 26AS without its Part I, and keeps a deductor with no TAN or status', () => {
		expect(read26asText('just some text')).toBeNull();
		// A deductor line cut short, and a transaction line too short to read, read as far as they go.
		expect(read26asText(['^PART-I - Details^', '1^Roy Boutique', '^1^194Q'].join('\n'))).toEqual({
			rows: [],
			unread: [
				{
					deductor: 'Roy Boutique',
					tan: null,
					section: '194Q',
					status: null,
					date: null,
					taxINR: null,
					line: 3,
				},
			],
		});
		expect(
			read26asText(['^PART-I - Details^', '1^Roy Boutique^^', '^1^^01-Jan-2027^^^^1000^1^1^'].join('\r\n'))?.rows,
		).toEqual([
			{
				deductor: 'Roy Boutique',
				tan: null,
				section: '',
				date: '2027-01-01',
				status: null,
				amountPaidINR: 1_000,
				taxINR: 1,
			},
		]);
	});
});

describe('reading the AIS as a CSV', () => {
	it('finds the heading by its amount and TDS columns, takes a source’s rows under it, and reads "NAME (TAN)"', () => {
		const csv = [
			'Annual Information Statement,,,,,,',
			'Information Code,Information Source,Quarter,Date of Payment/Credit,Amount Paid/Credited,TDS Deducted,Status',
			'TDS-194Q,"BHARAT WEAVES PRIVATE LIMITED (CALB12345C)",,,,,',
			',,Q3 (Oct-Dec),12/11/2026,"50,000.00",50.00,Active',
			',,Q3 (Oct-Dec),31-12-2026,"10,000.00",10.00,',
			'TDS-194C,STUDIO TANT,Q3 (Oct-Dec),2026-10-05,12000,120,',
			',,,,not money,1,',
			',,,06/10/2026,not money,1,Active',
			',,,Date of Payment/Credit,Amount Paid/Credited,TDS Deducted,Status',
			// A row with a code only, cut short.
			'TDS-194J',
			'',
		].join('\n');
		const read = readAisCsv(csv);
		// Named by its line; a source's own line, a total and a heading repeated list no deduction.
		expect(read?.unread).toEqual([
			{
				deductor: 'STUDIO TANT',
				tan: null,
				section: '194C',
				status: 'ACTIVE',
				date: '2026-10-06',
				taxINR: 1,
				line: 8,
			},
		]);
		expect(read?.rows).toEqual([
			{
				deductor: 'BHARAT WEAVES PRIVATE LIMITED',
				tan: 'CALB12345C',
				section: '194Q',
				date: '2026-11-12',
				status: 'ACTIVE',
				amountPaidINR: 50_000,
				taxINR: 50,
			},
			{
				deductor: 'BHARAT WEAVES PRIVATE LIMITED',
				tan: 'CALB12345C',
				section: '194Q',
				date: '2026-12-31',
				status: null,
				amountPaidINR: 10_000,
				taxINR: 10,
			},
			{
				deductor: 'STUDIO TANT',
				tan: null,
				section: '194C',
				date: '2026-10-05',
				status: null,
				amountPaidINR: 12_000,
				taxINR: 120,
			},
		]);
	});

	it('takes a TAN column, quotes inside quotes, and a last line with no line end', () => {
		const csv =
			'Name of Deductor,TAN,Section,Transaction Date,Amount Paid,Tax Deducted\r\n"Roy ""Boutique""",CALR22222R,u/s 194Q,01-Jan-2027,1000,1';
		expect(readAisCsv(csv)?.rows).toEqual([
			{
				deductor: 'Roy "Boutique"',
				tan: 'CALR22222R',
				section: '194Q',
				date: '2027-01-01',
				status: null,
				amountPaidINR: 1_000,
				taxINR: 1,
			},
		]);
		expect(readAisCsv('Name,Section\nRoy,194Q')).toBeNull();
	});

	it('tells the two apart, and says when it is neither', () => {
		expect(readTdsStatement(FORM_26AS)).toMatchObject({ format: '26as' });
		expect(readTdsStatement('Deductor,Date,Amount Paid,TDS Deducted\nRoy,01-01-2027,1000,1')).toMatchObject({
			format: 'ais',
			rows: [{ deductor: 'Roy', taxINR: 1 }],
		});
		expect(readTdsStatement('hello')).toBe('tds_statement_unreadable');
	});
});

describe('the days and parties statements write', () => {
	it('reads a day in each way they write it, and nothing that isn’t one', () => {
		expect(['30-Dec-2022', '5 September 2026', '05/09/2026', '5.9.2026', '2026-09-05'].map(statementDay)).toEqual([
			'2022-12-30',
			'2026-09-05',
			'2026-09-05',
			'2026-09-05',
			'2026-09-05',
		]);
		expect(['31-Feb-2026', '13/13/2026', '2026-02-30', 'Q3', ''].map(statementDay)).toEqual([
			null,
			null,
			null,
			null,
			null,
		]);
	});

	it('takes the same party whatever its "Pvt Ltd" or "M/s", or all of one name inside the other', () => {
		expect(sameParty('Bharat Weaves Pvt Ltd', 'BHARAT WEAVES PRIVATE LIMITED')).toBe(true);
		expect(sameParty('M/s Studio Tant', 'STUDIO TANT & CO')).toBe(true);
		expect(sameParty('Roy Boutique', 'Roy Boutique Exports')).toBe(true);
		expect(sameParty('Roy Boutique Exports', 'ROY BOUTIQUE')).toBe(true);
		expect(sameParty('Roy Boutique', 'Ganguly Stores')).toBe(false);
		expect(sameParty('Pvt Ltd', 'Roy')).toBe(false);
	});
});

describe('matching a statement to what customers deducted', () => {
	const row = (over: Partial<TdsStatementRow> = {}): TdsStatementRow => ({
		deductor: 'BHARAT WEAVES PRIVATE LIMITED',
		tan: 'CALB12345C',
		section: '194Q',
		date: '2026-11-20',
		status: 'F',
		amountPaidINR: 50_000,
		taxINR: 50,
		...over,
	});

	it('ticks a deduction of the same quarter, party, section and tax within ₹1, once each way', () => {
		const ours = [receivable('tr_1'), receivable('tr_2', { date: '2026-12-01' })];
		const result = matchTdsStatement(
			ours,
			[row({ taxINR: 50.6 }), row({ date: '2026-10-01' }), row({ date: '2026-12-31' })],
			periodOf,
		);
		expect(result.ticked.map((t) => t.receivableId)).toEqual(['tr_1', 'tr_2']);
		expect(result.missed.map((m) => m.reason)).toEqual(['not_ours']);
	});

	it('says a row is already ticked, lists rows 26AS hasn’t booked, and never one reversed or of another kind', () => {
		const ours = [
			receivable('tr_done', { in26as: true }),
			receivable('tr_reversed', { reversed: true, date: '2026-12-05' }),
			receivable('tr_other', { date: '2026-12-06', section: '194C' }),
		];
		const result = matchTdsStatement(
			ours,
			[
				row(),
				row({ status: 'U' }),
				row({ date: '2026-12-05' }),
				row({ date: '2026-12-06' }),
				row({ deductor: 'Someone else', date: '2026-12-06', section: '194C' }),
			],
			periodOf,
		);
		expect(result.ticked).toEqual([]);
		expect(result.missed.map((m) => m.reason)).toEqual([
			'already_ticked',
			'not_final',
			'not_ours',
			'not_ours',
			'not_ours',
		]);
	});

	it('takes any section under the 2025 Act’s section 393, or a row with none, and a provisional booking', () => {
		const result = matchTdsStatement(
			[receivable('tr_1'), receivable('tr_2'), receivable('tr_3', { section: '' })],
			[row({ section: '393(1)' }), row({ section: '', status: 'P' }), row({ section: '194C', status: null })],
			periodOf,
		);
		expect(result.ticked.map((t) => t.receivableId)).toEqual(['tr_1', 'tr_2', 'tr_3']);
	});

	it('matches a receipt booked as 393 to any name a statement gives its section, and one booked before to 393', () => {
		const ours = ['194Q', '393(1)', '1031', 'TDS-1031', ''].map((section) => row({ section }));
		const booked = ours.map((_, at) => receivable(`tr_${at}`, { section: '393', key: 'purchase_of_goods' }));
		expect(matchTdsStatement(booked, ours, periodOf).ticked).toHaveLength(5);
		const before = ours.slice(0, 4).map((_, at) => receivable(`tr_${at}`, { section: '194Q' }));
		expect(matchTdsStatement(before, ours.slice(0, 4), periodOf).ticked).toHaveLength(4);
	});

	it('takes a 2025 Act payment code (1001–1099) as section 393 too, bare or as the AIS writes it, and nothing else of four digits', () => {
		const ours = ['tr_1', 'tr_2', 'tr_3', 'tr_4'].map((id) => receivable(id, { section: '194J' }));
		const result = matchTdsStatement(
			ours,
			[
				row({ section: '1023' }),
				row({ section: 'TDS-1099' }),
				row({ section: '1001' }),
				row({ section: '1000' }),
				row({ section: '1100' }),
				row({ section: '10234' }),
			],
			periodOf,
		);
		expect(result.ticked.map((t) => t.receivableId)).toEqual(['tr_1', 'tr_2', 'tr_3']);
		expect(result.missed.map((m) => m.reason)).toEqual(['not_ours', 'not_ours', 'not_ours']);
		// Either side: a deduction we recorded under a payment code matches the old section on the statement.
		expect(matchTdsStatement([receivable('tr_new', { section: '1023' })], [row()], periodOf).ticked).toHaveLength(
			1,
		);
	});

	it('counts January to March in the financial year’s last quarter', () => {
		const result = matchTdsStatement(
			[receivable('tr_jan', { date: '2027-01-10' })],
			[row({ date: '2027-03-31' }), row({ date: '2027-04-01' })],
			periodOf,
		);
		expect(result.ticked.map((t) => t.receivableId)).toEqual(['tr_jan']);
		expect(result.missed.map((m) => m.reason)).toEqual(['not_ours']);
	});
});
