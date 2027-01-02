import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	LocationStockModel,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoShipmentRepository,
	OrderModel,
	MongoBankStatementRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	BankLine,
	AccountMoneyWrite,
	AdvanceUseWrite,
	bankInvoiceOf,
	type CashBox,
	CashMoveWrite,
	CashSettingsWrite,
	CashSettleWrite,
	ClaimDecisionWrite,
	ExpenseBillCreditNoteWrite,
	ExpenseBillPayWrite,
	ExpenseBillWrite,
	ExpenseClaimWrite,
	FeeInvoiceWrite,
	ImportBringIn,
	JournalVoucherWrite,
	PartyOpeningPayWrite,
	PartyOpeningWrite,
	PaymentMethodFeesWrite,
	PettyExpenseWrite,
	PrepaidUseWrite,
	Product,
	ProductVariant,
	ReturnCheck,
	ReturnStart,
	SelfInvoiceIssueNew,
	SelfInvoicePayWrite,
	SelfInvoiceWrite,
	Shipment,
	SupplierAdvanceWrite,
	SupplierPaymentWrite,
	SupplierWrite,
	TdsChallanWrite,
} from '@saha-textile/contracts';
import type { TransactionManagerPort } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { StatementLineRemovalService } from '../src/banks/statement-line-removal';
import { ledgersUnder } from '../src/cash/cash-books';
import { CashMovesService } from '../src/cash/cash-moves.service';
import { CashService } from '../src/cash/cash.service';
import { ClaimsService } from '../src/cash/claims.service';
import { PettyService } from '../src/cash/petty.service';
import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { FeeInvoicesService } from '../src/expense-bills/fee-invoices';
import { PREPAID_EXPENSES, SupplierPrepaymentsService } from '../src/expense-bills/supplier-prepayments';
import { TRANSACTION_MANAGER } from '../src/infra/tokens';
import { BooksImportService } from '../src/ledger/books-import';
import { LedgerService } from '../src/ledger/ledger.service';
import { TdsService } from '../src/ledger/tds.service';
import { AccountMoneyService } from '../src/party-openings/account-money.service';
import { AdvanceUsesService } from '../src/party-openings/advance-uses.service';
import { PartyOpeningsService } from '../src/party-openings/party-openings.service';
import { PaymentMethodsService } from '../src/payment-methods/payment-methods.service';
import { SuppliersService } from '../src/purchasing/suppliers.service';
import { ReturnsController } from '../src/returns/returns.controller';
import { ReturnsService } from '../src/returns/returns.service';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { addStaff, bootOn, canRun, count, key, OWNER_ID, owner, rs, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneWithItsLine } from './accuracy/line-with-step';
import { ACTOR, TwoAccounts } from './accuracy/two-accounts';

/**
 * Every step of the accounts and its line in the edit log are saved together, on the whole API and the replica set
 * (`oneWithItsLine`): the line refused, not one document of the step is there; the step run again by the driver, one
 * line. Each case also names the line's words, so the log goes on saying what it said.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_log_lines_accounts_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/log-lines-accounts-replica-set.test.ts
 */
const DATABASE = 'saha_textile_log_lines_accounts_test';
const START = '2026-04-01';
const TODAY = '2026-11-20';

