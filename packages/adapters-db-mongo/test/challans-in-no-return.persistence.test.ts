import { describe, expect, it } from 'vitest';

import { reportChallansInNoReturn } from '../src/migrations/challans-in-no-return';
import { GstReturnDraftModel } from '../src/models/bank.model';
import { GstRegistrationModel } from '../src/models/company.model';
import { IssuedNumberModel } from '../src/models/issued-number.model';
import { GstReturnModel } from '../src/models/ledger.model';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, ownDatabase, put } from './own-database';
import { registrationRow } from './row-fixtures';

/**
 * Release step 0148: a parcel's challan keyed after its month's GSTR-1 was closed is in no table 13. Run on 20 February
 * 2027. January's GSTR-1 of the West Bengal registration was approved here on 10 February at 11:30 in India and filed on
 * the 11th; Maharashtra files by the quarter, October to December outside the app on 13 January:
 *
 *   challan   left     number taken        in January's (or the quarter's) table 13     told
 *   WB 1      29 Jan   29 Jan              yes                                          nothing
 *   WB 2      31 Jan   10 Feb, 13:30       no: its figures were approved before         2027-02
 *   WB 3      29 Jan   12 Feb              no                                           2027-02
 *   WB 4      5 Feb    5 Feb               February is open                             nothing
 *   WB 5      30 Mar 2026, taken 2 Dec 2026: 30 November had passed                     none
 *   MH 1      20 Nov   13 Jan              the day it was filed: taken for in it        nothing
 *   MH 2      20 Nov   14 Jan              no                                           2027-03, the next quarter's
 */
const WB = '19DBYPS6736R1ZZ';
const MH = '27AAKFR1234M1ZY';
const NOW = new Date('2027-02-20T06:00:00.000Z');

const challan = (scope: string, count: number, day: string | null, issuedAt: string, over: Doc = {}): Doc => {
	const number = `DC/${scope === 'reg_mh' ? 'M/' : ''}26-27/${String(count).padStart(6, '0')}`;
	return {
		_id: `deliveryChallan|${scope}|${number}`,
		series: 'deliveryChallan',
		scope,
		year: '2026-27',
		count,
		number,
		day,
		holder: { kind: 'parcelChallan', id: `dc_${scope}_${count}` },
		issuedBy: null,
		issuedAt,
		source: 'issued',
		...over,
	};
};
const filing = (scope: string, month: string, filedOn: string, over: Doc = {}): Doc => ({
	_id: `${scope}:GSTR-1:${month}`,
	gstRegistrationId: scope,
	gstin: scope === 'reg_mh' ? MH : WB,
	returnType: 'GSTR-1',
	month,
	arn: 'AA1901270000011',
	filedOn,
	acknowledgement: null,
	by: null,
	at: `${filedOn}T12:00:00.000Z`,
	months: [],
	...over,
});
const draft = (returnType: string, month: string, approvedAt: string | null): Doc => ({
	_id: `draft_${returnType}_${month}`,
	gstRegistrationId: 'reg_wb',
	gstin: WB,
	returnType,
	month,
	status: approvedAt ? 'filed' : 'prepared',
	summary: [],
	problems: [],
	portal: {},
	preparedBy: null,
	preparedAt: '2027-02-09T06:00:00.000Z',
	approvedAt,
	version: 1,
});
/** The returns as they are kept: the step rewrites none, filed, approved or only prepared. */
const returnsKept = async () => [await allStored(GstReturnModel), await allStored(GstReturnDraftModel)];
const told = async (): Promise<Record<string, unknown>> =>
	Object.fromEntries((await allStored(IssuedNumberModel)).map((row) => [row['number'], row['reportedIn']]));

