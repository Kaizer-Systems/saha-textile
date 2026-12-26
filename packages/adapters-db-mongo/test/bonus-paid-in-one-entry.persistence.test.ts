import { Employee, JournalVoucher, PayrollRun } from '@saha-textile/contracts';
import { BONUS_2026, financialYearMonths } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { bonusParts, keepBonusesPaidInOneEntry } from '../src/migrations/bonus-paid-in-one-entry';
import { EmployeeModel, PayrollRunModel } from '../src/models/bank.model';
import { AccountGroupModel, JournalLineModel, JournalVoucherModel, LedgerModel } from '../src/models/ledger.model';
import { MongoGeneralLedgerRepository } from '../src/repositories/ledger.repository';
import { MongoEmployeeRepository } from '../src/repositories/payroll.repository';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Release step 0128 (second look at R4-10): a year's bonus paid in one entry for everyone is put on each person's record,
 * once, so the year reads as paid. The figures are worked out beside each case from the rate and the least bonus of
 * `BONUS_2026`.
 */
type Row = PayrollRun['rows'][number];
/** ₹7,000 of bonus wages in a full month: 8.33% is ₹583.10. */
const FULL = 700_000;
const row = (employeeId: string, locationId: string, over: Partial<Row> = {}) =>
	({ employeeId, locationId, paidDays: 30, bonusWagesPaise: FULL, bonusPaise: 58_310, ...over }) as Row;
/** The rest of a run's row, which the bonus doesn't read. */
const NOTHING_ELSE: Partial<Row> = {
	name: 'Asha',
	grossPaise: 2_100_000,
	pfWagesPaise: 0,
	pfEmployeePaise: 0,
	pfEmployerPaise: 0,
	epsPaise: 0,
	esiEmployeePaise: 0,
	esiEmployerPaise: 0,
	ptPaise: 0,
	tdsPaise: 0,
	advancePaise: 0,
	netPaise: 2_100_000,
};
const line = (locationId: string, debitPaise: number, creditPaise: number) => ({ locationId, debitPaise, creditPaise });

describe('each person’s part of a bonus paid in one entry', () => {
	const months = [
		{ month: '2026-04', row: row('asha', 'bar') },
		{ month: '2026-04', row: row('binu', 'bar', { paidDays: 10, bonusWagesPaise: 233_333, bonusPaise: 19_437 }) },
		{ month: '2026-05', row: row('asha', 'shop') },
		{ month: '2026-05', row: row('chitra', 'bar', { bonusWagesPaise: 100_000, bonusPaise: 8_330 }) },
		{ month: '2026-06', row: row('asha', 'shop') },
	];

	it('gives everyone the bonus of the months posted by then: a least bonus, and a provision given back', () => {
		// May: Asha 2 × ₹583.10 at her last location; Binu 10 days, too few, so what was set aside goes back; Chitra ₹83.30
		// set aside and the least bonus, ₹100, paid.
		const lines = [
			line('shop', 116_620, 0),
			line('shop', 0, 116_620),
			line('bar', 19_437, 0),
			line('bar', 0, 19_437),
			line('bar', 8_330, 0),
			line('bar', 1_670, 0),
			line('bar', 0, 10_000),
		];
		expect(bonusParts({ lines }, months, BONUS_2026)).toEqual([
			{ employeeId: 'asha', paise: 116_620, fromPayablePaise: 116_620 },
			{ employeeId: 'binu', paise: 0, fromPayablePaise: 19_437 },
			{ employeeId: 'chitra', paise: 10_000, fromPayablePaise: 8_330 },
		]);
		// In another order, the same.
		expect(bonusParts({ lines: [...lines].reverse() }, months, BONUS_2026)).toHaveLength(3);
	});

	it('gives nobody anything when no month of the year gives the entry’s own lines', () => {
		const lines = [line('shop', 116_621, 0), line('shop', 0, 116_621)];
		expect(bonusParts({ lines }, months, BONUS_2026)).toBeNull();
		expect(bonusParts({ lines }, [], BONUS_2026)).toBeNull();
	});
});

