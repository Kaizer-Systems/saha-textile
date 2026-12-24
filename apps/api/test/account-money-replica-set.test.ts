import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	DATA_MIGRATIONS,
	IssuedNumberModel,
	LedgerEntryModel,
	MongoAdminOrderRepository,
	MongoBusinessRepository,
	MongoLedgerRepository,
	MongoOrderPaymentRepository,
	MongoTransactionManager,
	OrderModel,
} from '@saha-textile/adapters-db-mongo';
import {
	BusinessWrite,
	LedgerEntry,
	ManualPaymentWrite,
	MoneyLandingWrite,
	OpenOrderClose,
	Order,
	OrderPayment,
	ReceiptBounced,
	SetOffWrite,
	type OrderPayment as Payment,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { OpenOrdersService } from '../src/admin-orders/open-orders.service';
import { ReceiptUndoService } from '../src/admin-orders/receipt-undo.service';
import { CompanyService } from '../src/company/company.service';
import { InvoicesService } from '../src/invoicing/invoices.service';
import { MoneyLandingService } from '../src/ledger/money-landing';
import { BusinessesService } from '../src/orders-setup/businesses.service';
import { ShippingAdminService } from '../src/shipping/shipping-admin.service';
import { bootOn, canRun, key, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';

/**
 * A business's account and the money of its orders (R1-02, R1-12, R1-27, R1-28), on the whole API: the account asks for
 * what its orders owe, whoever recorded a payment and whenever, before the tax invoice and after it; two orders at once
 * never both pass one credit limit; a set-off and its reversal pressed twice are made once. Release step 0117 brings an
 * account written by the old rules to the same figures.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_account_money_test pnpm --filter @saha-textile/api exec vitest run test/account-money-replica-set.test.ts
 */
const DATABASE = 'saha_textile_account_money_test';
const DAY = '2026-11-10';
const ACTOR = { id: OWNER_ID, name: 'Owner' } as never;
const address = {
	fullName: 'Nila Traders',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	stateCode: '19',
	postalCode: '700016',
	country: 'IN',
};
const run = async (id: string) => (await DATA_MIGRATIONS.find((row) => row.id.startsWith(id))?.up()) as string;
const step = () => run('0117');

describe.skipIf(!canRun())('a business’s account and its orders’ money', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	let storeId = '';
	const orders = new MongoAdminOrderRepository();
	const payments = new MongoOrderPaymentRepository();
	const ledger = new MongoLedgerRepository();
	const tx = new MongoTransactionManager();

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		// The RETAIL zone, which every business belongs to until it is given another.
		await run('0010');
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${DAY}T06:00:00.000Z`));
		const made = await oneStore(app, '2026-04-01');
		storeId = made.storeId;
		await service(app, CompanyService).saveFeatures({ tax_invoices: true }, OWNER_ID, true, null);
		await service(app, MoneyLandingService).save(
			MoneyLandingWrite.parse({ receivedByBank: made.bankId }),
			OWNER_ID,
		);
		// One parcel to Kolkata costs ₹2,000, whatever the shipping rules say.
		vi.spyOn(service(app, ShippingAdminService), 'tryCart').mockResolvedValue({
			status: 'priced',
			zone: 'domestic',
			amountINR: 2_000,
			groups: [],
			lines: [],
		} as never);
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	const minute = () => vi.setSystemTime(new Date(Date.now() + 60_000));
	const business = async (creditLimitINR = 500_000) =>
		(
			await service(app, BusinessesService).create(
				BusinessWrite.parse({
					legalName: 'Nila Traders',
					businessType: 'other',
					kind: 'unregistered',
					stateCode: '19',
					registeredAddress: { line: '10 Sample Street', city: 'Kolkata', pin: '700016' },
					sellsToUs: false,
					customer: { zoneId: 'zone_retail', creditLimitINR, creditDays: 30 },
				}),
				OWNER_ID,
				true,
				true,
			)
		).id;
	/** An order of one ₹20,000 saree, kept open. */
	const open = async (id: string, businessId: string) => {
		await orders.create(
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
						unitPriceINR: 20_000,
						unitPricePaid: 20_000,
						lineTotalINR: 20_000,
						lineTotalPaid: 20_000,
						held: true,
						fromLocationId: storeId,
						tax: { hsn: '520852' },
					},
				],
				subtotalINR: 20_000,
				subtotalPaid: 20_000,
				totalINR: 20_000,
				totalPaid: 20_000,
				status: 'open',
				paymentStatus: 'unpaid',
				placedWith: 'keepOpen',
				channel: 'admin',
				shipsFromLocationId: storeId,
				buyer: { kind: 'business', businessId, name: 'Nila Traders' },
				addresses: { billing: address, delivery: address },
				createdAt: `${DAY}T05:00:00.000Z`,
			}),
			null,
		);
	};
	const order = async (id: string) => (await orders.findById(id)) as Order;
	const pay = async (id: string, amountINR: number) => {
		minute();
		await service(app, AdminOrdersService).recordPayment(
			id,
			ManualPaymentWrite.parse({
				method: 'bankTransfer',
				amountINR,
				reference: `UTR ${key()}`,
				receivedOn: DAY,
				revision: (await order(id)).revision,
			}),
			ACTOR,
		);
		return (await payments.listByOrder(id)).at(-1)?.id as string;
	};
	/** A payment as our payment link, the pay page's wallet and held money record it: saved, then the order's money. */
	const recorded = async (id: string, over: Partial<Payment>) => {
		minute();
		const now = new Date().toISOString();
		await tx.withTransaction(async (context) => {
			await payments.save(
				OrderPayment.parse({
					id: `pay_${key()}`,
					orderId: id,
					method: 'gateway',
					state: 'received',
					amountINR: 0,
					currency: 'INR',
					amount: over.amountINR ?? 0,
					reference: null,
					receivedOn: DAY,
					recordedBy: null,
					recordedAt: now,
					...over,
				}),
				context,
			);
			const at = await order(id);
			await service(app, AdminOrdersService).settle(at, at.revision, ACTOR, now, context, { kind: 'payment' });
		});
	};
	const close = async (id: string) => {
		minute();
		await service(app, OpenOrdersService).close(
			id,
			OpenOrderClose.parse({ then: 'toAccount', revision: (await order(id)).revision }),
			ACTOR,
		);
	};
	const invoice = async (id: string) => {
		minute();
		await OrderModel.updateOne({ _id: id }, { $set: { status: 'packed' } });
		await service(app, InvoicesService).issueBeforeDispatch(await order(id), OWNER_ID);
	};
	const account = (businessId: string) => ledger.balance(businessId, 'receivable');
	const due = async (id: string) => (await order(id)).balance?.dueINR;

	it('asks only for the rest of an order part paid before it went on account, and follows every payment after', async () => {
		const biz = await business();
		await open('first', biz);
		await pay('first', 10_000);
		await close('first');
		expect([await due('first'), await account(biz)]).toEqual([12_000, 12_000]);
		await invoice('first');
		expect([await due('first'), await account(biz)]).toEqual([12_000, 12_000]);

		await recorded('first', { method: 'gateway', amountINR: 5_000 });
		await recorded('first', { method: 'wallet', amountINR: 1_000 });
		expect([await due('first'), await account(biz)]).toEqual([6_000, 6_000]);

		const cheque = await pay('first', 6_000);
		expect([await due('first'), await account(biz)]).toEqual([0, 0]);
		minute();
		await service(app, ReceiptUndoService).paymentBounced(
			'first',
			cheque,
			ReceiptBounced.parse({ returnedOn: DAY, reason: 'Funds insufficient' }),
			owner,
			ACTOR,
		);
		expect([await due('first'), await account(biz)]).toEqual([6_000, 6_000]);
	});

	it('takes one of two orders at once when the credit limit has room for one', async () => {
		const biz = await business(30_000);
		await open('left', biz);
		await open('right', biz);
		const results = await raceAtOnce(2, (index: number) => close(index ? 'right' : 'left'));
		expect(results.filter((result: { ok: boolean }) => result.ok)).toHaveLength(1);
		expect(await account(biz)).toBe(22_000);
	});

	it('settles a business’s receipt only against its orders on account', async () => {
		const biz = await business();
		await open('apart', biz);
		await pay('apart', 1_000);
		await open('charged', biz);
		await close('charged');
		expect((await orders.listOpenOnAccount(biz)).map((row) => row.orderId)).toEqual(['charged']);
	});

	it('records a set-off once however often it is sent, and never more than the account holds', async () => {
		const biz = await business();
		const saved = (await new MongoBusinessRepository().findById(biz)) as NonNullable<
			Awaited<ReturnType<MongoBusinessRepository['findById']>>
		>;
		await new MongoBusinessRepository().save(
			{
				...saved,
				setOff: {
					mode: 'agreement',
					reference: 'Letter 1',
					signedOn: '2026-04-01',
					validUntil: null,
					mediaId: 'med_1',
				},
			},
			saved.revision,
		);
		const row = (side: 'receivable' | 'payable') =>
			LedgerEntry.parse({
				id: `led_${side}`,
				businessId: biz,
				side,
				kind: 'openingBalance',
				amountINR: 1_000,
				documentType: 'opening',
				documentId: `opening_${side}`,
				at: `${DAY}T05:00:00.000Z`,
				by: OWNER_ID,
			});
		await ledger.append(row('receivable'));
		await ledger.append(row('payable'));
		const businesses = service(app, BusinessesService);
		const setOff = (requestKey: string, amountINR: number) =>
			businesses.recordSetOff(
				biz,
				SetOffWrite.parse({
					requestKey,
					amountINR,
					basis: { kind: 'standingAgreement' },
					note: 'Agreed set-off',
				}),
				OWNER_ID,
			);
		// A-34: the app enters no set-off in the books, so it refuses one, agreement or not: neither account moves and no
		// journal number is taken.
		const numbers = await IssuedNumberModel.countDocuments({});
		const refused = await raceAtOnce(2, () => setOff(key(), 400));
		for (const result of refused)
			expect(result).toMatchObject({
				ok: false,
				error: { response: { issues: [{ code: 'setoff_not_in_books' }] } },
			});
		expect([await account(biz), await ledger.balance(biz, 'payable')]).toEqual([1_000, 1_000]);
		expect(await IssuedNumberModel.countDocuments({})).toBe(numbers);

		Object.assign(businesses, { setOffBooks: { enter: async () => undefined } });
		const one = key();
		const same = await raceAtOnce(2, () => setOff(one, 400));
		expect(same.every((result: { ok: boolean }) => result.ok)).toBe(true);
		expect(await account(biz)).toBe(600);
		await expect(setOff(one, 500)).rejects.toMatchObject({
			response: { issues: [{ code: 'setoff_already_recorded' }] },
		});
		// Two forms, each with room on its own: one is recorded, the other is told what is left.
		const both = await raceAtOnce(2, () => setOff(key(), 600));
		expect(both.filter((result: { ok: boolean }) => result.ok)).toHaveLength(1);
		expect([await account(biz), await ledger.balance(biz, 'payable')]).toEqual([0, 0]);

		const documentId = (await setOffDocument(biz, -400)) as string;
		const undone = await raceAtOnce(2, () =>
			businesses.reverseSetOff(biz, documentId, 'Entered on the wrong business', OWNER_ID),
		);
		expect(undone.filter((result: { ok: boolean }) => result.ok)).toHaveLength(1);
		expect([await account(biz), await ledger.balance(biz, 'payable')]).toEqual([400, 400]);
	});
	const setOffDocument = async (businessId: string, amountINR: number) =>
		(await LedgerEntryModel.findOne({ businessId, kind: 'setOff', side: 'receivable', amountINR }).lean())
			?.documentId;

	it('release step 0117 brings an account the old rules wrote to its orders’ money, once', async () => {
		const biz = await business();
		await open('old', biz);
		await pay('old', 10_000);
		await close('old');
		// What the old code left: a hold of what was due and nothing for the ₹10,000.
		await LedgerEntryModel.deleteMany({ businessId: biz, documentType: 'payment' });
		await LedgerEntryModel.updateOne({ businessId: biz, kind: 'orderOnAccount' }, { $set: { amountINR: 12_000 } });
		const said = await step();
		expect(said).toBe(
			'brought the accounts of 1 order to their payments: order ST-old: ₹-10000.00 on the account, ₹10000.00 more held of the credit limit',
		);
		expect(await account(biz)).toBe(12_000);
		await invoice('old');
		expect([await due('old'), await account(biz)]).toEqual([12_000, 12_000]);
		// The same order found after its invoice: only the payment's row is missing then.
		await LedgerEntryModel.deleteMany({ businessId: biz, documentType: 'payment' });
		expect(await step()).toContain('order ST-old: ₹-10000.00 on the account');
		expect(await account(biz)).toBe(12_000);
		expect(await step()).toBe('every business’s account already says what its orders’ payments come to');
	});
});
