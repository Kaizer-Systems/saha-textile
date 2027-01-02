import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	BillParcelsModel,
	DATA_MIGRATIONS,
	MongoCashRepository,
	MongoExpenseBillRepository,
} from '@saha-textile/adapters-db-mongo';
import { ExpenseBillWrite, JournalVoucherWrite, PettyExpense } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { LedgerService } from '../src/ledger/ledger.service';
import { bootOn, type Books, canRun, key, owner, rs, service, shutDown } from './accuracy/boot';
import { oneStore, supplierOf } from './accuracy/one-store';

/**
 * Release steps 0097 and 0098 on the real books: what they name of papers saved before the forms asked, and that they
 * change nothing, run twice.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s28_steps_test -- pnpm --filter @saha-textile/api exec vitest run test/bills-to-check-replica-set.test.ts
 */
const DATABASE = 'saha_textile_s28_steps_test';
const DAY = '2026-11-10';

const step = async (id: string) => (await DATA_MIGRATIONS.find((row) => row.id.startsWith(id))?.up()) as string;

describe.skipIf(!canRun())('the steps that list what the forms now ask', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	const bills = () => service(app, ExpenseBillsService);
	const kept = new MongoExpenseBillRepository();

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${DAY}T06:00:00.000Z`));
		({ books, storeId } = await oneStore(app, '2026-04-01'));
	}, 180_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	/** A posted bill as one was saved before the form asked about reverse charge: no answer on its line. */
	const unasked = async (supplierId: string, billNumber: string, ledger: string, what: string) => {
		const draft = await bills().create(
			ExpenseBillWrite.parse({
				supplierId,
				billNumber,
				billDate: DAY,
				locationId: storeId,
				lines: [
					{
						expenseLedgerId: books.ledgerId(ledger),
						what,
						taxableINR: 1_000,
						gstRatePct: 0,
						reverseCharge: { ruleKey: null, reason: 'Typed for the test' },
					},
				],
			}),
		);
		const bill = await bills().post(draft.id, owner);
		await kept.save(
			{ ...bill, version: bill.version + 1, lines: bill.lines.map((line) => ({ ...line, reverseCharge: null })) },
			bill.version,
		);
		return bill;
	};

	it('has nothing to say of books with no such paper', async () => {
		expect(await step('0097')).toBe(
			'no courier bill, petty cash bill or unregistered supplier’s bill waits for a check',
		);
		expect(await step('0098')).toBe('no voucher waits for a planned reversal');
	});

	it('names the parcel charged for twice, the petty claim on a food head and the rent at 0%', async () => {
		const landlord = (await supplierOf(app, 'Dilip Bose')).id;
		const courier = (await supplierOf(app, 'Quick Courier')).id;
		const rent = await unasked(landlord, 'DB/1', 'Rent', 'Shop rent');
		const stationery = await unasked(landlord, 'DB/2', 'Audit fees', 'Registers');
		const [first, second] = [
			await unasked(courier, 'QC/1', 'Audit fees', 'Parcels, first list'),
			await unasked(courier, 'QC/2', 'Audit fees', 'Parcels, second list'),
		];
		// Their links as they stood when this step was written: the rows inside them. Step 0152, a later one, moves these.
		for (const bill of [first, second])
			await BillParcelsModel.create({
				_id: `link_${bill.id}`,
				expenseBillId: bill.id,
				supplierId: courier,
				month: DAY.slice(0, 7),
				mode: 'itemised',
				source: null,
				rows: [{ trackingNumber: 'AWB900', amountINR: 90, shipmentId: 'shp_900' }],
				version: 0,
				updatedAt: new Date().toISOString(),
				updatedBy: null,
			});
		const cash = new MongoCashRepository();
		const petty = (number: string, head: string, credit?: 'claim') =>
			cash.insertPetty(
				PettyExpense.parse({
					id: `petty_${number}`,
					number,
					boxId: 'box_one',
					sheetId: null,
					locationId: storeId,
					date: DAY,
					headLedgerId: books.ledgerId(head),
					headName: head,
					amountPaise: rs(105),
					paidTo: 'Tea shop',
					whatFor: 'Tea',
					billMediaId: null,
					gst: {
						supplierGstin: '19AAAPT4321Q1Z5',
						billNumber: number,
						billDate: DAY,
						ratePercent: 5,
						taxablePaise: rs(100),
						cgstPaise: rs(2.5),
						sgstPaise: rs(2.5),
						igstPaise: 0,
						...(credit ? { credit, creditReason: 'Needed by law' } : {}),
					},
					voucherId: `voucher_${number}`,
					refillId: null,
					createdAt: new Date().toISOString(),
					createdBy: null,
				}),
			);
		const food = 'Refreshments and staff welfare';
		await petty('PC-1', food);
		await petty('PC-2', food, 'claim');
		await petty('PC-3', 'Audit fees');

		const said = await step('0097');
		expect(said).toContain(`${first.number} (AWB900); ${second.number} (AWB900)`);
		expect(said).toContain(`PC-1 (${food}, ${DAY})`);
		expect(said).not.toContain('PC-2');
		expect(said).not.toContain('PC-3');
		expect(said).toContain(`${rent.number} (Dilip Bose, ${DAY}: Shop rent)`);
		expect(said).not.toContain(`${stationery.number} (Dilip Bose`);
		expect(await step('0097')).toBe(said);
	});

	it('names the vouchers the timed job will reverse, and the one undone by hand already', async () => {
		const typed = (amountINR: number, turned: boolean, reverseOn: string | null) => {
			const [rent, audit] = [books.ledgerId('Rent'), books.ledgerId('Audit fees')];
			return service(app, LedgerService).postByHand(
				JournalVoucherWrite.parse({
					kind: 'journal',
					date: '2026-10-31',
					narration: 'October, billed in November',
					reverseOn,
					idempotencyKey: key(),
					lines: [
						{
							ledgerId: turned ? audit : rent,
							locationId: storeId,
							debitPaise: rs(amountINR),
							creditPaise: 0,
						},
						{
							ledgerId: turned ? rent : audit,
							locationId: storeId,
							debitPaise: 0,
							creditPaise: rs(amountINR),
						},
					],
				}),
				owner,
			);
		};
		const left = await typed(500, false, '2026-11-01');
		const undone = await typed(700, false, '2026-11-01');
		const byHand = await typed(700, true, null);
		// Not due yet, and one of the same amount on the same side: neither is named.
		await typed(900, false, '2026-11-30');
		await typed(500, false, null);
		const before = await books.trial(DAY);
		expect(await step('0098')).toBe(
			`the timed job "Planned reversals" reverses these on its next round: ${left.number} (to reverse on 2026-11-01). ` +
				`FOR A PERSON: these look undone by hand already: ${undone.number} (to reverse on 2026-11-01) by ${byHand.number}. ` +
				'The job reverses them too, so reverse the entry typed by hand (Accounts › Vouchers). Nothing was changed',
		);
		expect(await books.trial(DAY)).toEqual(before);
	});
});
