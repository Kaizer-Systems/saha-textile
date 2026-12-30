import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	MongoGeneralLedgerRepository,
	MongoSelfInvoiceRepository,
	SelfInvoiceModel,
} from '@saha-textile/adapters-db-mongo';
import {
	type CashBox,
	CashSettingsWrite,
	CashSettleWrite,
	JournalVoucherWrite,
	SelfInvoiceWrite,
} from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { CashService } from '../src/cash/cash.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { addStaff, bootOn, canRun, count, key, owner, OWNER_ID, refusal, rs, service, shutDown } from './accuracy/boot';
import { meanwhile } from './accuracy/meanwhile';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * What a money step judges by is read in the step's own transaction, on the whole API and the replica set: another
 * person's save that lands between the reading and the step's own writes is either seen or makes the step run again.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_reads_money_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/reads-with-the-step-money-replica-set.test.ts
 */
const DATABASE = 'saha_textile_reads_money_test';
const START = '2026-04-01';
const TODAY = '2026-11-20';

describe.skipIf(!canRun())('a money step reads what it judges by with itself', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp(START, TODAY);
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('issues one self-invoice for a supplier and month, of two people issuing at the same moment', async () => {
		const invoices = at(SelfInvoicesService);
		const supplierId = await shop.business({ kind: 'unregistered', gstin: null }, null);
		const draft = () =>
			invoices.create(
				SelfInvoiceWrite.parse({
					supplierId,
					ruleKey: 'shop_rent',
					forMonth: '2026-11',
					receivedOn: '2026-11-05',
					taxableINR: 2_000,
					locationId: shop.storeId,
				}),
				owner,
			);
		const [mine, theirs] = [await draft(), await draft()];
		const issue = ({ id, version }: { id: string; version: number }) => invoices.issue(id, version, owner);
		const read = meanwhile(MongoSelfInvoiceRepository.prototype, 'forSupplier', 'after', () => issue(theirs));

		expect(await refusal(issue(mine))).toBe('self_invoice_same_month');
		// Mine read, theirs read, and mine again: the number they took had moved on.
		expect(read.calls()).toBe(3);
		expect(await SelfInvoiceModel.countDocuments({ supplierId, status: 'issued' })).toBe(1);
	});

	describe('a cash box whose old difference is settled at that moment', () => {
		const cash = () => at(CashService);
		let manager: AuthenticatedPrincipal;
		let capital = '';

		beforeAll(async () => {
			shop.today('2026-11-19');
			const { ledgers } = await at(LedgerService).chart();
			capital = ledgers.find((ledger) => /capital/i.test(ledger.name))?.id as string;
			manager = await addStaff(
				app,
				'adm_manager',
				'Store manager',
				['cash.count', 'cash.manage'],
				[shop.storeId],
			);
		});
		afterEach(() => shop.today(TODAY));

		/** A till that holds ₹5,000 by the books and closed the day before with ₹4,500 counted: ₹500 short, not settled. */
		const shortTill = async (name: string) => {
			shop.today('2026-11-19');
			const { boxes, settings } = await cash().settingsView();
			await cash().saveSettings(
				CashSettingsWrite.parse({
					boxes: [
						...boxes,
						{
							name,
							locationId: shop.storeId,
							kind: 'day_sheet',
							floatPaise: rs(5_000),
							countedBy: 'cashier',
							reviewedBy: 'location_manager',
						},
					],
					denominations: settings.denominations,
					rules: settings.rules,
				}),
				OWNER_ID,
			);
			const box = (await cash().settingsView()).boxes.find((each) => each.name === name) as CashBox;
			await at(LedgerService).postByHand(
				JournalVoucherWrite.parse({
					idempotencyKey: key(),
					kind: 'receipt',
					date: '2026-11-19',
					narration: 'The float',
					lines: [
						{ ledgerId: box.ledgerId, locationId: shop.storeId, debitPaise: rs(5_000) },
						{ ledgerId: capital, locationId: shop.storeId, creditPaise: rs(5_000) },
					],
				}),
				owner,
			);
			const { sheet } = await cash().open(
				{ boxId: box.id, count: count(5_000), carryDifference: false },
				manager,
			);
			await cash().count(sheet.id, count(4_500), manager);
			await cash().count(sheet.id, count(4_500), manager);
			const closed = await cash().submitDifference(sheet.id, manager);
			shop.today(TODAY);
			const settle = () =>
				cash().settle(
					sheet.id,
					CashSettleWrite.parse({
						how: 'write_off',
						note: 'Nobody can say where it went',
						version: closed.sheet.version,
					}),
					owner,
				);
			const open = () => cash().open({ boxId: box.id, count: count(4_500), carryDifference: true }, manager);
			return { settle, open };
		};

		it('is opened with what it should hold, and the difference is counted once', async () => {
			const { settle, open } = await shortTill('Counter');
			meanwhile(MongoGeneralLedgerRepository.prototype, 'balanceBefore', 'before', settle);
			const { sheet } = await open();
			expect(sheet.openingExpectedPaise).toBe(rs(4_500));
		});

		it('is closed as matched when what is counted is what it should hold', async () => {
			const { settle, open } = await shortTill('Second till');
			const { sheet } = await open();
			meanwhile(MongoGeneralLedgerRepository.prototype, 'balanceBefore', 'before', settle);
			expect(await cash().count(sheet.id, count(4_500), manager)).toEqual({ result: 'closed', attempt: 1 });
			expect((await cash().view(sheet.id, owner)).sheet).toMatchObject({ status: 'closed', differencePaise: 0 });
		});
	});
});
