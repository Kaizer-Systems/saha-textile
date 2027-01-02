import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	InventoryCostLayerModel,
	LocationStockModel,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoTaxInvoiceRepository,
	OrderModel,
	ProductVariantModel,
} from '@saha-textile/adapters-db-mongo';
import { EWayBillWrite, Product, ProductVariant, StatusChangeWrite, YearTurnoverWrite } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { AdminOrdersController } from '../src/admin-orders/admin-orders.controller';
import { CompanyService } from '../src/company/company.service';
import { CounterPaperService } from '../src/counter/counter-paper.service';
import { EDocsService } from '../src/edocs/edocs.service';
import { bootOn, canRun, gstin, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { ONE_STORE_GSTIN } from './accuracy/one-store';
import { TwoAccounts } from './accuracy/two-accounts';
import { EVERY_GST_YEAR } from './einvoice-law-stubs';

/**
 * While nobody can say yet whether the law asks for e-invoices (years of turnover still to confirm), an ordinary sale
 * to a business goes through untouched, on the whole API and the replica set: the tax invoice is issued, the e-way bill
 * is asked for as before and the order is shipped. Only somebody who presses for an e-invoice hears which answer is
 * missing. The same sale is made under each answer, so a step that starts to read the answer shows here.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/einvoice-unknown-sale-replica-set.test.ts
 */
const DATABASE = 'saha_textile_einvoice_unknown_test';
const TODAY = '2026-12-21';

describe.skipIf(!canRun())('a sale while the e-invoice answer is not known', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let businessId = '';
	let made = 0;
	const at = () => service(app, AdminOrdersController);
	const portal = vi.fn();

	beforeAll(async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		app = await bootOn(DATABASE);
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
		businessId = await shop.business({}, null);
		await new MongoProductRepository().save(
			Product.parse({
				id: 'p_1',
				type: 'simple',
				sku: 'ST-1',
				title: { en: 'Tant Saree' },
				slug: 'tant-saree',
				basePriceINR: 2_100,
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
				priceINR: 2_100,
				stock: { tracked: true, quantity: 20, held: 0 },
			}),
		);
		// Twenty on the shelf, each kept for one of the orders below (saving a variant never writes what is kept).
		await ProductVariantModel.updateOne({ _id: 'v_1' }, { $set: { 'stock.reserved': 20 } });
		await LocationStockModel.create({
			_id: `v_1:${shop.storeId}`,
			variantId: 'v_1',
			productId: 'p_1',
			locationId: shop.storeId,
			onHand: 20,
			held: 0,
			reserved: 20,
			updatedAt: new Date().toISOString(),
		} as never);
		await InventoryCostLayerModel.create({
			_id: 'layer_1',
			variantId: 'v_1',
			locationId: shop.storeId,
			unitCostINR: 1_200,
			quantityReceived: 20,
			quantityRemaining: 20,
			receivedAt: new Date(),
		} as never);
	}, 240_000);
	afterEach(() => portal.mockClear());
	afterAll(async () => {
		await shutDown(app);
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	const confirm = async (years: readonly string[], businessINR: number) => {
		const company = service(app, CompanyService);
		for (const financialYear of years) {
			const { updatedAt } = await company.turnoverStatus(TODAY);
			await company.confirmTurnover(
				YearTurnoverWrite.parse({ financialYear, businessINR, expectedUpdatedAt: updatedAt }),
				OWNER_ID,
				true,
			);
		}
	};
	/** The portal is connected: what it would be sent is counted, and nothing leaves this test. */
	const connected = () =>
		vi.spyOn(service(app, EDocsService), 'automatic').mockImplementation(
			async (kind) =>
				({
					gstin: ONE_STORE_GSTIN,
					path: kind === 'eInvoice' ? 'irpDirect' : 'ewbDirect',
					gateway: { kind, gateway: { generate: portal } },
				}) as never,
		);
	const packed = async (priceINR: number) => {
		const id = `ord_${(made += 1)}`;
		await shop.order(id, businessId, priceINR, false);
		await OrderModel.updateOne(
			{ _id: id },
			{ $set: { 'buyer.gstin': (await shop.businesses.get(businessId)).gstin } },
		);
		await shop.packed(id);
		return id;
	};
	const ship = async (id: string) =>
		at().changeStatus(
			id,
			StatusChangeWrite.parse({
				to: 'shipped',
				shipped: { courierName: 'DTDC', trackingNumber: `D${made}`, shippedOn: TODAY },
				revision: (await shop.orderNow(id)).revision,
			}),
			owner,
		);
	const invoices = (id: string) => new MongoTaxInvoiceRepository().listForOrder(id);

	/** The whole sale: every step an ordinary order takes, and what each of them answered. */
	const sale = async () => {
		const automatic = connected();
		const large = await packed(60_000);
		const eWayBill = await at().raiseEWayBill(large, owner);
		const [invoice] = await invoices(large);
		const waiting = await at().detail(large, owner);
		const typed = await at().setEWayBill(
			large,
			EWayBillWrite.parse({
				number: '331001234567',
				generatedOn: new Date().toISOString(),
				validUntil: new Date(Date.now() + 86_400_000).toISOString(),
				revision: waiting.order.revision,
			}),
			owner,
		);
		const sent = await ship(large);
		// Below the e-way bill's limit nothing is asked for, and the parcel's leaving issues the tax invoice.
		const small = await packed(2_100);
		const left = await ship(small);
		const pressed = await at().raiseEInvoice(large, owner);
		automatic.mockRestore();
		return {
			taxInvoice: [invoice?.status, invoice?.totalINR],
			eWayBill: [eWayBill.outcome, 'why' in eWayBill ? eWayBill.why : null],
			needs: [waiting.eDocuments.eInvoice.required, waiting.eDocuments.eWayBill.required],
			withTheBill: typed.allowedNext.find((step) => step.to === 'shipped')?.allowed,
			shipped: [sent.order.status, left.order.status],
			smallInvoice: (await invoices(small)).map((row) => row.status),
			paperBill: await service(app, CounterPaperService)
				.refuseBusiness({ day: TODAY } as never, gstin('19', 'AACCR4321K'))
				.then(() => 'taken'),
			pressed: 'message' in pressed ? pressed.message : pressed.outcome,
			portal: portal.mock.calls.length,
		};
	};
	const UNTOUCHED = {
		taxInvoice: ['issued', 60_000],
		eWayBill: ['notConnected', 'part_b_needed'],
		needs: [false, true],
		withTheBill: true,
		shipped: ['shipped', 'shipped'],
		smallInvoice: ['issued'],
		paperBill: 'taken',
		portal: 0,
	};

	it('sells, invoices and ships the same whether the answer is unknown or is no', async () => {
		expect(await sale()).toEqual({ ...UNTOUCHED, pressed: 'einvoice_turnover_unconfirmed' });
		await confirm(['2025-26'], 62_40_000);
		expect(await sale()).toEqual({ ...UNTOUCHED, pressed: 'einvoice_turnover_incomplete' });
		await confirm(
			EVERY_GST_YEAR.filter((year) => year !== '2025-26'),
			48_75_000,
		);
		expect(await sale()).toEqual({ ...UNTOUCHED, pressed: 'einvoice_not_enabled' });
	});

	it('waits for the IRN only once a confirmed year is above the limit', async () => {
		await confirm(['2024-25'], 6_00_00_000);
		const automatic = connected();
		const id = await packed(2_100);
		expect((await at().detail(id, owner)).eDocuments.eInvoice.required).toBe(true);
		await expect(ship(id)).rejects.toMatchObject({
			response: { issues: [{ code: 'status_blocked', params: { reason: 'eDocumentsMissing' } }] },
		});
		automatic.mockRestore();
	});
});