describe.skipIf(!canRun())('an accounts step and its line in the edit log', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);
	const ledgerId = async (name: string) => {
		const found = (await at(LedgerService).chart()).ledgers.find((ledger) => ledger.name === name);
		if (!found) throw new Error(`no ledger named ${name}`);
		return found.id;
	};
	const undo = { reason: 'Entered by mistake' };

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp(START, TODAY);
		await addCatalogue();
		at(PartyOpeningsService).onModuleInit();
		await shop.switches({ business_set_off: true });
		// The ledgers a step makes for itself the first time stand before it, as they do in books in use.
		await at(LedgerService).ensureRoleLedger(...PREPAID_EXPENSES, OWNER_ID);
		await at(LedgerService).ensureRoleLedger('tds_receivable', 'TDS receivable', 'loans_and_advances', OWNER_ID);
	}, 240_000);
	beforeEach(() => shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	describe('cash', () => {
		let manager: AuthenticatedPrincipal;
		let boxes: Record<'Counter' | 'Second till' | 'Petty', CashBox>;
		let petty: string;
		const sheets: Record<string, string> = {};
		const cash = () => at(CashService);
		const moves = () => at(CashMovesService);

		beforeAll(async () => {
			shop.today(TODAY);
			manager = await addStaff(
				app,
				'adm_manager',
				'Store manager',
				['cash.index', 'cash.manage', 'cash.count'],
				[shop.storeId],
			);
			const { settings } = await cash().settingsView();
			const box = (name: string, kind: 'day_sheet' | 'fixed_float') => ({
				name,
				locationId: shop.storeId,
				kind,
				floatPaise: rs(5_000),
				countedBy: 'cashier',
				reviewedBy: 'location_manager',
			});
			await cash().saveSettings(
				CashSettingsWrite.parse({
					boxes: [box('Counter', 'day_sheet'), box('Second till', 'day_sheet'), box('Petty', 'fixed_float')],
					denominations: settings.denominations,
					rules: settings.rules,
					expectedUpdatedAt: settings.updatedAt,
				}),
				OWNER_ID,
			);
			const made = (await cash().settingsView()).boxes;
			boxes = Object.fromEntries(made.map((each) => [each.name, each])) as typeof boxes;
			const chart = await at(LedgerService).chart();
			petty = ledgersUnder(chart, 'petty_expenses')[0]?.id as string;
			const capital = chart.ledgers.find((ledger) => /capital/i.test(ledger.name))?.id as string;
			await at(LedgerService).postByHand(
				JournalVoucherWrite.parse({
					idempotencyKey: key(),
					kind: 'receipt',
					date: TODAY,
					narration: 'The floats',
					lines: [
						...made.map((each) => ({
							ledgerId: each.ledgerId,
							locationId: shop.storeId,
							debitPaise: rs(5_000),
						})),
						{ ledgerId: capital, locationId: shop.storeId, creditPaise: rs(15_000) },
					],
				}),
				owner,
			);
		});

		it('a sheet opened', async () => {
			const open = (boxId: string) =>
				cash().open({ boxId, count: count(5_000), carryDifference: false }, manager);
			const { done, line } = await oneWithItsLine('cash.sheet.open', () => open(boxes.Counter.id));
			expect(line).toMatchObject({
				actorUserId: 'adm_manager',
				entityId: done.sheet.id,
				metadata: { box: 'Counter', date: TODAY, carried: 0 },
			});
			sheets['Counter'] = done.sheet.id;
			for (const name of ['Second till', 'Petty'] as const) sheets[name] = (await open(boxes[name].id)).sheet.id;
		});

		it('a deposit asked for and approved', async () => {
			const write = CashMoveWrite.parse({
				kind: 'bank_deposit',
				amountPaise: rs(1_000),
				toId: shop.bankId,
				slip: 'DS 41',
			});
			const { line } = await oneWithItsLine('cash.move.request', () =>
				cash().move(sheets['Counter'] as string, write, manager),
			);
			expect(line).toMatchObject({
				actorUserId: 'adm_manager',
				diffs: [
					{ field: 'amount', before: null, after: 1_000 },
					{ field: 'to', before: null, after: 'HDFC current account' },
				],
				metadata: {},
			});
			const approved = await oneWithItsLine('cash.move.approve', () =>
				moves().decide(line.entityId as string, true, '', owner),
			);
			expect(approved.done).toMatchObject({ status: 'approved' });
			expect(approved.line).toMatchObject({
				actorUserId: OWNER_ID,
				entityId: line.entityId,
				diffs: [{ field: 'status', before: 'waiting', after: 'approved' }],
				metadata: {},
			});
		});

		it('cash moved to another till, approved and received', async () => {
			await cash().move(
				sheets['Counter'] as string,
				CashMoveWrite.parse({ kind: 'box_move', amountPaise: rs(500), toId: boxes['Second till'].id }),
				manager,
			);
			const [row] = await moves().rows(owner);
			const id = row?.id.split(':')[1] as string;
			const { done } = await oneWithItsLine('cash.move.approve', () => moves().decide(id, true, '', owner));
			const { line } = await oneWithItsLine('cash.move.receive', () =>
				moves().receive(id, { receivedPaise: rs(500), version: done.version }, manager),
			);
			expect(line).toMatchObject({
				entityId: id,
				diffs: [{ field: 'received', before: 500, after: 500 }],
				metadata: {},
			});
		});

		it('petty cash paid out and refilled', async () => {
			const write = PettyExpenseWrite.parse({
				boxId: boxes.Petty.id,
				headLedgerId: petty,
				amountPaise: rs(120),
				paidTo: 'Tea stall',
				whatFor: 'Tea',
			});
			const paid = await oneWithItsLine('cash.petty.pay', () => at(PettyService).pay(write, manager));
			expect(paid.line).toMatchObject({
				entityId: paid.done.id,
				metadata: { number: paid.done.number, amountPaise: rs(120), box: 'Petty' },
			});
			const { line } = await oneWithItsLine('cash.petty.refill', () =>
				at(PettyService).refill(boxes.Petty.id, { fromLedgerId: shop.bankId, amountPaise: rs(120) }, manager),
			);
			expect(line).toMatchObject({ entityId: boxes.Petty.id, metadata: { amountPaise: rs(120) } });
		});

		it('an expense claim made, approved and rejected', async () => {
			const write = ExpenseClaimWrite.parse({
				locationId: shop.storeId,
				headLedgerId: petty,
				amountPaise: rs(80),
				whatFor: 'Auto fare',
				spentOn: TODAY,
			});
			const claims = () => at(ClaimsService);
			const { done, line } = await oneWithItsLine('cash.claim.create', () => claims().create(write, manager));
			expect(line).toMatchObject({
				actorUserId: 'adm_manager',
				entityId: done.id,
				metadata: { number: done.number, amountPaise: rs(80) },
			});
			const approve = ClaimDecisionWrite.parse({
				decision: 'approve',
				payBack: 'bank',
				bankLedgerId: shop.bankId,
				version: done.version,
			});
			const approved = await oneWithItsLine('cash.claim.approve', () => claims().decide(done.id, approve, owner));
			expect(approved.line).toMatchObject({
				entityId: done.id,
				metadata: { number: done.number, status: 'paid' },
			});
			const other = await claims().create(write, manager);
			const reject = ClaimDecisionWrite.parse({ decision: 'reject', reason: 'Not ours', version: other.version });
			const rejected = await oneWithItsLine('cash.claim.reject', () => claims().decide(other.id, reject, owner));
			expect(rejected.line).toMatchObject({ metadata: { number: other.number, status: 'rejected' } });
		});

		it('a sheet counted, closed with a difference, and settled', async () => {
			const sheet = sheets['Counter'] as string;
			const first = await oneWithItsLine('cash.sheet.count', () => cash().count(sheet, count(3_000), manager));
			expect(first.line).toMatchObject({ entityId: sheet, metadata: first.done });
			await cash().count(sheet, count(3_000), manager);
			const closed = await oneWithItsLine('cash.sheet.difference', () => cash().submitDifference(sheet, manager));
			expect(closed.line).toMatchObject({ entityId: sheet, metadata: { box: 'Counter', date: TODAY } });
			const write = CashSettleWrite.parse({
				how: 'write_off',
				note: 'Nobody can say where it went',
				version: closed.done.sheet.version,
			});
			const { line } = await oneWithItsLine('cash.sheet.settle', () => cash().settle(sheet, write, owner));
			expect(line).toMatchObject({
				entityId: sheet,
				metadata: { how: 'write_off', differencePaise: rs(-500), box: 'Counter', date: TODAY },
			});
		});
	});

	describe('bills and what is paid ahead', () => {
		const bills = () => at(ExpenseBillsService);
		const ahead = () => at(SupplierPrepaymentsService);

		it('a bill paid, and its payment cancelled', async () => {
			const bill = await shop.bill(await shop.business(), 1_000, '2026-11-02');
			const write = ExpenseBillPayWrite.parse({
				amountINR: 1_180,
				paidOn: TODAY,
				mode: 'bank_transfer',
				reference: 'UTR 1',
				version: bill.version,
			});
			const { done, line } = await oneWithItsLine('paymentVoucher.issue', () =>
				bills().pay(bill.id, write, owner),
			);
			expect(line).toMatchObject({
				actorUserId: OWNER_ID,
				entityId: done.voucher.id,
				metadata: { number: done.voucher.number, against: bill.number },
			});
			const cancelled = await oneWithItsLine('paymentVoucher.cancel', () =>
				at(SelfInvoicesService).cancelPaymentVoucher(done.voucher.id, undo, owner),
			);
			expect(cancelled.done).toMatchObject({ status: 'cancelled' });
			expect(cancelled.line).toMatchObject({
				entityId: done.voucher.id,
				diffs: [{ field: 'status', before: 'paid', after: 'cancelled' }],
				metadata: undo,
			});
		});

		it('the supplier’s credit note recorded and undone', async () => {
			const bill = await shop.bill(await shop.business(), 1_000, '2026-11-02');
			const write = ExpenseBillCreditNoteWrite.parse({
				number: 'CN/1',
				date: '2026-11-18',
				lines: [{ line: 0, taxableINR: 100 }],
				version: bill.version,
			});
			const { done, line } = await oneWithItsLine('expenseBill.creditNote', () =>
				bills().creditNote(bill.id, write, owner),
			);
			expect(line).toMatchObject({ entityId: bill.id, metadata: { number: 'CN/1', totalINR: 118 } });
			const noteId = done.creditNotes?.[0]?.id as string;
			const undone = await oneWithItsLine('expenseBill.creditNote.undo', () =>
				bills().undoCreditNote(bill.id, noteId, { ...undo, version: done.version }, owner),
			);
			expect(undone.line).toMatchObject({ metadata: { number: 'CN/1', totalINR: 118, ...undo } });
		});

		it('an advance paid, set against a bill, taken off it again, and cancelled', async () => {
			const biz = await shop.business();
			const bill = await shop.bill(biz, 1_000, '2026-11-02');
			const write = SupplierAdvanceWrite.parse({
				amountINR: 300,
				paidOn: TODAY,
				mode: 'bank_transfer',
				requestKey: key(),
			});
			const paid = await oneWithItsLine('paymentVoucher.advance', () =>
				ahead().payAdvance(biz, write, { id: shop.bankId }, owner),
			);
			expect(paid.line).toMatchObject({
				entityId: paid.done.id,
				metadata: { number: paid.done.number, amountINR: 300 },
			});
			const set = await oneWithItsLine('expenseBill.setOff', () =>
				ahead().setOff(bill.id, { amountINR: 300, date: TODAY, version: bill.version }, owner),
			);
			expect(set.line).toMatchObject({
				entityId: bill.id,
				metadata: { number: bill.number, amountINR: 300 },
			});
			const entryId = set.done.setOffs?.[0]?.journalVoucherId as string;
			const off = await oneWithItsLine('expenseBill.setOff.undo', () =>
				ahead().undoSetOff(bill.id, entryId, { ...undo, version: set.done.version }, owner),
			);
			expect(off.line).toMatchObject({ metadata: { number: bill.number, amountINR: 300, ...undo } });
			await oneWithItsLine('paymentVoucher.cancel', () =>
				at(SelfInvoicesService).cancelPaymentVoucher(paid.done.id, undo, owner),
			);
		});

		it('a recharge used, and the use undone', async () => {
			const { id } = await at(SuppliersService).create(
				SupplierWrite.parse({
					legalName: 'Courier recharge',
					shortName: 'Courier recharge',
					kind: 'unregistered',
					gstin: null,
					stateCode: '19',
					address: { line: 'Jadavpur', city: 'Kolkata', pin: '700032' },
					paymentTermsDays: 15,
					rechargeStyle: 'prepaid',
					usedUpLedgerId: await ledgerId('Bank charges'),
				}),
				OWNER_ID,
			);
			const draft = await bills().create(
				ExpenseBillWrite.parse({
					supplierId: id,
					billNumber: 'R/1',
					billDate: '2026-11-02',
					locationId: shop.storeId,
					lines: [
						{
							expenseLedgerId: await ledgerId(PREPAID_EXPENSES[1]),
							what: 'Recharge',
							taxableINR: 1_000,
							gstRatePct: 0,
							reverseCharge: { ruleKey: null, reason: 'Typed for the test' },
						},
					],
				}),
			);
			await bills().post(draft.id, owner);
			const write = PrepaidUseWrite.parse({ amountINR: 250, date: TODAY, requestKey: key() });
			const { done, line } = await oneWithItsLine('supplier.prepaidUse', () => ahead().useUp(id, write, owner));
			expect(line).toMatchObject({ entityId: id, metadata: { amountINR: 250 } });
			const undone = await oneWithItsLine('supplier.prepaidUse.undo', () =>
				ahead().undoUse(id, done.used[0]?.id as string, undo, owner),
			);
			expect(undone.line).toMatchObject({ metadata: { date: TODAY, amountINR: 250, ...undo } });
		});

		it('a provider’s fee invoice matched and unmatched, and a bank’s own matched', async () => {
			shop.today('2026-11-30');
			const supplierId = await shop.business();
			const methods = at(PaymentMethodsService);
			const row = (await methods.rows()).find((one) => one.gateway === 'ccavenue');
			if (!row) throw new Error('no gateway row');
			await methods.setFees(
				row.id,
				PaymentMethodFeesWrite.parse({
					feeInvoicesFrom: supplierId,
					chargesLedgerId: null,
					version: row.version,
				}),
				null,
			);
			const fees = at(FeeInvoicesService);
			const invoice = (methodRowId: string, number: string, bankLedgerId?: string) =>
				fees.create(
					FeeInvoiceWrite.parse({
						methodRowId,
						...(bankLedgerId ? {} : { supplierId }),
						month: '2026-11',
						number,
						date: '2026-11-30',
						lines: [
							{
								what: 'Rent',
								taxableINR: 100,
								gstINR: 18,
								how: 'debitedFromBank',
								...(bankLedgerId ? { bankLedgerId } : {}),
							},
						],
					}),
					owner,
				);
			const made = await invoice(row.id, 'FEE/11', shop.bankId);
			const { done, line } = await oneWithItsLine('feeInvoice.match', () => fees.match(made.id, owner));
			expect(done).toMatchObject({ status: 'matched' });
			expect(line).toMatchObject({ entityId: made.id, metadata: { chargesDiffPaise: 0, gstDiffPaise: 0 } });
			const back = await oneWithItsLine('feeInvoice.unmatch', () => fees.unmatch(made.id, undo, owner));
			expect(back.line).toMatchObject({ metadata: { ...undo, on: '2026-11-30' } });
			// The bank's own charge of the month, as its statement booked it.
			const charge = {
				date: '2026-11-14',
				narration: 'Bank charge',
				lines: [
					{ ledger: { role: 'bank_charges' }, debitPaise: rs(100), locationId: shop.storeId },
					{ ledger: { role: 'input_cgst' }, debitPaise: rs(9), locationId: shop.storeId },
					{ ledger: { role: 'input_sgst' }, debitPaise: rs(9), locationId: shop.storeId },
					{ ledger: { id: shop.bankId }, creditPaise: rs(118), locationId: shop.storeId },
				],
				source: { type: 'bankLine' as const, id: 'bl_1', number: 'bl_1' },
				idempotencyKey: 'bankLine:bl_1',
			};
			await app
				.get<TransactionManagerPort>(TRANSACTION_MANAGER, { strict: false })
				.withTransaction((context) => at(LedgerService).post(charge, context, null));
			const bank = await invoice(bankInvoiceOf(shop.bankId), 'BANK/11');
			const matched = await oneWithItsLine('feeInvoice.match', () => fees.match(bank.id, owner));
			expect(matched.line).toMatchObject({ entityId: bank.id, actorUserId: OWNER_ID });
		});
	});

	describe('self-invoices and purchase payments', () => {
		const invoices = () => at(SelfInvoicesService);
		const rentOf = async (forMonth: string) => ({
			supplierId: await shop.business({ kind: 'unregistered', gstin: null }),
			ruleKey: 'shop_rent',
			forMonth,
			receivedOn: '2026-11-05',
			taxableINR: 2_000,
			locationId: shop.storeId,
		});
		const draft = async (forMonth: string) =>
			invoices().create(SelfInvoiceWrite.parse(await rentOf(forMonth)), owner);

		it('a self-invoice issued, paid with its two lines, and another cancelled', async () => {
			const made = await draft('2026-11');
			const { done, line } = await oneWithItsLine('selfInvoice.issue', () =>
				invoices().issue(made.id, made.version, owner),
			);
			expect(line).toMatchObject({ entityId: made.id, metadata: { number: done.number, late: false } });
			const pay = (amountINR: number, version: number) =>
				invoices().pay(
					made.id,
					SelfInvoicePayWrite.parse({ amountINR, paidOn: TODAY, mode: 'bank_transfer', version }),
					owner,
				);
			// The two lines of one payment: either refused, neither the payment nor the other line is kept.
			const paid = await oneWithItsLine('selfInvoice.pay', () => pay(500, done.version));
			expect(paid.line).toMatchObject({
				entityId: made.id,
				diffs: [{ field: 'paidINR', before: 0, after: 500 }],
				metadata: {},
			});
			const own = () => AuditLogModel.countDocuments({ action: 'selfInvoice.pay' });
			const had = await own();
			const again = await oneWithItsLine('paymentVoucher.issue', () => pay(300, paid.done.invoice.version));
			expect(again.line).toMatchObject({
				entityId: again.done.voucher.id,
				metadata: { number: again.done.voucher.number, against: done.number },
			});
			expect(await own()).toBe(had + 1);

			const other = await draft('2026-11');
			const issued = await invoices().issue(other.id, other.version, owner);
			const cancelled = await oneWithItsLine('selfInvoice.cancel', () =>
				invoices().cancel(other.id, { ...undo, version: issued.version }, owner),
			);
			expect(cancelled.line).toMatchObject({
				diffs: [{ field: 'status', before: 'issued', after: 'cancelled' }],
				metadata: undo,
			});
		});

		const nextNumber = (number: string | null) =>
			String(number).replace(/\d+$/, (digits) => String(Number(digits) + 1).padStart(digits.length, '0'));

		it('a new self-invoice made and issued in one step, with its two lines or not at all', async () => {
			const rent = async () => {
				const write = SelfInvoiceIssueNew.parse(await rentOf('2026-10'));
				return () => invoices().createIssued(write, owner);
			};
			// Its last part refused, the step leaves no draft, no number, no entry in the books and no line of its making.
			const made = () => AuditLogModel.countDocuments({ action: 'selfInvoice.create' });
			const before = await (await rent())();
			const had = await made();
			const { done, line } = await oneWithItsLine('selfInvoice.issue', await rent());
			expect(done).toMatchObject({ status: 'issued', version: 1, journalVoucherId: expect.any(String) });
			// The one refused before it, in its last part, gave no number away: this one has the very number it would have had.
			expect(done.number).toBe(nextNumber(before.number));
			expect(line).toMatchObject({ entityId: done.id, metadata: { number: done.number, late: false } });
			expect(await made()).toBe(had + 1);
			const other = await oneWithItsLine('selfInvoice.create', await rent());
			expect(other.line).toMatchObject({
				entityId: other.done.id,
				metadata: { supplier: other.done.supplierName, what: other.done.rule.name },
			});
		});

		it('a stock bill paid, and its payment’s voucher cancelled by the purchases reversal', async () => {
			const { entry } = await buy(app, {
				supplierId: await shop.business(),
				locationId: shop.storeId,
				number: `P/${key().slice(0, 8)}`,
				date: '2026-11-02',
				lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 10, unitPriceINR: 100 }],
			});
			const write = SupplierPaymentWrite.parse({
				amountINR: 350,
				paidOn: TODAY,
				mode: 'bank_transfer',
				reference: 'UTR 7',
			});
			const { done, line } = await oneWithItsLine('paymentVoucher.issue', () =>
				invoices().payPurchaseEntry(entry.id, write, owner),
			);
			expect(line).toMatchObject({
				entityId: done.voucher.id,
				metadata: { number: done.voucher.number, against: entry.number },
			});
			const cancelled = await oneWithItsLine('paymentVoucher.cancel', () =>
				invoices().cancelPaymentVoucher(done.voucher.id, undo, owner),
			);
			expect(cancelled.done).toMatchObject({ status: 'cancelled' });
			expect(cancelled.line).toMatchObject({ entityId: done.voucher.id, metadata: undo });
		});
	});

	it('a TDS challan recorded and undone', async () => {
		const bill = await shop.bill(await shop.business(), 50_000, '2026-11-10');
		await shop.payBill(bill.id, 58_000, TODAY, { tds: { key: 'contractor_other_payment', baseINR: 50_000 } });
		shop.today('2026-12-05');
		const tds = at(TdsService);
		const row = (await tds.payable()).find((each) => each.month === '2026-11' && each.deductedINR > each.paidINR);
		if (!row) throw new Error('no TDS to pay');
		const write = TdsChallanWrite.parse({
			month: row.month,
			code: row.code,
			...(row.line ? { line: row.line.code } : {}),
			...(row.payee ? { payee: row.payee } : {}),
			amountINR: 1_000,
			paidOn: '2026-12-05',
			cin: 'HDFC 1',
			paidFromLedgerId: shop.bankId,
		});
		const { done, line } = await oneWithItsLine('tds.challan.record', () => tds.challan(write, owner));
		expect(line).toMatchObject({
			entityType: 'tdsChallan',
			diffs: [{ field: 'amount', before: null, after: 1_000 }],
			metadata: {},
		});
		const undone = await oneWithItsLine('tds.challan.undo', () => tds.undoChallan(done.id, undo, owner));
		expect(undone.line).toMatchObject({ entityId: done.id, metadata: { ...undo, on: '2026-12-05' } });
	});

	describe('both accounts of a business', () => {
		it('a set-off, and the TDS deducted on it seen in our 26AS on a late day', async () => {
			const biz = await shop.business();
			await shop.bill(biz, 1_000, '2026-11-02');
			await shop.order('setoff', biz, 1_100);
			const write = shop.write(1_000, { tdsDeducted: { amountINR: 20, section: '194Q' } });
			const { done, line } = await oneWithItsLine('business.setoff', () =>
				shop.setOffs.record(biz, write, ACTOR),
			);
			expect(line).toMatchObject({
				actorUserId: OWNER_ID,
				entityId: biz,
				metadata: {
					amountINR: 1_000,
					tdsINR: 0,
					tdsDeductedINR: 20,
					number: done[0]?.documentNumber,
					date: TODAY,
				},
			});
			// The same press sent again: the row already there, and no line of its own.
			const lines = () => AuditLogModel.countDocuments({ action: 'business.setoff' });
			const had = await lines();
			expect(await shop.setOffs.record(biz, write, ACTOR)).toEqual(done);
			expect(await lines()).toBe(had);
			const tds = at(TdsService);
			const [row] = await tds.receivables(TODAY, TODAY);
			const id = row?.id as string;
			shop.today('2026-12-20');
			const seen = await oneWithItsLine('tds.receivable.in26as', () =>
				tds.markIn26as(id, { in26as: true, on: '2026-11-21' }, owner),
			);
			expect(seen.done).toMatchObject({ in26as: true, in26asOn: '2026-11-21' });
			// The day it names and how late it was keyed stay on the line.
			expect(seen.line).toMatchObject({
				actorUserId: OWNER_ID,
				entityId: id,
				metadata: { in26as: true, date: '2026-11-21', keyedLate: 29 },
			});
		});

		it('an opening bill entered, paid, and another undone', async () => {
			const biz = await shop.business();
			const openings = at(PartyOpeningsService);
			const write = (number: string) =>
				PartyOpeningWrite.parse({
					requestKey: key(),
					side: 'payable',
					kind: 'bill',
					number,
					date: '2026-02-10',
					dueOn: '2026-02-25',
					amountINR: 1_000,
				});
			const first = write('OLD/1');
			const { done, line } = await oneWithItsLine('business.opening', () => openings.add(biz, first, owner));
			expect(line).toMatchObject({
				entityId: biz,
				metadata: { side: 'payable', kind: 'bill', number: 'OLD/1', amountINR: 1_000 },
			});
			const pay = PartyOpeningPayWrite.parse({
				amountINR: 400,
				paidOn: TODAY,
				mode: 'bank_transfer',
				reference: 'UTR 1',
				version: done.version,
			});
			const paid = await oneWithItsLine('paymentVoucher.issue', () => openings.pay(biz, done.id, pay, owner));
			expect(paid.line).toMatchObject({
				entityId: paid.done.voucher.id,
				metadata: { number: paid.done.voucher.number, against: 'OLD/1' },
			});
			const other = await openings.add(biz, write('OLD/2'), owner);
			const undone = await oneWithItsLine('business.opening_undone', () =>
				openings.undo(biz, other.id, undo, owner),
			);
			expect(undone.line).toMatchObject({
				metadata: { side: 'payable', number: 'OLD/2', amountINR: 1_000, ...undo },
			});
		});

		it('an advance set against a stock bill, and taken off it again', async () => {
			const biz = await shop.business();
			const { entry } = await buy(app, {
				supplierId: biz,
				locationId: shop.storeId,
				number: `P/${key().slice(0, 8)}`,
				date: '2026-11-02',
				lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 10, unitPriceINR: 100 }],
			});
			await at(SupplierPrepaymentsService).payAdvance(
				biz,
				SupplierAdvanceWrite.parse({
					amountINR: 300,
					paidOn: TODAY,
					mode: 'bank_transfer',
					requestKey: key(),
				}),
				{ id: shop.bankId },
				owner,
			);
			const uses = at(AdvanceUsesService);
			const write = AdvanceUseWrite.parse({
				requestKey: key(),
				kind: 'purchaseEntry',
				id: entry.id,
				amountINR: 200,
				date: TODAY,
			});
			const { done, line } = await oneWithItsLine('supplier.advanceUse', () => uses.use(biz, write, owner));
			expect(line).toMatchObject({ entityId: biz, metadata: { number: entry.number, amountINR: 200 } });
			const undone = await oneWithItsLine('supplier.advanceUse.undo', () =>
				uses.undo(biz, done.uses[0]?.useId as string, undo, owner),
			);
			expect(undone.line).toMatchObject({ metadata: { number: entry.number, amountINR: 200, ...undo } });
		});

		it('account money put on an order and taken off it: pressed twice, one line and the same answer', async () => {
			const biz = await shop.business();
			await at(PartyOpeningsService).add(
				biz,
				PartyOpeningWrite.parse({
					requestKey: key(),
					side: 'receivable',
					kind: 'advance',
					number: 'RC/1',
					date: '2026-02-10',
					dueOn: null,
					amountINR: 900,
				}),
				owner,
			);
			await shop.order('money', biz, 1_500);
			const money = at(AccountMoneyService);
			const write = AccountMoneyWrite.parse({ requestKey: key(), amountINR: 900 });
			const { done, line } = await oneWithItsLine('business.account_money', () => money.use(biz, write, ACTOR));
			expect(line).toMatchObject({ entityId: biz, metadata: { amountINR: 900, papers: 'ST-money' } });
			const press = () => money.undo(biz, done.documentId, undo.reason, ACTOR);
			const undone = await oneWithItsLine('business.account_money_undone', press);
			expect(undone.line).toMatchObject({ metadata: { documentId: done.documentId, ...undo } });
			// Pressed again: answered as the first time, and nothing more in the log.
			const lines = () => AuditLogModel.countDocuments({ action: 'business.account_money_undone' });
			const had = await lines();
			shop.minute();
			expect(await press()).toEqual(undone.done);
			expect(await lines()).toBe(had);
		});
	});

	it('the books brought in from a file, and the import undone', async () => {
		const imports = at(BooksImportService);
		const { ledgers } = await at(LedgerService).chart();
		const capital = ledgers.find((ledger) => /capital/i.test(ledger.name))?.name;
		const write = ImportBringIn.parse({
			source: 'template_csv',
			startOn: START,
			text: [
				'Ledger,Group,Debit,Credit',
				'HDFC current account,Bank Accounts,1000,',
				`${capital},Capital Account,,1000`,
			].join('\n'),
			locationId: shop.storeId,
		});
		const { done, line } = await oneWithItsLine('accounts.import', () => imports.bringIn(write, owner));
		expect(line).toMatchObject({
			entityId: done.id,
			metadata: { source: 'template_csv', ledgers: 2, made: 0 },
		});
		const undone = await oneWithItsLine('accounts.import.undo', () => imports.undo(done.id, owner));
		expect(undone.done).toMatchObject({ undoneBy: OWNER_ID });
		expect(undone.line).toMatchObject({ entityId: done.id, metadata: {} });
	});

	it('a bank line taken out: what the bank said stays in the edit log', async () => {
		const wrong = {
			date: START,
			description: 'NEFT from the wrong file',
			reference: 'N123',
			outPaise: 0,
			inPaise: rs(5_000),
			importId: 'imp_wrong',
		};
		const lines = new MongoBankStatementRepository();
		await lines.insertLines([
			BankLine.parse({
				...wrong,
				id: 'bl_wrong',
				bankAccountId: shop.bankId,
				balancePaise: null,
				key: 'k_wrong',
				status: 'unmatched',
				match: null,
				createdAt: new Date().toISOString(),
			}),
		]);
		const { line } = await oneWithItsLine('accounts.bank_line.remove', () =>
			at(StatementLineRemovalService).remove(shop.bankId, 'bl_wrong', owner),
		);
		expect(line).toMatchObject({ actorUserId: OWNER_ID, entityId: 'bl_wrong', metadata: wrong });
		expect(await lines.line('bl_wrong')).toBeNull();
	});

	it('a return withdrawn, received and checked, and the credit note it makes, changes and deletes', async () => {
		await new MongoProductRepository().save(
			Product.parse({
				id: 'p_1',
				type: 'simple',
				sku: 'ST-1',
				title: { en: 'Tant Saree' },
				slug: 'tant-saree',
				basePriceINR: 1_500,
				status: 'live',
				hsnCode: '520852',
			}),
		);
		await new MongoProductVariantRepository().save(
			ProductVariant.parse({
				id: 'v_1',
				productId: 'p_1',
				sku: 'ST-1',
				status: 'live',
				optionSelections: [{ attributeCode: 'base', termCode: 'base' }],
				optionSelectionHash: 'base',
				isBaseVariant: true,
				priceINR: 1_500,
				stock: { tracked: true, quantity: 100, held: 0 },
			}),
		);
		await LocationStockModel.create({
			_id: `v_1:${shop.storeId}`,
			variantId: 'v_1',
			productId: 'p_1',
			locationId: shop.storeId,
			onHand: 100,
			held: 0,
			reserved: 0,
			updatedAt: `${TODAY}T06:00:00.000Z`,
		} as never);
		const order = 'returned';
		await shop.order(order, await shop.business(), 1_500, false);
		await OrderModel.updateOne({ _id: order }, { $set: { 'lines.0.unitCostINR': 900 } });
		await shop.invoice(order);
		await new MongoShipmentRepository().save(
			Shipment.parse({
				id: `shp_${order}`,
				orderId: order,
				number: `ST-${order}/P1`,
				lineIds: [`${order}_1`],
				mode: 'manual',
				courierName: 'Hand delivery',
				trackingNumber: 'HD 1',
				status: 'delivered',
				shippedOn: TODAY,
				deliveredOn: TODAY,
				createdAt: `${TODAY}T06:00:00.000Z`,
				createdBy: null,
			}),
		);
		shop.today('2026-11-22');
		const ask = () =>
			at(ReturnsController).start(
				order,
				ReturnStart.parse({
					lines: [{ lineId: `${order}_1`, quantity: 1 }],
					reason: 'damaged_on_arrival',
					how: 'pickup',
					refundTo: 'original_payment',
					note: '',
				}),
				owner,
			);
		const returns = at(ReturnsService);
		const first = await ask();
		const reason = 'The customer keeps it';
		const withdrawn = await oneWithItsLine('returns.withdraw', () =>
			returns.step(first.id, { to: 'cancelled', reason }, OWNER_ID),
		);
		expect(withdrawn.done.status).toBe('cancelled');
		expect(withdrawn.line).toMatchObject({ entityId: first.id, metadata: { number: first.number, reason } });

		const entry = await ask();
		const received = await oneWithItsLine('returns.step', () =>
			returns.step(entry.id, { to: 'received' }, OWNER_ID),
		);
		expect(received.line.metadata).toEqual({ from: 'asked', to: 'received' });
		await returns.check(
			entry.id,
			ReturnCheck.parse({ lines: [{ lineId: `${order}_1`, outcome: 'restock', note: '' }] }),
			OWNER_ID,
		);
		const { done, line } = await oneWithItsLine('creditNote.draft', () => returns.fromReturn(entry.id, OWNER_ID));
		expect(done).toMatchObject({ status: 'draft', returnId: entry.id });
		expect(line).toMatchObject({ actorUserId: OWNER_ID, entityId: done.id, metadata: { from: entry.number } });

		const changed = await oneWithItsLine('creditNote.save', () =>
			returns.saveDraft(done.id, { version: done.version, lines: [], reason: 'Torn border' }, OWNER_ID),
		);
		expect(changed.done.reason).toBe('Torn border');
		expect(changed.line.diffs).toMatchObject([{ field: 'reason', after: 'Torn border' }]);

		// The draft and the return's link to it go together: the return can make its next one.
		await oneWithItsLine('creditNote.delete', () => returns.deleteDraft(done.id, OWNER_ID));
		expect((await returns.getReturn(entry.id)).creditNoteId).toBeNull();
		await expect(returns.creditNote(done.id)).rejects.toThrow('credit_note_not_found');
	});
});