describe.skipIf(!hasMongoEnv())('bonuses paid in one entry, on their people’s records (integration, rs0)', () => {
	const scope = runPrefix('bonus_one');
	const at = '2099-04-10T06:00:00.000Z';
	const books = new MongoGeneralLedgerRepository();
	const people = new MongoEmployeeRepository();
	const [emp, bar] = [(id: string) => `${scope}${id}`, `${scope}bar`];
	/** Years no other suite uses. */
	const [paid, reversed, changed] = ['2091-92', '2092-93', '2093-94'];
	const wipe = () =>
		Promise.all(
			[EmployeeModel, PayrollRunModel, AccountGroupModel, LedgerModel, JournalVoucherModel, JournalLineModel].map(
				(model) => model.deleteMany({ _id: { $regex: `^${scope}` } } as never),
			),
		);
	const run = (month: string, rows: Row[]) =>
		insertRaw(PayrollRunModel, {
			_id: `${scope}${month}`,
			...PayrollRun.parse({
				id: `${scope}${month}`,
				month,
				status: 'posted',
				rulesFrom: '2026-04-01',
				rows: rows.map((r) => ({ ...NOTHING_ELSE, ...r })),
				version: 0,
				createdAt: at,
				updatedAt: at,
			}),
		});
	const entry = (year: string, amount: number, over: Partial<JournalVoucher> = {}) =>
		books.insertVoucher(
			JournalVoucher.parse({
				id: `${scope}jv_${year}`,
				number: `JV/${year}/000001`,
				kind: 'journal',
				date: '2092-05-01',
				ownDate: '2092-04-10',
				source: { type: 'bonus', id: year, number: null },
				idempotencyKey: `bonusPay:${year}`,
				lines: [
					{ ledgerId: `${scope}payable`, locationId: bar, debitPaise: amount, creditPaise: 0 },
					{ ledgerId: `${scope}box`, locationId: bar, debitPaise: 0, creditPaise: amount },
				],
				totalPaise: amount,
				createdAt: at,
				...over,
			}),
		);
	const paidTo = async (id: string) => (await people.get(emp(id)))?.bonusPaid;

	beforeAll(async () => {
		await connectMongo();
		await wipe();
		await insertRaw(AccountGroupModel, {
			_id: `${scope}cash`,
			systemKey: null,
			roles: ['cash_in_hand'],
			name: 'Cash in hand',
			parentId: null,
			nature: 'asset',
			order: 1,
			createdAt: at,
			updatedAt: at,
		});
		for (const [id, name] of [
			['box', 'Cash box'],
			['payable', 'Bonus payable'],
		])
			await insertRaw(LedgerModel, {
				_id: `${scope}${id}`,
				systemKey: null,
				name,
				groupId: id === 'box' ? `${scope}cash` : `${scope}provisions`,
				nature: id === 'box' ? 'asset' : 'liability',
				active: true,
				createdAt: at,
				updatedAt: at,
			});
		await people.insert(
			Employee.parse({
				id: emp('asha'),
				name: 'Asha',
				locationId: bar,
				joinedOn: '2090-04-01',
				ptState: '19',
				structure: { basic: 10_500, special: 10_500 },
				createdAt: at,
				updatedAt: at,
				version: 3,
			}),
		);
		for (const year of [paid, reversed, changed] as string[])
			for (const month of financialYearMonths(year).slice(0, 2)) await run(month, [row(emp('asha'), bar)]);
		await entry(paid as string, 116_620);
		await entry(reversed as string, 116_620, { reversedById: `${scope}jv_rev` });
		await entry(changed as string, 116_700);
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it('writes each part once however many runners there are, counts no reversed entry, and names a year it can’t divide', async () => {
		const said = await Promise.all([keepBonusesPaidInOneEntry(), keepBonusesPaidInOneEntry()]);
		expect(said.join(' ')).toContain('2091-92 (JV/2091-92/000001 of 2092-04-10): 1 person, ₹1166.20');
		const part = {
			paymentId: 'whole-year-2091-92',
			year: '2091-92',
			paidOn: '2092-04-10',
			paise: 116_620,
			fromPayablePaise: 116_620,
			inCash: true,
		};
		expect(await paidTo('asha')).toEqual([part]);
		// Saved over a form opened before is refused: the person's version moved by one.
		expect((await people.get(emp('asha')))?.version).toBe(4);
		const again = await keepBonusesPaidInOneEntry();
		expect(again).toContain('no bonus paid in one entry was left');
		expect(again).toContain("can't be worked out");
		expect(again).toContain('2093-94 (JV/2093-94/000001 of 2092-04-10)');
		expect(again).not.toContain('2092-93');
		expect(await paidTo('asha')).toEqual([part]);
	});
});
