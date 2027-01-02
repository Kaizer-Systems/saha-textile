import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose } from '@saha-textile/adapters-db-mongo';
import {
	type ExpenseBill,
	PaymentMethodFeesWrite,
	SelfInvoiceIssueNew,
	SupplierAdvanceWrite,
} from '@saha-textile/contracts';
import { monthEnd } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, vi } from 'vitest';

import { CashService } from '../src/cash/cash.service';
import { PaymentMethodsService } from '../src/payment-methods/payment-methods.service';
import { SupplierPrepaymentsService } from '../src/expense-bills/supplier-prepayments';
import { GovCorrectionsService } from '../src/gov-corrections/gov-corrections.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { canRun, key, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { type Save, savesOnce } from './accuracy/saves-once';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * The accounts' saves that add something: each adds one record, however often its form is sent and to whichever copy of
 * the API (`savesOnce`).
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_once_accounts_test -- pnpm --filter @saha-textile/api exec vitest run test/once-accounts-replica-set.test.ts
 */
const DATABASE = 'saha_textile_once_accounts_test';
const START = '2026-04-01';
const TODAY = '2026-11-20';

describe.skipIf(!canRun())('saves of the accounts', { timeout: 90_000 }, () => {
	let copies: [NestFastifyApplication, NestFastifyApplication];
	let person: SignedIn;
	let shop: TwoAccounts;
	/** A supplier with a GSTIN, one without, and the ledger and the group the costs of these tests go to. */
	let [supplierId, landlordId, rentId, costsId] = ['', '', '', ''];
	/** A landlord whose self-invoice for the month is issued: another one is refused until the person says why. */
	let issuedToId = '';
	/** The gateways whose invoices the supplier sends, and the months that are over: each sends one a month. */
	let invoicesLeft: { methodRowId: string; month: string }[] = [];
	let made = 0;
	const next = () => (made += 1);
	const at = <T>(what: new (...args: never[]) => T): T => service(copies[0], what);

	beforeAll(async () => {
		copies = (await copiesOn(DATABASE, 2)) as typeof copies;
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(copies[0]);
		await shop.setUp(START, TODAY);
		[supplierId, landlordId] = [
			await shop.business({}, null),
			await shop.business({ kind: 'unregistered', gstin: null }, null),
		];
		const { groups, ledgers } = await at(LedgerService).chart();
		rentId = ledgers.find(({ name }) => name === 'Rent')?.id as string;
		costsId = groups.find(({ systemKey }) => systemKey === 'indirect_expenses')?.id as string;
		const methods = at(PaymentMethodsService);
		const gateways = (await methods.rows()).filter(({ gateway }) => gateway);
		for (const { id, version } of gateways) {
			const fees = { feeInvoicesFrom: supplierId, chargesLedgerId: null, version };
			await methods.setFees(id, PaymentMethodFeesWrite.parse(fees), null);
		}
		invoicesLeft = ['2026-07', '2026-08', '2026-09', '2026-10'].flatMap((month) =>
			gateways.map(({ id }) => ({ methodRowId: id, month })),
		);
		shop.today(TODAY);
		issuedToId = await shop.business({ kind: 'unregistered', gstin: null }, null);
		await at(SelfInvoicesService).createIssued(SelfInvoiceIssueNew.parse(rentOf(issuedToId)), owner);
		person = await signIn(copies[0], OWNER_ID);
	}, 300_000);
	afterAll(async () => {
		vi.useRealTimers();
		await getMongoose().connection.dropDatabase();
		await copies[1].close();
		await shutDown(copies[0]);
	});

	const body = (save: { body?: unknown }) => save.body as Record<string, unknown>;
	const line = { ledgerId: 'led_rent', locationId: 'loc_shop', debitPaise: 25_000_00, creditPaise: 0, narration: '' };
	/** The same form with other things typed in it. */
	const typed = (more: Record<string, unknown>) => (save: Save) => ({ ...save, body: { ...body(save), ...more } });
	/** A posted expense bill of ₹1,180 with something done to it first; the clock stands at the tests' own time again. */
	const bill = async (first?: (posted: ExpenseBill) => Promise<unknown>) => {
		const posted = await shop.bill(supplierId, 1_000, '2026-11-02');
		await first?.(posted);
		shop.today(TODAY);
		return posted;
	};
	/** The shop's rent of November, of a landlord without a GSTIN: a self-invoice. */
	const rentOf = (landlord: string) => ({
		supplierId: landlord,
		ruleKey: 'shop_rent',
		forMonth: '2026-11',
		receivedOn: '2026-11-05',
		taxableINR: 2_000 + next(),
		locationId: shop.storeId,
	});
	const correction = () => ({
		tax: 'income_tax',
		form: 'assessment_order',
		period: { kind: 'year', year: '2023-24' },
		foundBy: 'department',
		order: { date: '2026-11-12', reference: `DIN ${next()}` },
		whatWasWrong: 'Cash deposits not explained',
		demand: { taxPaise: 12_000_00, interestPaise: 4_320_00 },
		locationId: shop.storeId,
	});

	savesOnce(
		() => ({ copies, person }),
		[
			{
				route: 'POST /admin/accounts/assets/recurring',
				make: () => ({
					url: '/admin/accounts/assets/recurring',
					body: {
						what: `Shop rent ${next()}`,
						party: 'Asha Roy',
						day: 5,
						startOn: '2026-12-01',
						lines: [line],
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), day: 7 } }),
				refused: (save) => ({ ...save, body: { ...body(save), endOn: '2026-11-25' } }),
				numbered: true,
			},
			{
				// A draft has no number until it is posted.
				route: 'POST /admin/accounts/vouchers/drafts',
				make: () => ({
					url: '/admin/accounts/vouchers/drafts',
					body: {
						kind: 'journal',
						date: TODAY,
						narration: `Rent of November ${next()}`,
						lines: [line],
						reverseOn: null,
						attachments: [],
						expectedUpdatedAt: null,
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), narration: 'Rent of the shop' } }),
				refused: (save) => ({ ...save, body: { ...body(save), kind: 'unheard of' } }),
			},
			{
				route: 'POST /admin/accounts/chart/groups',
				make: () => ({
					url: '/admin/accounts/chart/groups',
					body: { name: `Shop costs ${next()}`, parentId: costsId },
				}),
				changed: typed({ name: 'Costs of the shop' }),
				refused: typed({ parentId: 'grp_gone' }),
			},
			{
				route: 'POST /admin/accounts/chart/ledgers',
				make: () => ({
					url: '/admin/accounts/chart/ledgers',
					body: { name: `Tea and water ${next()}`, groupId: costsId },
				}),
				changed: typed({ name: 'Tea' }),
				refused: typed({ groupId: 'grp_gone' }),
			},
			{
				// Its ledger and its opening entry are added with it.
				route: 'POST /admin/accounts/banks',
				make: () => ({
					url: '/admin/accounts/banks',
					body: {
						kind: 'current',
						ifsc: 'HDFC0000002',
						bankName: 'HDFC Bank',
						holder: 'Saha Textile',
						number: String(60_200_000_000_000 + next()),
						shortName: `HDFC ${next()}`,
						locationId: shop.storeId,
						openingINR: 1_000,
						openingOn: '2026-11-01',
					},
				}),
				changed: typed({ holder: 'Saha Textile, Kolkata' }),
				refused: typed({ openingOn: null }),
			},
			{
				route: 'PUT /admin/accounts/banks/layouts',
				make: () => ({
					url: '/admin/accounts/banks/layouts',
					body: {
						name: `HDFC current ${next()}`,
						skipRows: 2,
						dateFormat: 'DD/MM/YY',
						money: 'split',
						columns: {
							date: 0,
							description: 1,
							reference: 2,
							withdrawal: 4,
							deposit: 5,
							amount: null,
							drcr: null,
							balance: 6,
						},
						expectedUpdatedAt: null,
					},
				}),
				changed: typed({ skipRows: 3 }),
				refused: (save) =>
					typed({ columns: { ...(body(save)['columns'] as object), description: null } })(save),
			},
			{
				route: 'PUT /admin/accounts/banks/matching-rules',
				make: () => ({
					url: '/admin/accounts/banks/matching-rules',
					body: { when: 'words', words: [`LOCKER RENT ${next()}`], then: 'leave', expectedUpdatedAt: null },
				}),
				changed: typed({ words: ['LOCKER'] }),
				refused: typed({ words: [] }),
			},
			{
				// The boxes there are, and a new one with its ledger.
				route: 'PUT /admin/cash/settings',
				make: async () => {
					const { settings, boxes } = await at(CashService).settingsView();
					const box = {
						name: `Counter ${next()}`,
						locationId: shop.storeId,
						kind: 'day_sheet',
						floatPaise: 500_000,
						countedBy: 'cashier',
						reviewedBy: 'location_manager',
					};
					const { denominations, rules, updatedAt: expectedUpdatedAt } = settings;
					const form = { denominations, rules, expectedUpdatedAt };
					return { url: '/admin/cash/settings', body: { boxes: [...boxes, box], ...form } };
				},
				changed: (save) => typed({ rules: { ...(body(save)['rules'] as object), suspenseDays: 45 } })(save),
				refused: (save) =>
					typed({
						boxes: (body(save)['boxes'] as object[]).map((box) => ({ ...box, locationId: 'loc_gone' })),
					})(save),
			},
			{
				route: 'POST /admin/expense-bills',
				make: () => ({
					url: '/admin/expense-bills',
					body: {
						supplierId,
						billNumber: `B/${next()}`,
						billDate: '2026-11-02',
						locationId: shop.storeId,
						lines: [{ expenseLedgerId: rentId, what: 'Loom repairs', taxableINR: 1_000, gstRatePct: 18 }],
					},
				}),
				changed: typed({ note: 'For the back room' }),
				refused: typed({ supplierId: 'sup_gone' }),
				numbered: true,
			},
			{
				route: 'POST /admin/expense-bills/:id/credit-notes',
				make: async () => {
					const { id, version } = await bill();
					const lines = [{ line: 0, taxableINR: 100 }];
					return {
						url: `/admin/expense-bills/${id}/credit-notes`,
						body: { number: `CN/${next()}`, date: TODAY, lines, version },
					};
				},
				changed: typed({ lines: [{ line: 0, taxableINR: 200 }] }),
				refused: typed({ lines: [{ line: 0, taxableINR: 5_000 }] }),
				numbered: true,
			},
			{
				route: 'POST /admin/expense-bills/:id/set-off',
				make: async () => {
					const { id, version } = await bill(() =>
						at(SupplierPrepaymentsService).payAdvance(
							supplierId,
							SupplierAdvanceWrite.parse({
								amountINR: 300,
								paidOn: '2026-11-03',
								mode: 'bank_transfer',
								requestKey: key(),
							}),
							{ id: shop.bankId },
							owner,
						),
					);
					return {
						url: `/admin/expense-bills/${id}/set-off`,
						body: { amountINR: 300, date: TODAY, version },
					};
				},
				changed: typed({ amountINR: 200 }),
				refused: typed({ amountINR: 5_000 }),
			},
			{
				route: 'POST /admin/accounts/fee-invoices',
				make: () => {
					const { methodRowId, month } = invoicesLeft.shift() as (typeof invoicesLeft)[number];
					return {
						url: '/admin/accounts/fee-invoices',
						body: {
							methodRowId,
							month,
							number: `FEE/${next()}`,
							date: monthEnd(month),
							lines: [
								{
									what: 'Yearly rent',
									taxableINR: 100,
									gstINR: 18,
									how: 'debitedFromBank',
									bankLedgerId: shop.bankId,
								},
							],
						},
					};
				},
				changed: typed({ number: 'FEE/0' }),
				refused: typed({ methodRowId: 'pm_gone' }),
				numbered: true,
			},
			{
				route: 'POST /admin/accounts/self-invoices',
				make: () => ({ url: '/admin/accounts/self-invoices', body: rentOf(landlordId) }),
				changed: typed({ taxableINR: 1_500 }),
				refused: typed({ ruleKey: 'no_such_rule' }),
			},
			{
				// Made and issued in one step: one refused as it is issued leaves no draft and takes no number.
				route: 'POST /admin/accounts/self-invoices/issue',
				make: async () => ({
					url: '/admin/accounts/self-invoices/issue',
					body: rentOf(await shop.business({ kind: 'unregistered', gstin: null }, null)),
				}),
				changed: typed({ taxableINR: 1_500 }),
				refused: typed({ supplierId: issuedToId }),
				numbered: true,
			},
			{
				route: 'POST /admin/accounts/gov-corrections',
				make: () => ({ url: '/admin/accounts/gov-corrections', body: correction() }),
				changed: typed({ whatWasWrong: 'Cash deposits of the year' }),
				refused: typed({ order: null }),
				numbered: true,
			},
			{
				route: 'POST /admin/accounts/gov-corrections/:id/payments',
				make: async () => {
					const { id, version } = await at(GovCorrectionsService).record(correction() as never, owner);
					return {
						url: `/admin/accounts/gov-corrections/${id}/payments`,
						body: {
							kind: 'settle',
							split: { taxPaise: 2_000_00 },
							challan: `BSR ${next()}`,
							paidOn: TODAY,
							bankLedgerId: shop.bankId,
							version,
						},
					};
				},
				changed: typed({ split: { taxPaise: 3_000_00 } }),
				refused: typed({ paidOn: '2026-11-21' }),
			},
			{
				route: 'POST /admin/accounts/reports/saved',
				make: () => ({
					url: '/admin/accounts/reports/saved',
					body: {
						name: `Invoices of November ${next()}`,
						spec: { dataset: 'invoices', columns: ['document'] },
						from: '2026-11-01',
						to: '2026-11-30',
					},
				}),
				changed: typed({ folder: 'For the CA' }),
				refused: typed({ spec: { dataset: 'invoices', columns: ['nothing'] } }),
			},
		],
	);
});
