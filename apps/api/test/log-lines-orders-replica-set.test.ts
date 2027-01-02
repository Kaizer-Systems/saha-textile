import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuditLogModel } from '@saha-textile/adapters-db-mongo';
import {
	BusinessReceiptWrite,
	BusinessWrite,
	CouponWrite,
	OpeningStockRow,
	PromotionalGiftCardWrite,
	ShopEventCreate,
	ShopEventUpdate,
} from '@saha-textile/contracts';
import type { GiftCardSendQueuePort } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompanyService } from '../src/company/company.service';
import { EventsAdminService } from '../src/events/events-admin.service';
import { GIFT_CARD_SEND_QUEUE } from '../src/gift-cards/gift-card-tokens';
import { GiftCardsService } from '../src/gift-cards/gift-cards.service';
import { CouponsService } from '../src/orders-setup/coupons.service';
import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import { bootOn, canRun, key, OWNER_ID, refusal, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneWithItsLine } from './accuracy/line-with-step';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * A business account's save and its receipt, a coupon, a sale event, a gift card stopped or given, and the day the
 * books start are saved together with their line in the edit log, on the whole API and the replica set
 * (`oneWithItsLine`).
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_log_lines_orders_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/log-lines-orders-replica-set.test.ts
 */
const DATABASE = 'saha_textile_log_lines_orders_test';
const TODAY = '2026-11-20';
const NOW = new Date('2026-11-20T06:00:00.000Z');
const OWNER = { id: OWNER_ID, name: 'Owner' };

describe.skipIf(!canRun())('an order, company or event step and its line in the edit log', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
		await addCatalogue();
	}, 240_000);
	beforeEach(() => shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	it('a business account changed, and money it paid', async () => {
		const id = await shop.business({}, null);
		const made = await shop.businesses.get(id);
		const change = BusinessWrite.parse({
			...made,
			legalName: 'Nila Traders and Sons',
			sellsToUs: made.roles.supplier,
			customer: made.roles.customer,
			// Not changed on the form, so not sent.
			setOff: undefined,
		});
		const changed = await oneWithItsLine('business.update', () =>
			shop.businesses.update(id, change, OWNER_ID, true, true),
		);
		expect(changed.done).toMatchObject({ legalName: 'Nila Traders and Sons', revision: (made.revision ?? 0) + 1 });
		expect(changed.line).toMatchObject({
			actorUserId: OWNER_ID,
			entityType: 'business',
			entityId: id,
			metadata: { roles: changed.done.roles },
		});
		const paid = BusinessReceiptWrite.parse({
			method: 'bankTransfer',
			amountINR: 5_000,
			reference: 'UTR 81',
			receivedOn: TODAY,
			placeLocationId: shop.storeId,
		});
		const receipt = await oneWithItsLine('business.receipt', () =>
			shop.businesses.recordReceipt(id, paid, OWNER_ID),
		);
		expect(receipt.line).toMatchObject({
			entityId: id,
			metadata: { amountINR: 5_000, number: receipt.done.documentNumber },
		});
	});

	it('a coupon made and changed; a code already taken leaves no line', async () => {
		const coupons = service(app, CouponsService);
		const write = CouponWrite.parse({ code: 'PUJA10', title: 'Puja', kind: 'percentOff', value: 10 });
		const made = await oneWithItsLine('coupon.create', () => coupons.create(write, OWNER_ID));
		expect(made.line).toMatchObject({ entityId: made.done.id, metadata: { code: 'PUJA10' } });
		expect(await refusal(coupons.create(write, OWNER_ID))).toBe('coupon_code_taken');
		expect(await AuditLogModel.countDocuments({ action: 'coupon.create' })).toBe(1);
		const revision = made.done.revision;
		const changed = await oneWithItsLine('coupon.update', () =>
			coupons.update(made.done.id, { ...write, value: 12, revision }, OWNER_ID),
		);
		expect(changed.done.value).toBe(12);
		expect(changed.line).toMatchObject({ entityId: made.done.id, metadata: { code: 'PUJA10' } });
	});

	it('a sale event made and saved; one saved from an old page leaves no line', async () => {
		const events = service(app, EventsAdminService);
		const write = ShopEventCreate.parse({ type: 'sale', name: 'Puja sale', title: { en: 'Puja sale' } });
		const made = await oneWithItsLine('event.sale.create', () => events.create(write, OWNER_ID));
		expect(made.line).toMatchObject({ entityId: made.done.id, metadata: { name: 'Puja sale' } });
		const change = ShopEventUpdate.parse({ ...write, name: 'Durga Puja sale', revision: made.done.revision });
		const saved = await oneWithItsLine('event.sale.save', () => events.update(made.done.id, change, OWNER_ID));
		expect(saved.line).toMatchObject({ entityId: made.done.id, metadata: { status: 'draft' } });
		await expect(events.update(made.done.id, change, OWNER_ID)).rejects.toMatchObject({ status: 409 });
		expect(await AuditLogModel.countDocuments({ action: 'event.sale.save' })).toBe(1);
	});

	it('a promotional gift card given, then stopped', async () => {
		const cards = service(app, GiftCardsService);
		const write = PromotionalGiftCardWrite.parse({
			amountINR: 500,
			reason: 'Stall prize',
			expiresOn: '2027-01-31',
		});
		// A waiting message is taken off the queue once the card is stopped; the queue itself (Redis) is not under test.
		const queue = app.get<GiftCardSendQueuePort>(GIFT_CARD_SEND_QUEUE, { strict: false });
		const cancel = vi.spyOn(queue, 'cancel').mockResolvedValue();
		const given = await oneWithItsLine('giftCard.promo_issue', () => cards.issuePromotional(write, OWNER, NOW));
		const { id, last4 } = given.done.card;
		expect(given.line).toMatchObject({
			entityId: id,
			metadata: { last4, amountINR: 500, reason: 'Stall prize', customerId: null },
		});
		const stopped = await oneWithItsLine('giftCard.block', () => cards.block(id, 'Lost at the stall', OWNER, NOW));
		expect(stopped.done.status).toBe('blocked');
		// Not for the try that was refused, and once for the one that was saved on its second run.
		expect(cancel.mock.calls).toEqual([[id]]);
		expect(stopped.line).toMatchObject({ entityId: id, metadata: { last4, reason: 'Lost at the stall' } });
	});

	it('the day the books start moved, with the opening stock that stands on the day before it', async () => {
		const company = service(app, CompanyService);
		await service(app, OpeningStockService).post(
			[OpeningStockRow.parse({ row: 1, sku: CATALOGUE.tant.sku, quantity: 5, unitCostINR: 900 })],
			`opening-${key()}`,
			OWNER_ID,
		);
		const { updatedAt } = await company.profile();
		const { line } = await oneWithItsLine('company.books_start.confirm', () =>
			company.confirmBooksStart('2026-05-01', OWNER_ID, true, updatedAt),
		);
		expect((await company.profile()).booksStartOn).toBe('2026-05-01');
		expect(line).toMatchObject({
			entityType: 'companyProfile',
			diffs: expect.arrayContaining([
				expect.objectContaining({ field: 'booksStartOn', before: '2026-04-01', after: '2026-05-01' }),
			]),
		});
	});
});