describe.runIf(hasMongoEnv())('release step 0148: challans in no return', () => {
	ownDatabase('challans_no_return');

	it('tells each challan keyed after its return was closed the one that takes it, once, and leaves the rest', async () => {
		await put(
			GstRegistrationModel,
			registrationRow('reg_wb', WB),
			registrationRow('reg_mh', MH, { terms: [{ from: '2020-04-01', kind: 'regular', scheme: 'qrmp' }] }),
		);
		await put(
			GstReturnModel,
			filing('reg_wb', '2026-03', '2026-04-11'),
			filing('reg_wb', '2027-01', '2027-02-11'),
			filing('reg_wb', '2027-01', '2027-02-18', { _id: 'reg_wb:GSTR-3B:2027-01', returnType: 'GSTR-3B' }),
			filing('reg_mh', '2026-12', '2027-01-13', {
				months: ['2026-10', '2026-11', '2026-12'],
				at: '2027-01-20T06:00:00.000Z',
			}),
		);
		await put(
			GstReturnDraftModel,
			draft('GSTR-1', '2027-01', '2027-02-10T06:00:00.000Z'),
			draft('GSTR-3B', '2027-01', '2027-02-17T06:00:00.000Z'),
			draft('GSTR-1', '2026-03', null),
			// Its table 13 gets two of them: the draft keeps what it was prepared with, and says so when it is opened.
			draft('GSTR-1', '2027-02', null),
		);
		const returns = await returnsKept();
		await put(
			IssuedNumberModel,
			challan('reg_wb', 1, '2027-01-29', '2027-01-29T08:00:00.000Z'),
			challan('reg_wb', 2, '2027-01-31', '2027-02-10T08:00:00.000Z'),
			challan('reg_wb', 3, '2027-01-29', '2027-02-12T08:00:00.000Z'),
			challan('reg_wb', 4, '2027-02-05', '2027-02-05T08:00:00.000Z'),
			challan('reg_wb', 5, '2026-03-30', '2026-12-02T08:00:00.000Z'),
			// Told as it was issued: left alone. Found by step 0039 with no day of its own: left alone.
			challan('reg_wb', 6, '2027-01-29', '2027-02-13T08:00:00.000Z', { reportedIn: '2027-03' }),
			challan('reg_wb', 7, null, '2027-01-29', { source: 'found' }),
			// Another series of the same GSTIN is not this step's.
			challan('reg_wb', 8, '2027-01-29', '2027-02-12T08:00:00.000Z', { series: 'creditNote' }),
			challan('reg_mh', 1, '2026-11-20', '2027-01-13T08:00:00.000Z'),
			challan('reg_mh', 2, '2026-11-20', '2027-01-14T08:00:00.000Z'),
		);

		expect(await reportChallansInNoReturn(NOW)).toBe(
			'3 delivery challans entered after the GSTR-1 of the month was closed, now in table 13 of a later one: ' +
				'DC/26-27/000002 (2027-01-31) in 2027-02, DC/26-27/000003 (2027-01-29) in 2027-02, ' +
				'DC/M/26-27/000002 (2026-11-20) in 2027-03. ' +
				'FOR THE ACCOUNTANT: 1 delivery challan no GSTR-1 takes any more, for the last day for a paper entered ' +
				'late has passed: DC/26-27/000005 (2026-03-30)',
		);
		const after = await told();
		expect(after).toEqual({
			'DC/26-27/000001': undefined,
			'DC/26-27/000002': '2027-02',
			'DC/26-27/000003': '2027-02',
			'DC/26-27/000004': undefined,
			'DC/26-27/000005': 'none',
			'DC/26-27/000006': '2027-03',
			'DC/26-27/000007': undefined,
			'DC/26-27/000008': undefined,
			'DC/M/26-27/000001': undefined,
			'DC/M/26-27/000002': '2027-03',
		});

		expect(await returnsKept()).toEqual(returns);

		expect(await reportChallansInNoReturn(NOW)).toBe('no delivery challan is missing from a GSTR-1');
		expect(await told()).toEqual(after);
	});

	it('leaves a GSTIN that files no GSTR-1, or wasn’t registered yet, and names fifty at most', async () => {
		await put(
			GstRegistrationModel,
			registrationRow('reg_wb', WB, {
				terms: [
					{ from: '2026-04-01', kind: 'composition', scheme: 'monthly' },
					{ from: '2026-10-01', kind: 'regular', scheme: 'monthly' },
				],
			}),
		);
		await put(GstReturnModel, filing('reg_wb', '2027-01', '2027-02-11'));
		await put(
			IssuedNumberModel,
			challan('reg_wb', 1, '2026-03-20', '2027-02-12T08:00:00.000Z'),
			challan('reg_wb', 2, '2026-05-20', '2027-02-12T08:00:00.000Z'),
			...Array.from({ length: 52 }, (_, at) =>
				challan('reg_wb', at + 10, '2027-01-29', '2027-02-12T08:00:00.000Z'),
			),
		);
		const said = await reportChallansInNoReturn(NOW);
		expect(said).toMatch(/^52 delivery challans entered after/);
		expect(said).toMatch(/DC\/26-27\/000059 \(2027-01-29\) in 2027-02, and 2 more$/);
		expect(await told()).toMatchObject({ 'DC/26-27/000001': undefined, 'DC/26-27/000002': undefined });
	});

	it('names one challan as one, and none left behind says nothing of the others', async () => {
		await put(GstRegistrationModel, registrationRow('reg_wb', WB));
		await put(GstReturnModel, filing('reg_wb', '2026-02', '2026-03-11'), filing('reg_wb', '2026-03', '2026-04-11'));
		await put(
			IssuedNumberModel,
			challan('reg_wb', 1, '2026-03-30', '2026-12-02T08:00:00.000Z'),
			challan('reg_wb', 2, '2026-02-20', '2026-12-02T08:00:00.000Z'),
		);
		expect(await reportChallansInNoReturn(NOW)).toBe(
			'FOR THE ACCOUNTANT: 2 delivery challans no GSTR-1 takes any more, for the last day for a paper entered ' +
				'late has passed: DC/26-27/000001 (2026-03-30), DC/26-27/000002 (2026-02-20)',
		);
	});

	it('counts one that goes into a later return as one, and says so when there is nothing to tell', async () => {
		expect(await reportChallansInNoReturn()).toBe('no delivery challan is missing from a GSTR-1');
		await put(GstRegistrationModel, registrationRow('reg_wb', WB));
		await put(GstReturnModel, filing('reg_wb', '2027-01', '2027-02-11'));
		await put(IssuedNumberModel, challan('reg_wb', 1, '2027-01-29', '2027-02-12T08:00:00.000Z'));
		expect(await reportChallansInNoReturn(NOW)).toBe(
			'1 delivery challan entered after the GSTR-1 of the month was closed, now in table 13 of a later one: ' +
				'DC/26-27/000001 (2027-01-29) in 2027-02',
		);
	});
});
