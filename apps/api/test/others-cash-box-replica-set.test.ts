import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose, JournalVoucherModel } from '@saha-textile/adapters-db-mongo';
import {
	AssetDisposal,
	CashSettingsWrite,
	FixedAssetCreate,
	TransferClaimPaidWrite,
	type StockTransfer,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AssetsController } from '../src/assets/assets.controller';
import { AssetsService } from '../src/assets/assets.service';
import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { CashService } from '../src/cash/cash.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { TransferClaimsService } from '../src/transfers/transfer-claims.service';
import { addStaff, bootOn, canRun, OWNER_ID, owner, refusal, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { addPlace, receiveStock, sendStock } from './accuracy/moving';
import { oneStore, supplierOf } from './accuracy/one-store';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('assets_problem_', 'tr_problem_');

/**
 * A cash box is used by the people of its own location (R4-18), also for money that comes in and for an asset bought:
 * on the whole API and a real database, with Settings › Cash boxes and Settings › Users as they are saved. Rina works at
 * the Gariahat shop. The warehouse has a cash box too, which Rina may neither pay out of nor pay into.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_others_cash_box_test pnpm --filter @saha-textile/api exec vitest run test/others-cash-box-replica-set.test.ts
 */
const DATABASE = 'saha_textile_others_cash_box_test';

describe.skipIf(!canRun())('a cash box of another location', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	let rina: AuthenticatedPrincipal;
	const places = { warehouse: '', shop: '' };
	const boxes = { warehouse: '', shop: '' };
	const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ storeId: places.warehouse } = await oneStore(app, '2026-04-01'));
		places.shop = await addPlace(app, 'Gariahat shop', 'GRH');
		const cash = service(app, CashService);
		const box = (name: string, locationId: string) => ({
			name,
			locationId,
			kind: 'day_sheet',
			floatPaise: 0,
			countedBy: 'cashier',
			reviewedBy: 'location_manager',
		});
		const { settings, boxes: kept } = await cash.settingsView();
		await cash.saveSettings(
			CashSettingsWrite.parse({
				...settings,
				expectedUpdatedAt: settings.updatedAt,
				boxes: [...kept, box('Warehouse till', places.warehouse), box('Gariahat till', places.shop)],
			}),
			OWNER_ID,
		);
		const saved = (await cash.settingsView()).boxes;
		const ledgerOf = (name: string) => saved.find((one) => one.name === name)?.ledgerId ?? '';
		boxes.warehouse = ledgerOf('Warehouse till');
		boxes.shop = ledgerOf('Gariahat till');
		rina = await addStaff(app, 'adm_rina', 'Rina Das', ['accounts.index', 'accounts.post'], [places.shop]);
	}, 240_000);
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	const entries = () => JournalVoucherModel.countDocuments({});
	/** What a step adds to the books when it is refused: nothing. */
	const refusedStep = async (step: () => Promise<unknown>) => {
		const before = await entries();
		const code = await refusal(step());
		return { code, added: (await entries()) - before };
	};
	const NOTHING = { code: 'location_out_of_scope', added: 0 };
	/** Money in a cash box, in paise (in positive). */
	const held = async (ledgerId: string) => {
		const rows = await JournalVoucherModel.find({ 'lines.ledgerId': ledgerId }).lean();
		return rows
			.flatMap((voucher) => voucher.lines as { ledgerId: string; debitPaise: number; creditPaise: number }[])
			.filter((line) => line.ledgerId === ledgerId)
			.reduce((sum, line) => sum + line.debitPaise - line.creditPaise, 0);
	};

	it('is left out of the lists Rina picks a ledger from', async () => {
		expect(boxes.warehouse && boxes.shop && boxes.warehouse !== boxes.shop).toBeTruthy();
		expect(await service(app, LedgerService).othersCashBoxes(rina)).toEqual([boxes.warehouse]);
		expect(await service(app, LedgerService).othersCashBoxes(owner)).toEqual([]);
	});

	it('takes no money a carrier pays for pieces lost on the way to Rina’s shop', async () => {
		await addCatalogue();
		const { variantId } = CATALOGUE.tant;
		const { id: supplierId } = await supplierOf(app, 'Phulia Weavers', { kind: 'unregistered' });
		await buy(app, {
			supplierId,
			locationId: places.warehouse,
			number: 'PW-1',
			date: '2026-08-10',
			lines: [{ variantId, quantity: 20, unitPriceINR: 1_000 }],
		});
		const sent = await sendStock(app, {
			from: places.warehouse,
			to: places.shop,
			lines: [{ variantId, quantity: 4 }],
		});
		let transfer: StockTransfer = await receiveStock(app, sent, { arrived: 2, short: 'carrier_claim' });
		const paid = (ledgerId: string) =>
			service(app, TransferClaimsService).paid(
				transfer.id,
				TransferClaimPaidWrite.parse({
					amountINR: 500,
					receivedOn: today(),
					ledgerId,
					reference: 'Cash slip 12',
					version: transfer.version,
				}),
				rina,
			);
		expect(await refusedStep(() => paid(boxes.warehouse))).toEqual(NOTHING);
		transfer = await paid(boxes.shop);
		expect(transfer.claimEntries).toMatchObject([{ ledgerId: boxes.shop, amountINR: 500 }]);
		expect([await held(boxes.warehouse), await held(boxes.shop)]).toEqual([0, 50_000]);
	});

	it('pays for no asset Rina buys, and takes no price of one Rina sells', async () => {
		const assets = service(app, AssetsController);
		const buyFrom = (ledgerId: string) =>
			assets.create(
				FixedAssetCreate.parse({
					requestKey: `fixed-asset-${randomUUID()}`,
					name: 'Billing stool',
					categoryKey: 'furniture',
					locationId: places.shop,
					costINR: 400,
					putToUseOn: today(),
					lifeMonths: 120,
					residualINR: 20,
					taxRatePct: 10,
					acquisition: { kind: 'post', ledgerId },
				}),
				rina,
			);
		expect(await refusedStep(() => buyFrom(boxes.warehouse))).toEqual(NOTHING);
		expect(await service(app, AssetsService).list()).toEqual([]);
		const stool = await buyFrom(boxes.shop);
		expect(await held(boxes.shop)).toBe(10_000);
		const sellInto = (receivedInLedgerId: string) =>
			assets.dispose(
				stool.id,
				AssetDisposal.parse({
					on: today(),
					proceedsINR: 400,
					receivedInLedgerId,
					version: stool.version,
				}),
				rina,
			);
		expect(await refusedStep(() => sellInto(boxes.warehouse))).toEqual(NOTHING);
		expect((await sellInto(boxes.shop)).status).toBe('disposed');
		expect([await held(boxes.warehouse), await held(boxes.shop)]).toEqual([0, 50_000]);
	});
});
