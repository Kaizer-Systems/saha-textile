import {
	MongoCompanyRepository,
	MongoTdsRepository,
	MongoTransactionManager,
	MongoYearCloseRepository,
} from '@saha-textile/adapters-db-mongo';
import { type CompanyProfile, CompanyProfileWrite } from '@saha-textile/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { CompanyService } from '../src/company/company.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { TdsService } from '../src/ledger/tds.service';
import { YearCloseService } from '../src/ledger/year-close';
import { bootOn, type Books, canRun, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { meanwhile } from './accuracy/meanwhile';
import { oneStore } from './accuracy/one-store';

/**
 * R2-14 on the whole API and the replica set: a firm's TDS on its partners' pay is a deduction like a supplier's. It is
 * kept with the year's closing entries or not at all, once for each partner, and its challan empties its ledger.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_partner_tds_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/partner-tds-replica-set.test.ts
 */
const DATABASE = 'saha_textile_partner_tds_test';
const YEAR = '2026-27';
const LAST_DAY = '2027-03-31';
const ON_ITS_LEDGER = 'TDS payable on partners (194T)';

describe.skipIf(!canRun())('the TDS a year’s closing takes from a firm’s partners', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	let bankId = '';
	let sold = 0;
	const years = () => service(app, YearCloseService);
	const tds = () => service(app, TdsService);
	const store = new MongoTdsRepository();
	const today = (day: string) => vi.setSystemTime(new Date(`${day}T06:00:00.000Z`));

	/** Something sold in March, the money taken by partner B. */
	const sale = (amountINR: number) =>
		new MongoTransactionManager().withTransaction((context) => {
			sold += 1;
			return service(app, LedgerService).post(
				{
					date: '2027-03-10',
					narration: `Sale ${sold}`,
					source: { type: 'taxInvoice', id: `inv_${sold}` },
					idempotencyKey: `taxInvoice:inv_${sold}`,
					lines: [
						{
							ledger: { id: books.ledgerId('Partner B current account') },
							locationId: storeId,
							debitPaise: rs(amountINR),
						},
						{ ledger: { role: 'sales' }, locationId: storeId, creditPaise: rs(amountINR) },
					],
				},
				context,
				OWNER_ID,
			);
		});
	/** Partner A's pay by the deed, for each month of the year. */
	const monthlyPay = async (amountINR: number) => {
		const saved = (await new MongoCompanyRepository().getProfile()) as CompanyProfile;
		await service(app, CompanyService).saveProfile(
			CompanyProfileWrite.parse({
				...saved,
				partners: saved.partners.map((partner) =>
					partner.id === 'ptn_A' ? { ...partner, monthlyRemunerationINR: amountINR } : partner,
				),
			}),
			OWNER_ID,
			true,
			saved.updatedAt,
		);
	};
	const post = () => years().postClosing(YEAR, owner);
	const kept = async () =>
		(await store.deductions(LAST_DAY, LAST_DAY)).filter((d) => d.source.type === 'partnerShare');
	const standing = async () => (await kept()).filter((d) => !d.reversed);
	const onLedger = async (day = LAST_DAY) => (await books.trial(day))[ON_ITS_LEDGER] ?? 0;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		today('2027-04-20');
		// Registered for GST from the next year, so this one has no return to file.
		({ books, storeId, bankId } = await oneStore(app, '2027-03-01', 'partnership', '2027-04-01'));
		await sale(1_000_000);
		await monthlyPay(10_000);
		await years().stockNotCounted(YEAR, { locationId: null, reason: 'No stock was kept that year' }, owner);
		for (const bank of (await years().view(YEAR)).banks)
			await years().confirmBank(YEAR, bank.bankAccountId, { statementBalanceINR: 0 }, owner);
		const { revision } = await years().view(YEAR);
		await years().confirm(YEAR, { profitChoice: null, accruals: true, suspenseNote: null, revision }, owner);
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('is kept once when the closing entries are posted twice at the same moment', async () => {
		const results = await raceAtOnce(2, post);
		expect(results.filter((one) => one.ok)).toHaveLength(1);
		// 10% of ₹1,20,000. Partner B took a share of the profit only, which carries none.
		expect(await kept()).toMatchObject([
			{
				date: LAST_DAY,
				supplierId: 'ptn_A',
				partyName: 'Partner A',
				partyPan: 'AAAPT4320Q',
				baseINR: 120_000,
				ratePercent: 10,
				amountINR: 12_000,
				source: { number: YEAR },
				reversed: false,
			},
		]);
		expect((await kept())[0]?.rule).toMatchObject({ setCode: 'RS-TDS', key: 'partner_payments' });
		expect(await onLedger()).toBe(-rs(12_000));
		// Its due day on TDS payable, and its line in the quarter's return.
		expect((await tds().payable()).filter((row) => row.month === '2027-03')).toMatchObject([
			{ deductedINR: 12_000, dueOn: '2027-04-30', paidINR: 0 },
		]);
		expect(await tds().quarter('2026-Q4')).toMatchObject([
			{ partyName: 'Partner A', amountINR: 12_000, challan: null },
		]);
	});

	it('stands as it was when a posting stops between its writes', async () => {
		const [before] = await standing();
		await monthlyPay(15_000);
		// The claim is saved; the record the step ends with is not.
		const save = MongoYearCloseRepository.prototype.save;
		const spy = vi.spyOn(MongoYearCloseRepository.prototype, 'save');
		spy.mockImplementation(async function (this: MongoYearCloseRepository, record, context) {
			if (context) throw new Error('the server stopped');
			return save.call(this, record, context);
		});
		await expect(post()).rejects.toThrow('the server stopped');
		expect(await kept()).toEqual([before]);
		expect(await onLedger()).toBe(-rs(12_000));
	});

	it('follows the sharing posted again, and is left alone when its own figures are the same', async () => {
		const [before] = await standing();
		await post();
		expect((await kept()).find((d) => d.id === before?.id)).toMatchObject({
			reversed: true,
			undone: { by: OWNER_ID, reason: 'The year changed after its closing entries; posted again' },
		});
		const [now] = await standing();
		expect(now).toMatchObject({ baseINR: 180_000, amountINR: 18_000 });
		expect(await standing()).toHaveLength(1);
		expect(await onLedger()).toBe(-rs(18_000));
		// More profit to share changes no partner's pay.
		await sale(50_000);
		await post();
		expect(await standing()).toEqual([now]);
		expect(await onLedger()).toBe(-rs(18_000));
	});

	it('is paid by its challan from its own ledger, whatever is posted again at that moment', async () => {
		const [section] = await standing();
		today('2027-04-25');
		const challan = {
			month: '2027-03',
			code: section?.code as string,
			amountINR: 18_000,
			paidOn: '2027-04-25',
			cin: '0510308-25042027-00007',
			paidFromLedgerId: bankId,
		};
		await sale(25_000);
		// The closing entries are posted again, whole, after the challan has read what the month owes.
		const read = meanwhile(MongoTdsRepository.prototype, 'claimMonth', 'before', post);
		const made = await tds().challan(challan, owner);
		expect(read.calls()).toBeGreaterThan(1);
		vi.restoreAllMocks();
		expect(await standing()).toMatchObject([{ amountINR: 18_000, challanId: made.id }]);
		expect([await onLedger(), await onLedger('2027-04-25')]).toEqual([-rs(18_000), 0]);
		expect((await books.trial('2027-04-25'))['TDS payable']).toBeUndefined();
		// Sent again, it is the same challan; for more than the row owes, it is refused.
		expect((await tds().challan(challan, owner)).id).toBe(made.id);
		expect(await refusal(tds().challan({ ...challan, cin: '0510308-25042027-00008' }, owner))).toBe(
			'tds_challan_over_due',
		);
	});
});
