import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CustomerModel,
	MongoEmployeeRepository,
	MongoGeneralLedgerRepository,
	MongoOrderPaymentRepository,
	MongoSelfInvoiceRepository,
	MongoWalletRepository,
	PayrollRunModel,
	SelfInvoiceModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdvanceGive,
	type CashBox,
	CashSettingsWrite,
	CashSettleWrite,
	CreditNoteRefundWrite,
	EmployeeWrite,
	JournalVoucherWrite,
	Order,
	OrderPayment,
	PriceAdjustmentWrite,
	SelfInvoiceWrite,
} from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { CashService } from '../src/cash/cash.service';
import { PaymentDisputesService } from '../src/disputes/payment-disputes.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { PayrollAdvancesService } from '../src/payroll/payroll-advances.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { CreditNotesController, ReturnsController } from '../src/returns/returns.controller';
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
					expectedUpdatedAt: settings.updatedAt,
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

	it('holds what a refund puts into the wallet at the moment a dispute is reported', async () => {
		const id = 'disputed_1';
		const address = {
			fullName: 'Priya Sharma',
			line1: '10 Sample Street',
			city: 'Kolkata',
			state: 'West Bengal',
			stateCode: '19',
			postalCode: '700016',
			country: 'IN',
		};
		await CustomerModel.create({
			_id: 'cus_1',
			email: 'priya@example.test',
			displayName: 'Priya Sharma',
			status: 'active',
		} as never);
		await shop.orders.create(
			Order.parse({
				id,
				orderNumber: `ST-${id}`,
				currency: 'INR',
				lines: [
					{
						lineId: `${id}_1`,
						productId: 'p_1',
						variationId: 'v_1',
						title: { en: 'Tant Saree' },
						sku: 'ST-1',
						quantity: 1,
						unitPriceINR: 2_100,
						unitPricePaid: 2_100,
						lineTotalINR: 2_100,
						lineTotalPaid: 2_100,
						held: true,
						fromLocationId: shop.storeId,
						tax: { hsn: '520852' },
					},
				],
				subtotalINR: 2_100,
				subtotalPaid: 2_100,
				totalINR: 2_100,
				totalPaid: 2_100,
				status: 'packed',
				paymentStatus: 'paid',
				channel: 'shop',
				shipsFromLocationId: shop.storeId,
				buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
				addresses: { billing: address, delivery: address },
				createdAt: new Date().toISOString(),
			}),
			null,
		);
		await new MongoOrderPaymentRepository().save(
			OrderPayment.parse({
				id: `pay_${id}`,
				orderId: id,
				method: 'gateway',
				state: 'received',
				amountINR: 2_100,
				currency: 'GBP',
				amount: 20,
				reference: `CAP${id}`,
				gateway: { id: 'paypal', attemptId: `att_${id}`, reference: `CAP${id}`, requestId: null },
				receivedOn: TODAY,
				receiptNumber: null,
				recordedBy: null,
				recordedAt: `${TODAY}T06:00:00.000Z`,
			}),
		);
		await shop.invoice(id);
		const note = await at(ReturnsController).priceAdjustment(
			id,
			PriceAdjustmentWrite.parse({
				lines: [{ lineId: `${id}_1`, lowerByINR: 500 }],
				reason: 'A pulled thread',
				refundTo: 'original_payment',
			}),
			owner,
		);
		await at(CreditNotesController).issue(note.id, { version: note.version }, owner);
		const refund = () =>
			at(CreditNotesController).refund(note.id, CreditNoteRefundWrite.parse({ how: 'wallet' }), owner);
		const notice = () =>
			at(PaymentDisputesService).draft({
				gateway: 'paypal',
				caseId: 'PP-1',
				paymentReference: `CAP${id}`,
				amount: 20,
				currency: 'GBP',
				reason: 'Not received',
				kind: 'dispute',
				source: 'webhook',
				openedOn: TODAY,
			});
		const wallet = new MongoWalletRepository();
		meanwhile(MongoWalletRepository.prototype, 'takeTurn', 'before', refund);

		// The refund moved the order, so nothing of the first notice is kept; the gateway sends it again.
		await expect(notice()).rejects.toThrow('was changed by another save');
		expect([await wallet.balance('cus_1'), await wallet.held('cus_1')]).toEqual([500, 0]);
		expect(await notice()).toMatchObject({ status: 'draft', walletHeldINR: 500 });
		expect(await wallet.held('cus_1')).toBe(500);
	});

	it('lets one of two months take a staff advance, of two people approving at the same moment', async () => {
		await shop.switches({ payroll: true });
		const payroll = at(PayrollService);
		const attendance = at(AttendanceDaysService);
		const asha = await payroll.createEmployee(
			EmployeeWrite.parse({
				name: 'Asha Das',
				locationId: shop.storeId,
				joinedOn: '2026-09-01',
				pfOn: false,
				esiOn: false,
				structure: { basic: 10_000, special: 10_000 },
			}),
		);
		await at(PayrollAdvancesService).give(
			asha.id,
			AdvanceGive.parse({
				amountINR: 2_000,
				givenOn: '2026-09-10',
				ledgerId: shop.bankId,
				perMonthINR: 2_000,
				version: asha.version,
			}),
			owner,
		);
		const worked = [
			{ month: '2026-09', days: 30 },
			{ month: '2026-10', days: 31 },
		];
		for (const { month, days } of worked) {
			for (let day = 1; day <= days; day += 1)
				await attendance.markEveryone(owner, shop.storeId, `${month}-${String(day).padStart(2, '0')}`, {
					status: 'present',
					reason: 'Full attendance',
				});
			await attendance.lock(owner, month);
		}
		const approve = async (month: string) => {
			const { version } = await payroll.prepare(month);
			return payroll.step(month, { to: 'approved', bankLedgerId: null, paidOn: null, version }, owner);
		};
		// October is worked out while September has no run, so each asks for the whole ₹2,000.
		meanwhile(MongoEmployeeRepository.prototype, 'get', 'before', () => approve('2026-09'));

		expect(await refusal(approve('2026-10'))).toBe('payroll_advance_over');
		const runs = await PayrollRunModel.find({}).sort({ month: 1 }).lean();
		expect(runs.map(({ month, status }) => [month, status])).toEqual([
			['2026-09', 'approved'],
			['2026-10', 'draft'],
		]);
	});
});
