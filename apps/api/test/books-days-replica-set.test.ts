import { resolve } from 'node:path';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	GstReturnDraftModel,
	JournalVoucherModel,
	MongoCashRepository,
	MongoGstReturnDraftRepository,
	MongoOrderPaymentRepository,
	MongoPaymentVoucherRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	BankAccountWrite,
	BankTransferWrite,
	CashSettleWrite,
	CashSettingsWrite,
	CashSheet,
	ExpenseBillPayWrite,
	ExpenseClaimWrite,
	FeeInvoiceWrite,
	FixedAssetCreate,
	GstReturnDraft,
	GstSetOffPost,
	JournalVoucherWrite,
	OrderPayment,
	PartyOpeningPayWrite,
	PartyOpeningWrite,
	PaymentMethodFeesWrite,
	PaymentVoucherCancel,
	PettyExpenseWrite,
	SelfInvoicePayWrite,
	SelfInvoiceWrite,
	SettlementImportWrite,
	type SettlementRowWrite,
	StatementSaveWrite,
	SupplierAdvanceWrite,
	SupplierPaymentWrite,
	TdsChallanWrite,
	VoucherReverse,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AssetsController } from '../src/assets/assets.controller';
import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { BanksController } from '../src/banks/banks.controller';
import { BanksService } from '../src/banks/banks.service';
import { SettlementsController } from '../src/banks/settlements.controller';
import { CashController } from '../src/cash/cash.controller';
import { CashService } from '../src/cash/cash.service';
import { ExpenseBillsController, SupplierPrepaymentsController } from '../src/expense-bills/expense-bills';
import { FeeInvoicesController } from '../src/expense-bills/fee-invoices';
import { GstSetOffController } from '../src/gst/gst-set-off.controller';
import { LedgerController } from '../src/ledger/ledger.controller';
import { LedgerService } from '../src/ledger/ledger.service';
import { TdsController } from '../src/ledger/tds.controller';
import { PartyOpeningsController } from '../src/party-openings/party-openings.controller';
import { PartyOpeningsService } from '../src/party-openings/party-openings.service';
import { PaymentMethodsService } from '../src/payment-methods/payment-methods.service';
import { PurchaseEntriesController } from '../src/purchasing/purchase-entries.controller';
import {
	PaymentVouchersController,
	PurchasePaymentVouchersController,
	SelfInvoicesController,
} from '../src/self-invoices/self-invoices.controller';
import { bootOn, canRun, count, gstin, key, OWNER_ID, owner, principal, rs, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { ONE_STORE_GSTIN } from './accuracy/one-store';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * Every way the books' own money, vouchers and suppliers' papers get a day, sent straight to its route as a script would,
 * on the whole API and a real database (date rules, Q7). It is 20 November 2026 in India and the books began on 1 April.
 * For each route: a day after today is refused, the same slip a whole year on ("2027" for "2026") too, and a day before
 * what it follows; nothing is then in the books. A day in between is taken, and the books hold it on that day.
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/books-days-replica-set.test.ts
 */
const DATABASE = 'saha_textile_books_days_test';
const TODAY = '2026-11-20';
const TOMORROW = '2026-11-21';
const YEAR_ON = '2027-11-19';
const BILLED = '2026-11-05';
const DAY = '2026-11-18';
const BEFORE_BOOKS = '2026-03-31';

interface Issue {
	code: string;
	path?: string;
	params: Record<string, string>;
}

/** One route: how it is made ready, and what it says of the days it does not take. */
interface Route {
	name: string;
	ready: () => Promise<(day: string) => Promise<unknown>>;
	/** The name a day after today is refused by, where the field kept an older one. */
	late?: string;
	/** A day too early for it, and why; left out where no day is. */
	early?: { on: string; code: string; params?: Record<string, string> };
	/** What its entry in the books is called; null for a voucher typed by hand, left out when it posts nothing. */
	source?: string | null;
	/** The day its entry stands on, when that isn't the day given. */
	postedOn?: string;
	/** The day of its second entry: money that left before the goods came is set against the bill on theirs. */
	setAgainstOn?: string;
}

describe.skipIf(!canRun())('the days of the books', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	const ids = { box: '', boxLedger: '', bank: '', otherBank: '', cash: '', head: '', rent: '' };
	let made = 0;

	const at = <T>(controller: abstract new (...args: never[]) => T): T => service(app, controller);
	const utr = () => `UTR ${key().slice(0, 8)}`;
	const vouchers = () => JournalVoucherModel.countDocuments({});

	beforeAll(async () => {
		process.env.GEO_DATA_DIR = resolve(__dirname, '../../../e2e/fixtures/geo');
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
		await addCatalogue();
		// The app is composed, not started: its listener to every voucher is what start-up adds.
		service(app, PartyOpeningsService).onModuleInit();
		await at(BanksController).add(
			BankAccountWrite.parse({
				kind: 'current',
				ifsc: 'SBIN0000002',
				bankName: 'State Bank of India',
				holder: 'Saha Textile',
				number: '30200087654321',
				shortName: 'SBI current account',
				locationId: shop.storeId,
				locationIds: [shop.storeId],
			}),
			owner,
		);
		const banks = (await service(app, BanksService).list(owner)).items;
		ids.bank = banks.find((row) => row.ledgerId === shop.bankId)?.id ?? '';
		ids.otherBank = banks.find((row) => row.ledgerId !== shop.bankId)?.id ?? '';
		const cash = service(app, CashService);
		const { settings } = await cash.settingsView();
		await cash.saveSettings(
			CashSettingsWrite.parse({
				boxes: [
					{
						name: 'Counter',
						locationId: shop.storeId,
						kind: 'day_sheet',
						floatPaise: rs(5_000),
						countedBy: 'cashier',
						reviewedBy: 'location_manager',
					},
				],
				denominations: settings.denominations,
				rules: settings.rules,
				expectedUpdatedAt: settings.updatedAt,
			}),
			OWNER_ID,
		);
		const [box] = (await cash.settingsView()).boxes;
		ids.box = box?.id ?? '';
		ids.boxLedger = box?.ledgerId ?? '';
		const { ledgers, groups } = await service(app, LedgerService).chart();
		const ledger = (name: string) => ledgers.find((row) => row.name === name)?.id ?? '';
		ids.cash = ledger('Cash');
		ids.rent = ledger('Rent');
		const petty = groups.find((group) => group.systemKey === 'petty_expenses')?.id;
		ids.head = ledgers.find((row) => row.groupId === petty)?.id ?? '';
		// Money in the bank and in the box, and the box open for the day.
		await typed(BILLED, ids.boxLedger, shop.bankId, 5_000);
		await cash.open({ boxId: ids.box, count: count(5_000), carryDifference: false }, owner);
	}, 240_000);
	beforeEach(() => shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	/** A voucher typed by hand: money from one ledger to another. */
	const typed = (date: string, debit: string, credit: string, amountINR = 100) =>
		at(LedgerController).post(
			JournalVoucherWrite.parse({
				kind: 'journal',
				date,
				lines: [
					{ ledgerId: debit, locationId: shop.storeId, debitPaise: rs(amountINR) },
					{ ledgerId: credit, locationId: shop.storeId, creditPaise: rs(amountINR) },
				],
				idempotencyKey: key(),
			}),
			owner,
		);
	const supplier = (over: Record<string, unknown> = {}) => shop.business(over, null);
	const bought = async (date: string, supplierId?: string) =>
		(
			await buy(app, {
				supplierId: supplierId ?? (await supplier()),
				locationId: shop.storeId,
				number: `P/${key().slice(0, 8)}`,
				date,
				goodsReceivedOn: TODAY,
				lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 1, unitPriceINR: 1_000 }],
			})
		).entry;
	const money = () => ({ amountINR: 100, mode: 'bank_transfer', reference: 'UTR 1', paidFromLedgerId: shop.bankId });

	/** One payout of ₹1,000 less its charges, for a payment named by its reference. */
	const paysOut =
		(kind: 'gateway' | 'cod' | 'card_machine', provider: string, row: Partial<SettlementRowWrite> = {}) =>
		(date: string) => {
			const payoutReference = utr();
			return at(SettlementsController).import(
				SettlementImportWrite.parse({
					kind,
					provider,
					bankAccountId: ids.bank,
					locationId: kind === 'card_machine' ? shop.storeId : null,
					rows: [
						{
							payoutReference,
							date,
							reference: `T-${payoutReference}`,
							grossPaise: rs(1_000),
							chargesPaise: rs(20),
							gstPaise: rs(3.6),
							...row,
						},
					],
				}),
				owner,
			);
		};

	const ROUTES: Route[] = [
		{
			name: 'a voucher typed by hand',
			source: null,
			ready: async () => (day) => typed(day, ids.rent, shop.bankId),
		},
		{
			name: 'a voucher reversed on its own page',
			source: null,
			early: {
				on: '2026-11-04',
				code: 'voucher_problem:reverse_on_before_date',
				params: { event: 'voucher', boundary: BILLED },
			},
			ready: async () => {
				const { id } = await typed(BILLED, ids.rent, shop.bankId);
				return (date) =>
					at(LedgerController).reverse(
						id,
						VoucherReverse.parse({ date, reason: 'Paid twice', idempotencyKey: key() }),
						owner,
					);
			},
		},
		{
			// Its own day is the supplier's; the books and the stock take it on the day the goods came.
			name: 'a purchase entry’s bill day',
			source: 'purchaseEntry',
			postedOn: TODAY,
			ready: async () => (day) => bought(day),
		},
		{
			name: 'a payment on a purchase entry',
			source: 'supplierPayment',
			setAgainstOn: TODAY,
			late: 'paid_in_future',
			early: { on: BEFORE_BOOKS, code: 'date_before_books', params: { boundary: '2026-04-01' } },
			ready: async () => {
				const { id } = await bought(BILLED);
				return (paidOn) =>
					at(PurchaseEntriesController).recordPayment(
						id,
						SupplierPaymentWrite.parse({ ...money(), paidOn }),
						owner,
					);
			},
		},
		{
			name: 'a payment on a purchase entry with its voucher',
			source: 'supplierPayment',
			setAgainstOn: TODAY,
			late: 'paid_in_future',
			early: { on: BEFORE_BOOKS, code: 'date_before_books', params: { boundary: '2026-04-01' } },
			ready: async () => {
				const { id } = await bought(BILLED);
				return (paidOn) =>
					at(PurchasePaymentVouchersController).pay(
						id,
						SupplierPaymentWrite.parse({ ...money(), paidOn }),
						owner,
					);
			},
		},
		{
			name: 'a payment on a self-invoice',
			source: 'paymentVoucher',
			late: 'paid_in_future',
			early: { on: '2026-11-04', code: 'paid_before_received', params: { boundary: BILLED } },
			ready: async () => {
				const invoices = at(SelfInvoicesController);
				const draft = await invoices.create(
					SelfInvoiceWrite.parse({
						supplierId: await supplier({ gstin: null, kind: 'unregistered' }),
						ruleKey: 'shop_rent',
						forMonth: '2026-11',
						receivedOn: BILLED,
						taxableINR: 2_000,
						locationId: shop.storeId,
					}),
					owner,
				);
				const { id, version } = await invoices.issue(draft.id, { version: draft.version } as never, owner);
				return (paidOn) => invoices.pay(id, SelfInvoicePayWrite.parse({ ...money(), paidOn, version }), owner);
			},
		},
		{
			name: 'an expense bill’s day',
			source: 'expenseBill',
			ready: async () => {
				const biz = await supplier();
				return (day) => shop.bill(biz, 1_000, day);
			},
		},
		{
			name: 'a payment on an expense bill',
			source: 'paymentVoucher',
			late: 'paid_in_future',
			// Before the bill's day it is an advance; only the books' own first day is too early.
			early: { on: BEFORE_BOOKS, code: 'date_before_books', params: { boundary: '2026-04-01' } },
			ready: async () => {
				const { id, version } = await shop.bill(await supplier(), 1_000, BILLED);
				return (paidOn) =>
					at(ExpenseBillsController).pay(
						id,
						ExpenseBillPayWrite.parse({ ...money(), paidOn, version }),
						owner,
					);
			},
		},
		{
			// Saved as typed; Match posts it.
			name: 'a provider’s fee invoice',
			ready: async () => {
				const methods = service(app, PaymentMethodsService);
				const row = (await methods.rows()).find((one) => one.gateway === 'ccavenue');
				if (!row) throw new Error('no gateway row');
				if (!row.feeInvoicesFrom)
					await methods.setFees(
						row.id,
						PaymentMethodFeesWrite.parse({
							feeInvoicesFrom: await supplier(),
							chargesLedgerId: null,
							version: row.version,
						}),
						null,
					);
				return (date) =>
					at(FeeInvoicesController).create(
						FeeInvoiceWrite.parse({
							methodRowId: row.id,
							month: '2026-10',
							number: `FEE/${key().slice(0, 8)}`,
							date,
							lines: [
								{
									what: 'Gateway rent',
									taxableINR: 1_000,
									gstINR: 180,
									how: 'debitedFromBank',
									bankLedgerId: shop.bankId,
								},
							],
						}),
						owner,
					);
			},
		},
		{
			name: 'an advance to a supplier',
			source: 'paymentVoucher',
			late: 'paid_in_future',
			early: { on: BEFORE_BOOKS, code: 'date_before_books' },
			ready: async () => {
				const biz = await supplier();
				return (paidOn) =>
					at(SupplierPrepaymentsController).advance(
						biz,
						SupplierAdvanceWrite.parse({ ...money(), paidOn, requestKey: key() }),
						owner,
					);
			},
		},
		{
			name: 'a payment on a supplier’s opening bill',
			source: 'paymentVoucher',
			late: 'paid_in_future',
			early: { on: BEFORE_BOOKS, code: 'opening_paid_before_books' },
			ready: async () => {
				const biz = await supplier();
				const opening = await at(PartyOpeningsController).add(
					biz,
					PartyOpeningWrite.parse({
						requestKey: key(),
						side: 'payable',
						kind: 'bill',
						number: `OLD/${key().slice(0, 6)}`,
						date: '2026-02-10',
						dueOn: '2026-02-25',
						amountINR: 1_000,
					}),
					owner,
				);
				return (paidOn) =>
					at(PartyOpeningsController).pay(
						biz,
						opening.id,
						PartyOpeningPayWrite.parse({ ...money(), paidOn, version: opening.version }),
						owner,
					);
			},
		},
		{
			name: 'a transfer between two banks',
			source: 'bankTransfer',
			early: { on: BEFORE_BOOKS, code: 'date_before_books' },
			ready: async () => (date) =>
				at(BanksController).transfer(
					BankTransferWrite.parse({
						fromId: ids.bank,
						toId: ids.otherBank,
						amountPaise: rs(100),
						date,
						requestKey: key(),
					}),
					owner,
				),
		},
		{
			// Kept as the bank wrote them; matching posts.
			name: 'the lines of a bank statement',
			ready: async () => (date) =>
				at(BanksController).saveLines(
					ids.bank,
					StatementSaveWrite.parse({
						openingPaise: 0,
						closingPaise: rs(200),
						lines: [BILLED, date].map((day) => ({
							date: day,
							description: `NEFT ${key().slice(0, 8)}`,
							reference: utr(),
							outPaise: 0,
							inPaise: rs(100),
							balancePaise: null,
						})),
					}),
					owner,
				),
		},
		{
			name: 'a bank account’s opening balance',
			source: 'bankAccount',
			ready: async () => (openingOn) =>
				at(BanksController).add(
					BankAccountWrite.parse({
						kind: 'savings',
						ifsc: 'SBIN0000002',
						bankName: 'State Bank of India',
						holder: 'Saha Textile',
						number: `4020008765${String(1_000 + (made += 1))}`,
						shortName: `Savings ${made}`,
						locationId: shop.storeId,
						locationIds: [shop.storeId],
						openingINR: 1_000,
						openingOn,
					}),
					owner,
				),
		},
		{
			name: 'a gateway’s payout',
			source: 'settlement',
			early: { on: BEFORE_BOOKS, code: 'date_before_books', params: { boundary: '2026-04-01' } },
			ready: async () => paysOut('gateway', 'CCAvenue'),
		},
		{
			name: 'a courier’s payout of cash on delivery',
			source: 'settlement',
			early: { on: BEFORE_BOOKS, code: 'date_before_books' },
			ready: async () => paysOut('cod', 'Shiprocket'),
		},
		{
			name: 'cash banked for a closed sheet',
			source: 'cashSettlement',
			early: { on: '2026-11-09', code: 'date_before_event', params: { event: 'cash_sheet' } },
			ready: async () => {
				// One closed sheet a day, from 10 November, each ₹50 short.
				const date = `2026-11-${10 + (made += 1)}`;
				const sheet = CashSheet.parse({
					id: `sh_${date}`,
					boxId: ids.box,
					locationId: shop.storeId,
					date,
					status: 'difference',
					openedAt: `${date}T04:30:00.000Z`,
					openedBy: OWNER_ID,
					opening: { ...count(5_000), totalPaise: rs(5_000), at: `${date}T04:30:00.000Z`, by: OWNER_ID },
					openingExpectedPaise: rs(5_000),
					carried: [],
					counts: [],
					closedAt: `${date}T14:30:00.000Z`,
					closedBy: OWNER_ID,
					closedLate: false,
					expectedAtClosePaise: rs(5_000),
					differencePaise: -rs(50),
					settlement: null,
					version: 0,
					updatedAt: `${date}T14:30:00.000Z`,
				});
				await new MongoCashRepository().insertSheet(sheet);
				return (depositDate) =>
					at(CashController).settle(
						sheet.id,
						CashSettleWrite.parse({
							how: 'banked_not_recorded',
							bankLedgerId: shop.bankId,
							depositSlip: 'DS 41',
							depositDate,
							version: 0,
						}),
						owner,
					);
			},
		},
		{
			// Paid out of the box today, whatever day is on the bill.
			name: 'the bill of a petty expense',
			source: 'pettyExpense',
			postedOn: TODAY,
			ready: async () => (billDate) =>
				at(CashController).pay(
					PettyExpenseWrite.parse({
						boxId: ids.box,
						headLedgerId: ids.head,
						amountPaise: rs(118),
						paidTo: 'Sen Stationers',
						whatFor: `Bill books ${key().slice(0, 6)}`,
						gst: {
							supplierGstin: gstin('19', 'AAFFS1234C'),
							supplierName: 'Sen Stationers',
							billNumber: `S/${key().slice(0, 8)}`,
							billDate,
							ratePercent: 18,
							showsOurGstin: true,
							credit: 'claim',
						},
					}),
					owner,
				),
		},
		{
			// Booked when it is approved.
			name: 'a staff member’s own spending',
			early: { on: '2026-08-21', code: 'date_past_claim_limit', params: { boundary: '2026-08-22' } },
			ready: async () => (spentOn) =>
				at(CashController).createClaim(
					ExpenseClaimWrite.parse({
						locationId: shop.storeId,
						headLedgerId: ids.head,
						amountPaise: rs(40 + (made += 1)),
						whatFor: `Auto to the bank ${made}`,
						spentOn,
					}),
					owner,
				),
		},
		{
			name: 'a TDS challan',
			source: 'tdsChallan',
			late: 'paid_in_future',
			early: { on: '2026-10-31', code: 'date_before_event', params: { event: 'tax_month' } },
			ready: async () => {
				const pan = `AABCN${3_000 + (made += 1)}K`;
				const biz = await supplier({ legalName: `Loom Repairs ${made}`, pan, gstin: gstin('19', pan) });
				const bill = await shop.bill(biz, 40_000, BILLED);
				// A contractor's company: ₹40,000 at 2% is ₹800.
				await shop.payBill(bill.id, 46_400, BILLED, {
					paidFromLedgerId: shop.bankId,
					tds: { key: 'contractor_other_payment', baseINR: 40_000 },
				});
				return (paidOn) =>
					at(TdsController).challan(
						TdsChallanWrite.parse({
							month: '2026-11',
							code: '393',
							line: '1024',
							payee: 'company',
							amountINR: 800,
							paidOn,
							cin: `HDFC ${made}`,
							paidFromLedgerId: shop.bankId,
						}),
						owner,
					);
			},
		},
		{
			name: 'a GST payment',
			source: 'gstChallan',
			early: { on: '2026-09-30', code: 'date_before_event', params: { event: 'tax_month' } },
			ready: async () => {
				await GstReturnDraftModel.deleteMany({});
				const none = { igst: 0, cgst: 0, sgst: 0 };
				const saved = await new MongoGstReturnDraftRepository().save(
					GstReturnDraft.parse({
						id: `gsr_${(made += 1)}`,
						gstRegistrationId: 'gst_one',
						gstin: ONE_STORE_GSTIN,
						returnType: 'PMT-06',
						month: '2026-10',
						status: 'approved',
						summary: [],
						problems: [],
						portal: { gstin: ONE_STORE_GSTIN },
						preparedBy: OWNER_ID,
						preparedAt: `${BILLED}T06:00:00.000Z`,
						setOff: {
							liability: none,
							credit: none,
							igstUsed: none,
							cgstUsed: { cgst: 0, igst: 0 },
							sgstUsed: { sgst: 0, igst: 0 },
							cash: { ...none, cgst: rs(100) },
							carried: none,
							reverseChargeCash: none,
						},
						version: 0,
					}),
					null,
				);
				return (paidOn) =>
					at(GstSetOffController).post(
						saved.id,
						GstSetOffPost.parse({
							bankAccountId: ids.bank,
							paidOn,
							challan: 'CPIN26110001',
							version: saved.version,
						}),
						owner,
					);
			},
		},
		{
			name: 'the day equipment was first used',
			source: 'fixedAsset',
			ready: async () => (putToUseOn) =>
				at(AssetsController).create(
					FixedAssetCreate.parse({
						name: 'Billing computer',
						categoryKey: 'computers',
						locationId: shop.storeId,
						costINR: 40_000,
						putToUseOn,
						lifeMonths: 36,
						residualINR: 2_000,
						taxRatePct: 40,
						acquisition: { kind: 'post', ledgerId: shop.bankId },
						requestKey: key(),
					}),
					owner,
				),
		},
	];

	const refused = async (work: Promise<unknown>): Promise<Issue> => {
		const error = (await work.then(
			() => new Error('it was taken'),
			(thrown: unknown) => thrown,
		)) as { message: string; getResponse?: () => { issues?: Issue[]; message?: string } };
		const said = error.getResponse?.();
		return said?.issues?.[0] ?? { code: said?.message ?? error.message, params: {} };
	};

	describe.each(ROUTES)('$name', ({ ready, late, early, source, postedOn, setAgainstOn }) => {
		it('is never after today, nor a year on by a slip', async () => {
			const send = await ready();
			const before = await vouchers();
			for (const day of [TOMORROW, YEAR_ON])
				expect(await refused(send(day))).toMatchObject({
					code: late ?? 'date_after_today',
					params: { sent: day, boundary: TODAY, last: TODAY, today: TODAY },
				});
			expect(await vouchers()).toBe(before);
			await shop.trial(YEAR_ON);
		});

		it.runIf(early)('is never before what it follows', async () => {
			const send = await ready();
			const before = await vouchers();
			expect(await refused(send(early?.on as string))).toMatchObject({
				code: early?.code,
				params: early?.params ?? {},
			});
			expect(await vouchers()).toBe(before);
		});

		it('is any day between, and the books hold it on that day', async () => {
			const send = await ready();
			const before = await JournalVoucherModel.distinct('_id');
			await send(DAY);
			// What else the step posts (a purchase bill's reverse charge, a claim of its tax) is not this day's.
			const own = await JournalVoucherModel.find({
				_id: { $nin: before },
				...(source === undefined ? {} : { 'source.type': source }),
			}).lean();
			const days = [postedOn ?? DAY, ...(setAgainstOn ? [setAgainstOn] : [])];
			expect(own.map(({ date }) => date).sort()).toEqual(source === undefined ? [] : days);
			await shop.trial(TODAY);
		});
	});

	it('is checked for equipment bought on a supplier’s bill', async () => {
		const biz = await supplier();
		const equipment = (putToUseOn: string) =>
			shop.bill(biz, 20_000, BILLED, { line: { asset: { categoryKey: 'computers', putToUseOn } } });
		const before = await vouchers();
		expect(await refused(equipment(TOMORROW))).toMatchObject({
			code: 'date_after_today',
			path: 'lines.0.asset.putToUseOn',
			params: { field: 'expenseBill.assetPutToUseOn' },
		});
		// Nothing of the refused bill reached the books.
		expect(await vouchers()).toBe(before);
		await equipment(DAY);
		await shop.trial(TODAY);
	});

	it('of a payout is never before the money it pays was taken, by its card sales or the payment it matches', async () => {
		const before = await vouchers();
		const machine = (salesDate: string | null) => paysOut('card_machine', 'Pine Labs', { salesDate })(DAY);
		// A sale still to come is the wrong day, not the payout's.
		expect(await refused(machine(TOMORROW))).toMatchObject({
			code: 'date_after_today',
			params: { field: 'settlement.salesDate', sent: TOMORROW },
		});
		expect(await refused(machine(TODAY))).toMatchObject({
			code: 'date_before_event',
			params: { field: 'settlement.date', event: 'taken', sent: DAY, boundary: TODAY },
		});
		expect((await refused(paysOut('card_machine', 'Pine Labs')(TOMORROW))).code).toBe('date_after_today');
		const reference = `T-${key()}`;
		await new MongoOrderPaymentRepository().save(
			OrderPayment.parse({
				id: `pay_${key()}`,
				orderId: 'ord_paid_out',
				method: 'gateway',
				state: 'received',
				amountINR: 1_000,
				currency: 'INR',
				amount: 1_000,
				reference,
				gateway: { id: 'ccavenue', attemptId: 'att_1', reference },
				receivedOn: DAY,
				recordedBy: OWNER_ID,
				recordedAt: `${DAY}T06:00:00.000Z`,
			}),
		);
		const gateway = paysOut('gateway', 'CCAvenue', { reference });
		expect(await refused(gateway('2026-11-17'))).toMatchObject({
			code: 'date_before_event',
			params: { field: 'settlement.date', event: 'taken', boundary: DAY, first: DAY, last: TODAY },
		});
		expect(await vouchers()).toBe(before);
		// The same day will do; a machine's payout with no card sales on its day is listed, not posted.
		expect(await gateway(DAY)).toMatchObject({ saved: [{ date: DAY, matched: 1 }] });
		for (const salesDate of [DAY, null]) expect(await machine(salesDate)).toMatchObject({ saved: [] });
		expect(await vouchers()).toBe(before + 1);
		await shop.trial(TODAY);
	});

	it('takes a month’s depreciation from its last day on, never a month still running', async () => {
		const assets = at(AssetsController);
		for (const month of ['2026-11', '2027-10'])
			expect(await refused(assets.post(month, owner))).toMatchObject({
				code: 'date_not_ended',
				params: { sent: month, last: '2026-10' },
			});
		expect((await refused(assets.post('2026-03', owner))).code).toBe('depreciation_before_books');
		shop.today('2026-11-30');
		await assets.post('2026-11', owner);
		const [entry] = await JournalVoucherModel.find({ 'source.type': 'depreciation' }).lean();
		expect(entry?.date).toBe('2026-11-30');
		await shop.trial('2026-11-30');
	});

	it('is judged by India’s day, not by the server’s or the sender’s clock', async () => {
		// 23:59 on the 20th in India, then two minutes later: the 21st has begun there, not yet in London.
		vi.setSystemTime(new Date('2026-11-20T18:29:00.000Z'));
		expect((await refused(typed(TOMORROW, ids.rent, shop.bankId))).code).toBe('date_after_today');
		vi.setSystemTime(new Date('2026-11-20T18:31:00.000Z'));
		expect(await typed(TOMORROW, ids.rent, shop.bankId)).toMatchObject({ date: TOMORROW });
	});

	it('is dated back no further than the role’s limit by somebody who doesn’t post by hand', async () => {
		const clerk: AuthenticatedPrincipal = principal('adm_clerk', ['purchase.payment', 'expense_bill.create']);
		const { id, version } = await shop.bill(await supplier(), 1_000, '2026-11-02');
		const pay = (paidOn: string, who: AuthenticatedPrincipal) =>
			at(ExpenseBillsController).pay(id, ExpenseBillPayWrite.parse({ ...money(), paidOn, version }), who);
		expect(await refused(pay('2026-11-12', clerk))).toMatchObject({
			code: 'date_past_role_limit',
			params: { sent: '2026-11-12', boundary: '2026-11-13', first: '2026-11-13', ask: 'Owner' },
		});
		expect((await refused(pay(TOMORROW, clerk))).code).toBe('paid_in_future');
		await pay('2026-11-13', clerk);
		await shop.trial(TODAY);
	});

	it('of an entry dated ahead before the rules: it goes back on its own day, and the books come to nothing on both', async () => {
		// Saved while the clock stood a year on, as a slip of the year saved it before the check.
		const { id } = await shop.bill(await supplier(), 1_000, BILLED);
		const books = async () => [await shop.trial(TODAY), await shop.trial(YEAR_ON)];
		const before = await books();
		shop.today(YEAR_ON);
		const hand = await typed(YEAR_ON, ids.rent, shop.bankId);
		const { voucher } = await shop.payBill(id, 1_180, YEAR_ON, { paidFromLedgerId: shop.bankId });
		shop.today(TODAY);
		const reverse = (date: string) =>
			at(LedgerController).reverse(
				hand.id,
				VoucherReverse.parse({ date, reason: 'Wrong year', idempotencyKey: key() }),
				owner,
			);
		expect((await refused(reverse(TODAY))).code).toBe('voucher_problem:reverse_on_before_date');
		expect((await refused(reverse('2027-11-20'))).code).toBe('date_after_today');
		expect(await reverse(YEAR_ON)).toMatchObject({ date: YEAR_ON, reversalOfId: hand.id });
		// The payment is cancelled on its voucher's page, which asks for no day.
		await at(PaymentVouchersController).cancel(
			voucher.id,
			PaymentVoucherCancel.parse({ reason: 'Wrong year' }),
			owner,
		);
		expect((await new MongoPaymentVoucherRepository().get(voucher.id))?.cancelledAt).toBeTruthy();
		const back = await JournalVoucherModel.find({ date: YEAR_ON, reversalOfId: { $ne: null } }).lean();
		expect(back).toHaveLength(2);
		expect(await books()).toEqual(before);
	});
});
