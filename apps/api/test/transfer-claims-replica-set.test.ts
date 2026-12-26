import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose, JournalVoucherModel } from '@saha-textile/adapters-db-mongo';
import {
	BookPart,
	GstRegistrationWrite,
	PeriodLockWrite,
	type StockTransfer,
	TransferClaimPaidWrite,
	TransferClaimReasonWrite,
	TransferListQuery,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BanksService } from '../src/banks/banks.service';
import { ReconcileService } from '../src/banks/reconcile.service';
import { StatementsService } from '../src/banks/statements.service';
import { CompanyService } from '../src/company/company.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { TransferClaimsService } from '../src/transfers/transfer-claims.service';
import { TransfersService } from '../src/transfers/transfers.service';
import { bootOn, type Books, canRun, gstin, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { addPlace, receiveStock, sendStock } from './accuracy/moving';
import { ONE_STORE_PAN, oneStore, supplierOf } from './accuracy/one-store';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('tr_problem_');

/**
 * The claim on the carrier for pieces a transfer lost on the way ends in the books: what the carrier pays, in parts,
 * into a bank or cash; the rest written off to Transit loss; each undone. Sarees bought at ₹1,000 with 5% GST.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_s35_claims_test pnpm --filter @saha-textile/api exec vitest run --fsModuleCache=false test/transfer-claims-replica-set.test.ts
 */
const DATABASE = 'saha_textile_s35_claims_test';
const { tant, banarasi } = CATALOGUE;

describe.skipIf(!canRun())('the claim on the carrier for pieces lost on the way', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let warehouse = '';
	let shop = '';
	let otherGstin = '';
	let bankId = '';
	let cashId = '';
	/** India's day, so many days from now. */
	const day = (ahead: number) =>
		new Date(Date.now() + 5.5 * 3_600_000 + ahead * 86_400_000).toISOString().slice(0, 10);
	const today = () => day(0);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ books, storeId: warehouse, bankId } = await oneStore(app, '2026-04-01'));
		await service(app, CompanyService).saveRegistration(
			null,
			GstRegistrationWrite.parse({
				gstin: gstin('19', ONE_STORE_PAN, '2'),
				legalName: 'Second business',
				terms: { from: '2026-04-01', kind: 'regular', scheme: 'monthly' },
			}),
			true,
			() => 'gst_two',
		);
		shop = await addPlace(app, 'Gariahat shop', 'GRH');
		otherGstin = await addPlace(app, 'Salt Lake studio', 'SLK', 'gst_two');
		await addCatalogue();
		const { id: supplierId } = await supplierOf(app, 'Phulia Weavers', {
			kind: 'regular',
			gstin: gstin('19', 'AAACP1234A'),
			pan: 'AAACP1234A',
		});
		await buy(app, {
			supplierId,
			locationId: warehouse,
			number: 'PW-1',
			date: '2026-08-10',
			lines: [
				{ variantId: tant.variantId, quantity: 60, unitPriceINR: 1_000 },
				{ variantId: banarasi.variantId, quantity: 10, unitPriceINR: 30_000 },
			],
		});
		await books.load();
		cashId = books.ledgerId('Cash');
	}, 180_000);
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	const claims = () => service(app, TransferClaimsService);
	/** Sends sarees to a location; two fewer than sent arrive (or as many as said), the rest claimed from the carrier. */
	const lost = async (to: string, sent = 4, arrived = sent - 2, variantId: string = tant.variantId) =>
		receiveStock(
			app,
			await sendStock(app, {
				from: warehouse,
				to,
				lines: [{ variantId, quantity: sent }],
				ewayBill: variantId === banarasi.variantId,
			}),
			{ arrived, short: 'carrier_claim' },
		);
	const paid = (transfer: StockTransfer, amountINR: number, ledgerId = bankId, receivedOn = today()) =>
		claims().paid(
			transfer.id,
			TransferClaimPaidWrite.parse({
				amountINR,
				receivedOn,
				ledgerId,
				reference: 'UTR 5521',
				version: transfer.version,
			}),
			owner,
		);
	const why = (transfer: StockTransfer, reason: string) =>
		TransferClaimReasonWrite.parse({ reason, version: transfer.version });
	const writeOff = (transfer: StockTransfer) =>
		claims().writeOff(transfer.id, why(transfer, 'The carrier refused the rest'), owner);
	const undo = (transfer: StockTransfer, at: number) =>
		claims().undo(transfer.id, transfer.claimEntries[at]?.id ?? '', why(transfer, 'Typed by mistake'), owner);
	const claimOf = async (transfer: StockTransfer) =>
		(await service(app, TransfersService).view(transfer.id, owner)).carrierClaim;
	/** The ledgers a claim moves, in paise (debit positive). */
	const money = async () => {
		const trial = await books.trial(today());
		return {
			claimed: trial['Claims on carriers'] ?? 0,
			lost: trial['Transit loss'] ?? 0,
			bank: trial['HDFC current account'] ?? 0,
			tax: (trial['Input CGST'] ?? 0) + (trial['Input SGST'] ?? 0),
		};
	};

	it('is paid in parts, the rest is written off, and each step is undone', async () => {
		const before = await money();
		let transfer = await lost(shop);
		// Two sarees at cost. Their input tax was taken back when they were found missing (₹100).
		const claimed = { ...before, claimed: before.claimed + rs(2_000), tax: before.tax - rs(100) };
		expect(await money()).toEqual(claimed);
		expect(await claimOf(transfer)).toEqual({ amountINR: 2_000, paidINR: 0, writtenOffINR: 0, openINR: 2_000 });

		transfer = await paid(transfer, 800);
		expect(await money()).toEqual({ ...claimed, claimed: claimed.claimed - rs(800), bank: claimed.bank + rs(800) });
		expect(transfer.claimEntries[0]?.voucherNumber).toBeTruthy();
		expect(await refusal(paid(transfer, 1_200.01))).toBe('transfer_claim_too_much');
		expect(await refusal(paid(transfer, 1_200, books.ledgerId('Transit loss')))).toBe(
			'transfer_claim_needs_cash_or_bank',
		);
		// Found missing today: neither the day before nor one still to come, and not next year's.
		expect(await refusal(paid(transfer, 1_200, bankId, '2026-08-11'))).toBe('date_before_event');
		for (const later of [day(1), `${Number(today().slice(0, 4)) + 1}${today().slice(4)}`])
			expect(await refusal(paid(transfer, 1_200, bankId, later))).toBe('date_after_today');

		transfer = await writeOff(transfer);
		// No input tax moves again: only the claim goes to the loss.
		expect(await money()).toEqual({
			...claimed,
			claimed: before.claimed,
			bank: claimed.bank + rs(800),
			lost: before.lost + rs(1_200),
		});
		expect(await claimOf(transfer)).toEqual({
			amountINR: 2_000,
			paidINR: 800,
			writtenOffINR: 1_200,
			openINR: 0,
		});
		expect(await refusal(paid(transfer, 1))).toBe('transfer_claim_settled');
		expect(await refusal(writeOff(transfer))).toBe('transfer_claim_settled');

		transfer = await undo(transfer, 1);
		transfer = await undo(transfer, 0);
		expect(await money()).toEqual(claimed);
		expect((await claimOf(transfer))?.openINR).toBe(2_000);
		expect(await refusal(undo(transfer, 0))).toBe('transfer_claim_entry_undone');

		const listed = await service(app, TransfersService).list(
			TransferListQuery.parse({ from: '2026-01-01', to: today(), chip: 'received_short' }),
			owner,
		);
		expect(listed.items.find((row) => row.id === transfer.id)?.carrierClaim?.openINR).toBe(2_000);
	}, 60_000);

	it('to another GSTIN holds the tax on the lost pieces too, and stands at the figure its entry posted', async () => {
		const before = await money();
		const transfer = await lost(otherGstin);
		// Two sarees at cost and 5% on them: the receiver never took credit on what did not arrive.
		expect((await claimOf(transfer))?.amountINR).toBe(2_100);
		expect((await money()).claimed - before.claimed).toBe(rs(2_100));
		await writeOff(transfer);
		expect((await money()).claimed).toBe(before.claimed);
		expect((await money()).lost - before.lost).toBe(rs(2_100));
	}, 60_000);

	it('money of a shut month keeps the day it came, and goes into the books on the first open one', async () => {
		const at = (on: string) => new Date(`${on}T06:00:00.000Z`);
		// Two of four found missing on 21 November; the bank had the money on the 25th, keyed on 3 December.
		const sent = await sendStock(app, {
			from: warehouse,
			to: shop,
			lines: [{ variantId: tant.variantId, quantity: 4 }],
			at: at('2026-11-20'),
		});
		const transfer = await receiveStock(app, sent, { arrived: 2, short: 'carrier_claim', at: at('2026-11-21') });
		const take = (more: { receivedOn: string; bookOn?: string }) =>
			claims().paid(
				transfer.id,
				TransferClaimPaidWrite.parse({
					amountINR: 500,
					ledgerId: bankId,
					reference: 'UTR 5521',
					version: transfer.version,
					...more,
				}),
				owner,
				at('2026-12-03'),
			);
		const november = (state: 'locked' | 'open') =>
			service(app, LedgerService).lockPeriods(
				PeriodLockWrite.parse({
					months: ['2026-11'],
					parts: [...BookPart.options],
					state,
					reason: 'November is done',
				}),
				owner,
			);
		await november('locked');
		try {
			await expect(take({ receivedOn: '2026-11-25' })).rejects.toMatchObject({
				response: { message: 'voucher_problem:period_locked', issues: [{ params: { bookOn: '2026-12-01' } }] },
			});
			const { claimEntries } = await take({ receivedOn: '2026-11-25', bookOn: '2026-12-01' });
			expect(claimEntries).toMatchObject([{ kind: 'paid', amountINR: 500, on: '2026-11-25' }]);
			const posted = await JournalVoucherModel.findOne({ _id: claimEntries[0]?.voucherId }).lean();
			expect(posted).toMatchObject({ date: '2026-12-01', kind: 'receipt' });
			expect(await refusal(take({ receivedOn: '2026-11-20' }))).toBe('transfer_changed');
		} finally {
			await november('open');
		}
	}, 60_000);

	it('is paid once however many times the button is pressed, 30 rounds', async () => {
		let transfer = await lost(shop);
		const before = await money();
		for (let round = 1; round <= 30; round += 1) {
			const presses = await Promise.allSettled([
				paid(transfer, 60),
				paid(transfer, 60),
				...(round === 30 ? [writeOff(transfer)] : []),
			]);
			expect(presses.filter((press) => press.status === 'fulfilled')).toHaveLength(1);
			transfer = await service(app, TransfersService).view(transfer.id, owner);
			expect(transfer.claimEntries).toHaveLength(round);
		}
		const claim = await claimOf(transfer);
		const now = await money();
		expect(now.bank - before.bank).toBe(rs(claim?.paidINR ?? 0));
		expect(now.lost - before.lost).toBe(rs(claim?.writtenOffINR ?? 0));
		expect(before.claimed - now.claimed).toBe(rs(2_000 - (claim?.openINR ?? 0)));
	}, 120_000);

	it('takes cash only under the limit on cash from one person, over all the carrier paid on the claim', async () => {
		// Eight sarees at ₹30,000.
		let transfer = await lost(shop, 8, 0, banarasi.variantId);
		expect((await claimOf(transfer))?.amountINR).toBe(240_000);
		transfer = await paid(transfer, 150_000, cashId);
		expect(await refusal(paid(transfer, 50_000, cashId))).toBe('cash_receipt_over_limit');
		transfer = await paid(transfer, 50_000);
		expect((await claimOf(transfer))?.openINR).toBe(40_000);
	}, 60_000);

	it('is matched by the bank’s own line, and then not undone', async () => {
		let transfer = await lost(shop);
		transfer = await paid(transfer, 1_999);
		const account = (await service(app, BanksService).list(owner)).items.find((row) => row.ledgerId === bankId);
		const id = account?.id ?? '';
		await service(app, StatementsService).save(
			id,
			{
				fileName: 'hdfc.csv',
				openingPaise: 0,
				closingPaise: rs(1_999),
				lines: [
					{
						date: today(),
						description: 'NEFT CARRIER CLAIM',
						reference: 'UTR 5521',
						outPaise: 0,
						inPaise: rs(1_999),
						balancePaise: null,
					},
				],
			},
			owner,
		);
		const reconcile = service(app, ReconcileService);
		const period = { from: today(), to: today() };
		const [line] = (await reconcile.view(id, { ...period, tab: 'suggested' })).items;
		await reconcile.accept(id, line?.id ?? '', period, owner);
		expect(await refusal(undo(transfer, 0))).toBe('undo_bank_matched');
	}, 60_000);
});
