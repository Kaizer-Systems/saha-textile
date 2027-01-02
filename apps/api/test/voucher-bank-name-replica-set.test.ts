import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose } from '@saha-textile/adapters-db-mongo';
import {
	LedgerWrite,
	PartyOpeningPayWrite,
	PartyOpeningWrite,
	type PaymentVoucher,
	SelfInvoicePayWrite,
	SelfInvoiceWrite,
	SupplierAdvanceWrite,
	SupplierPaymentWrite,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DocumentFormatsService } from '../src/documents/document-formats.service';
import { SupplierPrepaymentsService } from '../src/expense-bills/supplier-prepayments';
import { LedgerService } from '../src/ledger/ledger.service';
import { PartyOpeningsService } from '../src/party-openings/party-openings.service';
import { PaymentVouchersController } from '../src/self-invoices/self-invoices.controller';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { bootOn, canRun, key, OWNER_ID, owner, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * A payment voucher prints the bank it left from as that bank was called when the voucher was made, whichever of the five
 * places made it; the ledger renamed afterwards changes no reprint.
 *
 *   MONGODB_URI=… RUN_DB_IT=1 MONGODB_DB_NAME=saha_textile_voucher_bank_test pnpm --filter @saha-textile/api exec vitest run test/voucher-bank-name-replica-set.test.ts
 */
const DATABASE = 'saha_textile_voucher_bank_test';
const TODAY = '2026-11-20';
const paid = { paidOn: TODAY, mode: 'bank_transfer' as const, reference: 'UTR 1' };

describe.skipIf(!canRun())('the bank a payment voucher names', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	const at = <T>(type: abstract new (...args: never[]) => T): T => service(app, type);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
		await shop.switches({ business_set_off: true });
		await addCatalogue();
		shop.today(TODAY);
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	const bank = async () => {
		const ledger = (await at(LedgerService).chart()).ledgers.find(({ id }) => id === shop.bankId);
		if (!ledger) throw new Error('no bank ledger');
		return ledger;
	};
	const rename = async (name: string) => {
		const { groupId, updatedAt } = await bank();
		await at(LedgerService).saveLedger(
			shop.bankId,
			LedgerWrite.parse({ name, groupId, expectedUpdatedAt: updatedAt }),
			OWNER_ID,
		);
	};
	/** How the voucher's own PDF says it was paid; the worker that draws it is not part of this. */
	const printed = async (id: string) => {
		const drawn = vi.spyOn(at(DocumentFormatsService), 'renderActive').mockResolvedValue(new Uint8Array());
		const reply = { header: vi.fn().mockReturnThis(), send: vi.fn().mockReturnThis() };
		await at(PaymentVouchersController).pdf(id, reply as never, owner);
		const data = drawn.mock.lastCall?.[1];
		drawn.mockRestore();
		return data?.values['method'];
	};

	const MAKERS: Record<string, () => Promise<PaymentVoucher>> = {
		'an expense bill': async () => {
			const bill = await shop.bill(await shop.business(), 1_000, '2026-11-02');
			return (await shop.payBill(bill.id, 500, TODAY)).voucher;
		},
		'a supplier paid ahead': async () =>
			at(SupplierPrepaymentsService).payAdvance(
				await shop.business(),
				SupplierAdvanceWrite.parse({ ...paid, amountINR: 300, requestKey: key() }),
				{ id: shop.bankId },
				owner,
			),
		'a bill from before the books': async () => {
			const business = await shop.business();
			const openings = at(PartyOpeningsService);
			const bill = await openings.add(
				business,
				PartyOpeningWrite.parse({
					requestKey: key(),
					side: 'payable',
					kind: 'bill',
					number: 'OLD/1',
					date: '2026-02-10',
					dueOn: '2026-02-25',
					amountINR: 1_000,
				}),
				owner,
			);
			const pay = PartyOpeningPayWrite.parse({ ...paid, amountINR: 400, version: bill.version });
			return (await openings.pay(business, bill.id, pay, owner)).voucher;
		},
		'a self-invoice': async () => {
			const invoices = at(SelfInvoicesService);
			const draft = await invoices.create(
				SelfInvoiceWrite.parse({
					supplierId: await shop.business({ kind: 'unregistered', gstin: null }),
					ruleKey: 'shop_rent',
					forMonth: '2026-11',
					receivedOn: '2026-11-05',
					taxableINR: 2_000,
					locationId: shop.storeId,
				}),
				owner,
			);
			const issued = await invoices.issue(draft.id, draft.version, owner);
			const pay = SelfInvoicePayWrite.parse({ ...paid, amountINR: 500, version: issued.version });
			return (await invoices.pay(issued.id, pay, owner)).voucher;
		},
		'a stock bill': async () => {
			const { entry } = await buy(app, {
				supplierId: await shop.business(),
				locationId: shop.storeId,
				number: 'P/1',
				date: '2026-11-02',
				lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 10, unitPriceINR: 100 }],
			});
			const pay = SupplierPaymentWrite.parse({ ...paid, amountINR: 350 });
			return (await at(SelfInvoicesService).payPurchaseEntry(entry.id, pay, owner)).voucher;
		},
	};

	it.each(Object.entries(MAKERS))('is the one it was called when it paid %s', async (_what, make) => {
		const { name } = await bank();
		const voucher = await make();
		expect(voucher).toMatchObject({ paidFromLedgerId: shop.bankId, paidFromName: name });
		const before = await printed(voucher.id);
		expect(before).toBe(`Bank transfer, from ${name}`);
		await rename(`${name} (old)`);
		expect(await printed(voucher.id)).toBe(before);
	});

	it('is today’s for a voucher from before the name was kept', async () => {
		const voucher = await (MAKERS['a supplier paid ahead'] as () => Promise<PaymentVoucher>)();
		await getMongoose()
			.connection.collection('paymentVouchers')
			.updateOne({ _id: voucher.id as never }, { $unset: { paidFromName: '' } });
		await rename('HDFC main account');
		expect(await printed(voucher.id)).toBe('Bank transfer, from HDFC main account');
	});
});
