import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	getMongoose,
	LocationStockModel,
	MongoAuditLogRepository,
	MongoCreditNoteRepository,
	MongoTaxInvoiceRepository,
	OrderModel,
	ProductVariantModel,
} from '@saha-textile/adapters-db-mongo';
import { CouponWrite, type CreditNote, type Order, type OrderBalance } from '@saha-textile/contracts';
import { financialYearOfDay, istDay } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { CouponsService } from '../src/orders-setup/coupons.service';
import { ReturnsService } from '../src/returns/returns.service';
import { canRun, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { bootForDiscounts, discountShop, type DiscountShop } from './accuracy/discount-shop';
import { nothingOfItStays } from './accuracy/line-with-step';

/**
 * Several credit notes of one tax invoice, drafted together, on the whole API and a real replica set. A draft's figures
 * are what the invoice had left when it was made, so they follow every other note that is issued, cancelled or undone,
 * in that note's own step; the draft for pieces cancelled before they left counts in what the order owes back, so the
 * two agree after every step.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/notes-of-one-invoice-replica-set.test.ts
 */
const DATABASE = 'saha_textile_notes_of_one_invoice_test';
const GOODS = {
	p_odd: { priceINR: 999, stands: { in: 'store', costINR: 400 } },
	p_even: { priceINR: 500, stands: { in: 'store', costINR: 200 } },
} as const;
const TO_WALLET = { how: 'wallet', buyerAsked: null } as const;
const paise = (rupees: number) => Math.round(rupees * 100);
const sum = (amounts: readonly number[]) => amounts.reduce((total, one) => total + paise(one), 0) / 100;

describe.skipIf(!canRun())('the credit notes of one invoice', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: DiscountShop;
	const returns = () => service(app, ReturnsService);
	const notes = new MongoCreditNoteRepository();

	beforeAll(async () => {
		app = await bootForDiscounts(DATABASE);
		shop = await discountShop(app, financialYearOfDay(istDay(new Date()), 4).from, GOODS);
	}, 240_000);
	beforeEach(() => shop.anotherShopper());
	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		if (app) await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	/** Pieces of one product paid from the wallet and on their tax invoice. */
	const invoiced = async (product: keyof typeof GOODS, quantity: number, couponCodes: string[] = []) => {
		await shop.inWallet(GOODS[product].priceINR * quantity);
		const { id, lines } = await shop.bought({ [product]: quantity }, { useWallet: true, couponCodes });
		await shop.invoiced(id, [shop.store]);
		return { id, lineId: lines[0]?.lineId as string };
	};
	const piece = (lineId: string) => [{ lineId, quantity: 1 }];
	/** One piece back and checked: the draft of its note. */
	const drafted = async (id: string, lineId: string) =>
		returns().fromReturn(await shop.cameBack(id, piece(lineId)), OWNER_ID);
	const now = async (id: string) => (await notes.get(id)) as CreditNote;
	const issue = ({ id, version }: Pick<CreditNote, 'id' | 'version'>) => returns().issue(id, version, OWNER_ID);
	const figures = ({ taxableINR, cgstINR, sgstINR, roundOffINR, totalINR }: CreditNote) => ({
		taxableINR,
		cgstINR,
		sgstINR,
		roundOffINR,
		totalINR,
	});
	const followed = (id: string) =>
		AuditLogModel.countDocuments({ action: 'creditNote.save', actorUserId: null, entityId: id });
	/** Every note says a whole amount that its own parts come to. */
	const addsUp = (note: CreditNote) =>
		expect(sum([note.taxableINR, note.cgstINR, note.sgstINR, note.igstINR, note.roundOffINR])).toBe(note.totalINR);

	/** What the order comes to less what its notes took off it, what is due on it, and what was paid ahead. */
	const worth = async (id: string) => {
		const { totalINR, creditedINR = 0, dueINR, paidAheadINR } = (await shop.stored(id)).balance as OrderBalance;
		return [totalINR - creditedINR, dueINR, paidAheadINR];
	};

	const two = async () => {
		const { id, lineId } = await invoiced('p_odd', 2);
		await shop.sent(id, { lineIds: [lineId] });
		await shop.delivered(id);
		return { id, first: await drafted(id, lineId), second: await drafted(id, lineId) };
	};

	it('two people press Issue at the same moment on two drafts: one goes through, the other opens its own again', async () => {
		for (let round = 0; round < 4; round += 1) {
			await shop.anotherShopper();
			const { id, first, second } = await two();
			// Both were made while the invoice had both pieces left, so they say the same.
			expect(figures(first)).toEqual(figures(second));
			const pressed = await raceAtOnce(2, (index) => issue([first, second][index] as CreditNote));
			expect(pressed.map(({ ok }) => ok).sort()).toEqual([false, true]);
			const lost = pressed.findIndex(({ ok }) => !ok);
			expect(String((pressed[lost] as { error: unknown }).error)).toContain('credit_note_changed');
			// Opened again it has what the other one left, and can be issued.
			const waiting = await now(([first, second][lost] as CreditNote).id);
			expect(waiting).toMatchObject({ status: 'draft', version: 1, totalINR: 999 });
			expect(waiting.taxableINR).not.toBe(first.taxableINR);
			const issued = [await issue(waiting), await now(([second, first][lost] as CreditNote).id)];
			expect(issued.map(({ status }) => status)).toEqual(['issued', 'issued']);
			issued.forEach(addsUp);
			const [invoice] = await new MongoTaxInvoiceRepository().listForOrder(id);
			for (const column of ['taxableINR', 'cgstINR', 'sgstINR', 'roundOffINR', 'totalINR'] as const)
				expect([column, sum(issued.map((note) => note[column]))]).toEqual([column, invoice?.[column]]);
			for (const note of issued) await returns().refund(note.id, TO_WALLET, OWNER_ID);
			expect(await worth(id)).toEqual([0, 0, 0]);
		}
	});

	it('the server stops as the other draft is worked out again: the note is not issued, and the next press issues it', async () => {
		const { first, second } = await two();
		const append = MongoAuditLogRepository.prototype.append;
		const stops = vi.spyOn(MongoAuditLogRepository.prototype, 'append').mockImplementation(async function (
			this: MongoAuditLogRepository,
			...[row, context]: Parameters<typeof append>
		) {
			if (row.action === 'creditNote.save') throw new Error('the server stops here');
			return append.call(this, row, context);
		});
		await expect(issue(first)).rejects.toThrow('the server stops here');
		stops.mockRestore();
		expect([await now(first.id), await now(second.id)]).toEqual([first, second]);
		await nothingOfItStays([MongoCreditNoteRepository.prototype, 'save'], () => issue(first));
		await issue(first);
		expect(await now(second.id)).toMatchObject({ version: 1, totalINR: 999 });
		expect(await followed(second.id)).toBe(1);
	});

	it('the draft for cancelled pieces and what the order owes back agree after every other note, and after its undo', async () => {
		// ₹3 off: ₹499.40 a piece, and the rupee falls on a note or off it with what the others took before it.
		await service(app, CouponsService).create(
			CouponWrite.parse({
				code: 'THREEOFF',
				title: '₹3 off',
				kind: 'amountOff',
				value: 3,
				usesPerCustomer: null,
			}),
			OWNER_ID,
		);
		const quantity = 5;
		const { id, lineId } = await invoiced('p_even', quantity, ['THREEOFF']);
		// An order from before stock-out notes: its invoice billed the pieces while they were still kept for it.
		await OrderModel.updateOne({ _id: id }, { $set: { 'lines.$[].held': true } });
		const kept = { onHand: quantity, reserved: quantity };
		await LocationStockModel.updateOne({ _id: `v_p_even:${shop.store}` }, { $inc: kept });
		await ProductVariantModel.updateOne(
			{ _id: 'v_p_even' },
			{ $inc: { 'stock.quantity': quantity, 'stock.reserved': quantity } },
		);
		await shop.sent(id, { pieces: [{ lineId, quantity: 4 }] });
		await shop.cancelled(id, piece(lineId));
		await shop.delivered(id);
		const [cancelled, ...others] = await notes.listForOrder(id);
		expect(others).toEqual([]);
		expect(cancelled).toMatchObject({ kind: 'price_adjustment', status: 'draft', totalINR: 499 });
		const [invoice] = await new MongoTaxInvoiceRepository().listForOrder(id);
		expect(invoice?.totalINR).toBe(2_497);

		/** What the order owes back is what its notes in force and the draft for its cancelled piece say, and nothing else. */
		const agree = async () => {
			const order: Order = await shop.stored(id);
			const { money } = await service(app, AdminOrdersService).moneyOf(order);
			const inForce = (await notes.listForOrder(id)).filter(
				(note) =>
					(note.status === 'issued' && !note.debitNoteId) ||
					(note.status === 'draft' && note.id === cancelled?.id),
			);
			const said = sum(inForce.map(({ totalINR }) => totalINR));
			expect(money).toMatchObject({ owedBackINR: said, toRefundINR: 0, dueINR: 0 });
			expect(await worth(id)).toEqual([2_497 - said, 0, 0]);
			return (await now(cancelled?.id as string)).totalINR;
		};
		const steps = [await agree()];
		const pieces = [await drafted(id, lineId), await drafted(id, lineId)];
		steps.push(await agree());
		const issued: CreditNote[] = [];
		for (const { id: noteId } of pieces) {
			issued.push(await issue(await now(noteId)));
			steps.push(await agree());
		}
		const reason = 'The buyer keeps it after all';
		await returns().debitNote((issued[1] as CreditNote).id, { reason }, OWNER_ID);
		steps.push(await agree());
		await returns().cancel((issued[0] as CreditNote).id, { reason }, owner);
		steps.push(await agree());
		expect(steps).toEqual([499, 499, 500, 499, 500, 499]);
		expect(await followed(cancelled?.id as string)).toBe(4);

		// Everything comes back in the end: the notes come to the invoice, and the buyer has all they paid.
		for (const note of await notes.listForOrder(id)) if (note.status === 'draft') await issue(await now(note.id));
		for (const entry of (await returns().view(id, istDay(new Date()))).returns)
			if (entry.status === 'checked') await issue(await returns().fromReturn(entry.id, OWNER_ID));
		for (const last of [await drafted(id, lineId), await drafted(id, lineId)]) await issue(await now(last.id));
		const standing = (await notes.listForOrder(id)).filter((note) => note.status === 'issued' && !note.debitNoteId);
		expect(standing).toHaveLength(quantity);
		standing.forEach(addsUp);
		expect(sum(standing.map(({ totalINR }) => totalINR))).toBe(2_497);
		for (const note of standing) await returns().refund(note.id, TO_WALLET, OWNER_ID);
		expect(await worth(id)).toEqual([0, 0, 0]);
	});
});
