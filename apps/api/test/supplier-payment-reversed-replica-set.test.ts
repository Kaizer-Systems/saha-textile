import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	BankAccountWrite,
	MoneyLandingWrite,
	type PaymentVoucher,
	PaymentVoucherCancel,
	PurchaseEntryWrite,
	PurchaseGoodsCheck,
	SupplierPaymentWrite,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { BanksService } from '../src/banks/banks.service';
import { MoneyLandingService } from '../src/ledger/money-landing';
import { TdsService } from '../src/ledger/tds.service';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { warningKey } from '../src/purchasing/purchase-entry-builder';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { bootOn, type Books, canRun, gstin, key, OWNER_ID, owner, refusal, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneStore, supplierOf } from './accuracy/one-store';

/**
 * A supplier's payment and the voucher issued with it (R5-07), on the real books: reversed on the purchase entry's page
 * or cancelled on the voucher's, by one press or several at the same moment, both go together. The books, the bill and
 * the TDS total paid so far stand as before the payment, and the money goes back once.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s36_pay_test -- pnpm --filter @saha-textile/api exec vitest run test/supplier-payment-reversed-replica-set.test.ts
 */
const DATABASE = 'saha_textile_s36_pay_test';
const TODAY = '2026-07-10';

describe.skipIf(!canRun())('a supplier’s payment reversed with its voucher', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let supplierId = '';
	let entryId = '';
	const entries = () => service(app, PurchaseEntriesService);
	const papers = () => service(app, SelfInvoicesService);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${TODAY}T06:00:00.000Z`));
		const company = await oneStore(app, '2026-04-01', 'partnership');
		({ books } = company);
		await service(app, MoneyLandingService).save(
			MoneyLandingWrite.parse({
				receivedByBank: company.bankId,
				paidByBank: company.bankId,
				paidInCash: books.ledgerId('Cash'),
				expectedUpdatedAt: null,
			}),
			OWNER_ID,
		);
		await addCatalogue();
		const pan = 'AABCW1234K';
		supplierId = (await supplierOf(app, 'Weavers', { kind: 'regular', gstin: gstin('19', pan), pan })).id;
		// 10 kurtas at 1,000 and 5%: a bill of 10,500.
		const entry = await entries().create(
			PurchaseEntryWrite.parse({
				supplierId,
				billNumber: 'W/1',
				billDate: '2026-07-01',
				goodsReceivedOn: '2026-07-01',
				locationId: company.storeId,
				printedTotalINR: 10_500,
				lines: [{ variantId: CATALOGUE.kurta.variantId, quantity: 10, unitPriceINR: 1_000, gstRatePct: 5 }],
			}),
			owner,
		);
		entryId = entry.id;
		await entries().checkGoods(
			entryId,
			PurchaseGoodsCheck.parse({
				lines: entry.lines.map(({ lineId, quantity }) => ({
					lineId,
					accepted: quantity,
					damaged: 0,
					missing: 0,
				})),
			}),
			owner,
		);
		const { warnings } = await entries().postPreview(entryId, owner);
		await entries().post(
			entryId,
			{ acceptWarningCodes: warnings.map(warningKey), requestKey: `post-${key()}` },
			owner,
		);
	}, 180_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	const pay = async (amountINR: number, more: Record<string, unknown> = {}) =>
		(
			await papers().payPurchaseEntry(
				entryId,
				SupplierPaymentWrite.parse({
					amountINR,
					paidOn: '2026-07-05',
					mode: 'bank_transfer',
					reference: 'UTR 9',
					...more,
				}),
				owner,
			)
		).voucher;
	const onTheEntry = (voucher: PaymentVoucher) =>
		entries().reversePayment(entryId, voucher.supplierPaymentId as string, 'Bounced cheque', OWNER_ID);
	const onTheVoucher = (voucher: PaymentVoucher) =>
		papers().cancelPaymentVoucher(voucher.id, PaymentVoucherCancel.parse({ reason: 'Bounced cheque' }), owner);
	/** What TDS counts as paid to them this year, up to today. */
	const paidThisYear = async () =>
		(await service(app, TdsService).work({ key: 'contractor_other_payment', baseINR: 1 }, supplierId, TODAY)).paid
			.year;
	const stands = async () => ({
		books: await books.trial(TODAY),
		paidINR: (await entries().get(entryId, owner)).paidINR,
		tds: await paidThisYear(),
	});

	type Press = (voucher: PaymentVoucher) => Promise<unknown>;
	const together = (voucher: PaymentVoucher, ...presses: Press[]) =>
		raceAtOnce<unknown>(presses.length, (index: number) => (presses[index] as Press)(voucher));
	const inTurn = async (voucher: PaymentVoucher, ...presses: Press[]) => {
		const runs: { ok: boolean }[] = [];
		for (const press of presses)
			runs.push(
				await press(voucher).then(
					() => ({ ok: true }),
					() => ({ ok: false }),
				),
			);
		return runs;
	};

	it.each([
		['on the entry’s page, and once only', inTurn, [onTheEntry, onTheVoucher]],
		['on the voucher’s page, and once only', inTurn, [onTheVoucher, onTheEntry]],
		['once when pressed three times together on the entry’s page', together, [onTheEntry, onTheEntry, onTheEntry]],
		['once when pressed on both pages together', together, [onTheEntry, onTheVoucher]],
	] as const)(
		'goes back %s',
		async (_how, run, presses) => {
			// Another payment stands throughout, with its own voucher.
			const kept = await pay(1_050);
			const before = await stands();
			const voucher = await pay(5_250);
			expect(voucher.number).toMatch(/^SP\//);
			expect(await stands()).toMatchObject({ paidINR: before.paidINR + 5_250, tds: before.tds + 5_000 });

			const runs = await run(voucher, ...presses);
			expect(runs.filter(({ ok }) => ok)).toHaveLength(1);
			expect(await stands()).toEqual(before);
			const cancelled = await papers().paymentVoucher(voucher.id);
			expect(cancelled).toMatchObject({
				status: 'cancelled',
				cancelledBy: OWNER_ID,
				cancelReason: 'Bounced cheque',
				reversalVoucherId: expect.stringMatching(/.+/),
			});
			expect((await papers().paymentVoucher(kept.id)).status).toBe('paid');
			await onTheEntry(kept);
		},
		60_000,
	);

	/**
	 * Two banks, HDFC the one "Where money lands" pays from. ₹4,000 of the bill leaves SBI by UPI: SBI holds 4,000 less,
	 * HDFC the same as before, the supplier is owed 4,000 less; reversed, all three stand as they did.
	 */
	it('leaves the bank it names, not the one set, and comes back to it', async () => {
		const sbi = await service(app, BanksService).add(
			BankAccountWrite.parse({
				kind: 'current',
				ifsc: 'SBIN0000001',
				bankName: 'State Bank of India',
				holder: 'Saha Textile',
				number: '30200087654321',
				shortName: 'SBI current account',
			}),
			owner,
		);
		await books.load();
		const before = await books.trial(TODAY);
		expect(await refusal(pay(4_000))).toBe('payment_choose_bank_ledger');
		expect(await refusal(pay(4_000, { paidFromLedgerId: books.ledgerId('Cash') }))).toBe(
			'payment_needs_a_bank_ledger',
		);
		expect(await books.trial(TODAY)).toEqual(before);
		const voucher = await pay(4_000, { mode: 'upi', paidFromLedgerId: sbi.ledgerId });
		expect(voucher.paidFromLedgerId).toBe(sbi.ledgerId);
		const paid = await books.trial(TODAY);
		const moved = Object.fromEntries(
			[...new Set([...Object.keys(before), ...Object.keys(paid)])]
				.map((name) => [name, (paid[name] ?? 0) - (before[name] ?? 0)] as const)
				.filter(([, change]) => change !== 0),
		);
		// In paise: what is owed to suppliers falls by what left SBI, and nothing else moves.
		expect(moved).toEqual({ 'SBI current account': -400_000, Suppliers: 400_000 });
		expect(Object.values(paid).reduce((sum, value) => sum + value, 0)).toBe(0);
		await onTheEntry(voucher);
		expect(await books.trial(TODAY)).toEqual(before);
	}, 60_000);
});
