import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	type ExpenseBill,
	ExpenseBillPayWrite,
	ExpenseBillWrite,
	Gstr2bImportWrite,
	GstOpeningWrite,
	GstReturnFilingWrite,
	GstReturnPrepare,
} from '@saha-textile/contracts';
import { getMongoose, MongoSelfInvoiceRepository } from '@saha-textile/adapters-db-mongo';
import { gstr3b } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { GstOpeningService } from '../src/gst/gst-opening.service';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { Gstr2bService } from '../src/gst/gstr2b.service';
import { Gstr3bInputs } from '../src/gst/gstr3b-inputs';
import { LedgerService } from '../src/ledger/ledger.service';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { bootOn, type Books, canRun, gstin, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { ONE_STORE_GSTIN, oneStore, supplierOf } from './accuracy/one-store';

/**
 * Audit NB-09 on the real books: a goods transporter (5%) and an advocate (18%), both registered for GST, bill us with
 * no GST on it because we pay it. The supplier is owed the bill alone; the tax is payable by us once and reaches
 * GSTR-3B 3.1(d) and 4(A)(3) once, however often Post is pressed, whatever their GSTR-2B line says, in the month the
 * rule data gives.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s23_rcm_test -- pnpm --filter @saha-textile/api exec vitest run test/reverse-charge-registered-replica-set.test.ts
 */
const DATABASE = 'saha_textile_s23_rcm_test';
const TODAY = '2026-07-10';
const BILLED = '2026-06-10';
const CARRIER_PAN = 'AABCK1234L';
const CARRIER = gstin('19', CARRIER_PAN);
const ADVOCATE_PAN = 'AAAPD4321M';
const ADVOCATE = gstin('07', ADVOCATE_PAN);

describe.skipIf(!canRun())('a supplier with a GSTIN bills a service we pay the GST on', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	let registrationId = '';
	let carrier = '';
	let advocate = '';
	const bills = () => service(app, ExpenseBillsService);
	const invoices = new MongoSelfInvoiceRepository();
	const store = () => getMongoose().connection;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(`${TODAY}T06:00:00.000Z`));
		({ books, storeId, registrationId } = await oneStore(app, '2026-04-01'));
		const over = { kind: 'regular' };
		carrier = (await supplierOf(app, 'Kolkata Carriers', { ...over, gstin: CARRIER, pan: CARRIER_PAN })).id;
		advocate = (await supplierOf(app, 'R Dutta', { ...over, gstin: ADVOCATE, pan: ADVOCATE_PAN, stateCode: '07' }))
			.id;
	}, 180_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	type Kind = 'transport' | 'fee';
	const draft = (kind: Kind, billNumber: string, answered = true) =>
		bills().create(
			ExpenseBillWrite.parse({
				supplierId: kind === 'transport' ? carrier : advocate,
				billNumber,
				billDate: BILLED,
				locationId: storeId,
				lines: [
					{
						expenseLedgerId: books.ledgerId(
							kind === 'transport' ? 'Freight inward' : 'Legal and professional fees',
						),
						what: kind === 'transport' ? 'Freight Surat to Kolkata' : 'Drafting a deed',
						taxableINR: kind === 'transport' ? 10_000 : 25_000,
						gstRatePct: 0,
						...(answered
							? {
									reverseCharge: {
										ruleKey: kind === 'transport' ? 'goods_transport' : 'advocate_fees',
									},
								}
							: {}),
					},
				],
			}),
		);
	const pay = (bill: ExpenseBill, paidOn: string) =>
		bills().pay(
			bill.id,
			ExpenseBillPayWrite.parse({
				amountINR: bill.totalINR,
				paidOn,
				mode: 'bank_transfer',
				reference: 'UTR1',
				version: bill.version,
			}),
			owner,
		);
	/** Reverse charge and 2B's credit in a month's 3B, both as the return states them (rupees). */
	const return3b = async (month: string) => {
		const collected = await service(app, Gstr3bInputs).collect(registrationId, month);
		const { summary, portal } = gstr3b({
			gstin: ONE_STORE_GSTIN,
			month,
			gstr1Portal: {},
			adjustments: [],
			...collected,
		});
		const itc = (portal as { itc_elg: { itc_avl: { ty: string; iamt: number; camt: number; samt: number }[] } })
			.itc_elg.itc_avl;
		const of = (ty: string) => itc.filter((r) => r.ty === ty).reduce((s, r) => s + r.iamt + r.camt + r.samt, 0);
		const payable = summary.find((row) => row.table === '3.1d');
		return {
			value: payable?.taxable ?? 0,
			payable: payable?.tax ?? 0,
			claimed: of('ISRC'),
			from2b: of('OTH'),
			takenBack: summary.find((row) => row.table === '4B')?.tax ?? 0,
			waitingForABill: collected.acceptedNotInBooks,
		};
	};
	const nothing = { value: 0, payable: 0, claimed: 0, from2b: 0, takenBack: 0, waitingForABill: 0 };

	it('is asked about, then posts once with one self-invoice, and the supplier is owed the bill alone', async () => {
		const asked = await draft('transport', 'T/100', false);
		expect(await refusal(bills().post(asked.id, owner))).toBe('expense_bill_reverse_charge_ask');
		const ready = await draft('transport', 'T/101');
		const runs = await raceAtOnce(3, () => bills().post(ready.id, owner));
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		const bill = await bills().get(ready.id);
		expect(bill).toMatchObject({ reverseCharge: true, totalINR: 10_000, cgstINR: 250, sgstINR: 250, igstINR: 0 });
		expect(await books.trial(TODAY)).toEqual({
			'Freight inward': rs(10_000),
			Suppliers: rs(-10_000),
			'Input GST (reverse charge)': rs(500),
			'GST payable on reverse charge': rs(-500),
		});
		const made = await invoices.issuedForGstin(registrationId, '2026-04-01', TODAY);
		expect(made).toHaveLength(1);
		expect(made[0]).toMatchObject({
			id: bill.selfInvoiceId,
			number: bill.selfInvoiceNumber,
			supplierGstin: CARRIER,
			rule: { key: 'goods_transport', ratePercent: 5, supplier: 'any', registeredPaper: 'self_invoice' },
			date: TODAY,
			taxableINR: 10_000,
			taxINR: 500,
			interState: false,
		});
		expect(made[0]?.supplierBillNumber).toBeUndefined();
		// Its tax is in the return of the self-invoice's own month, as the rule data stands, paid and claimed once.
		expect(await return3b('2026-06')).toEqual(nothing);
		expect(await return3b('2026-07')).toEqual({ ...nothing, value: 10_000, payable: 500, claimed: 500 });
	});

	it('an advocate of another State: 18% as IGST', async () => {
		const bill = await bills().post((await draft('fee', 'A/1')).id, owner);
		expect(bill).toMatchObject({ totalINR: 25_000, igstINR: 4_500, cgstINR: 0, sgstINR: 0 });
		expect(await invoices.get(bill.selfInvoiceId as string)).toMatchObject({
			supplierGstin: ADVOCATE,
			interState: true,
			igstINR: 4_500,
		});
		expect(await return3b('2026-07')).toEqual({ ...nothing, value: 35_000, payable: 5_000, claimed: 5_000 });
	});

	it('its line in the supplier’s 2B finds the bill, claims nothing and holds nothing up', async () => {
		const inv = (inum: string, txval: number, tax: Record<string, number>, rev: string) => ({
			inum,
			dt: '10-06-2026',
			txval,
			igst: 0,
			cgst: 0,
			sgst: 0,
			...tax,
			rev,
			itcavl: 'Y',
		});
		await service(app, Gstr2bService).import(
			Gstr2bImportWrite.parse({
				gstRegistrationId: registrationId,
				file: {
					data: {
						gstin: ONE_STORE_GSTIN,
						rtnprd: '062026',
						gendt: '14-07-2026',
						docdata: {
							b2b: [
								{
									ctin: CARRIER,
									trdnm: 'Kolkata Carriers',
									inv: [inv('T/101', 10_000, { cgst: 250, sgst: 250 }, 'Y')],
								},
								// The advocate did not mark it as reverse charge.
								{ ctin: ADVOCATE, trdnm: 'R Dutta', inv: [inv('A/1', 25_000, { igst: 4_500 }, 'N')] },
							],
						},
					},
				},
			}),
			owner,
		);
		const { rows } = await service(app, Gstr2bService).rows(registrationId, '2026-06');
		expect(rows.map((row) => [row.number, row.result, row.reverseCharge, row.action])).toEqual([
			['T/101', 'matched', true, 'accept'],
			['A/1', 'matched', true, 'accept'],
		]);
		expect(await return3b('2026-06')).toEqual(nothing);
		expect(await return3b('2026-07')).toEqual({ ...nothing, value: 35_000, payable: 5_000, claimed: 5_000 });
		// Unpaid past rule 37's days: the tax was never the supplier's to receive, so nothing is taken back.
		for (const month of ['2026-12', '2027-01']) expect(await return3b(month)).toEqual(nothing);
	});

	it('is paid on the GST payment voucher, which says the tax we pay', async () => {
		const bill = (await bills().list({ status: 'posted' })).find((each) => each.billNumber === 'T/101');
		const { voucher } = await pay(bill as ExpenseBill, TODAY);
		expect(voucher).toMatchObject({ paper: 'paymentVoucher', amountINR: 10_000, reverseChargeTaxINR: 500 });
		expect((await books.trial(TODAY))['Suppliers']).toBe(rs(-25_000));
	});

	describe('once the rule data puts the tax in the month of the earlier of payment and self-invoice', () => {
		const approvedAndFiled = async (returnType: 'GSTR-1' | 'GSTR-3B', month: string) => {
			const returns = service(app, GstReturnsService);
			let draft = await returns.prepare(
				GstReturnPrepare.parse({ gstRegistrationId: registrationId, returnType, month }),
				owner,
			);
			expect(draft.problems).toEqual([]);
			for (const to of ['checked', 'approved'] as const)
				draft = await returns.step(draft.id, { to, version: draft.version }, owner);
			await service(app, LedgerService).markFiled(
				GstReturnFilingWrite.parse({
					gstRegistrationId: registrationId,
					returnType,
					month,
					arn: `AA${month.replace('-', '')}1234567`,
					filedOn: TODAY,
					acknowledgement: null,
				}),
				owner,
			);
		};
		/** A return is approved, then filed, after every one before it; a month's GSTR-1 before its GSTR-3B. */
		const filedUpTo = async (last: string) => {
			for (const month of ['2026-04', '2026-05', '2026-06'].filter((each) => each <= last))
				for (const returnType of ['GSTR-1', 'GSTR-3B'] as const) await approvedAndFiled(returnType, month);
		};
		beforeAll(async () => {
			await service(app, GstOpeningService).record(
				GstOpeningWrite.parse({
					gstRegistrationId: registrationId,
					month: '2026-04',
					basis: 'none',
					lastPeriod: null,
					credit: { igst: 0, cgst: 0, sgst: 0 },
					toReclaim: { igst: 0, cgst: 0, sgst: 0 },
					expectedUpdatedAt: null,
				}),
				owner,
			);
			// June's GSTR-2B is in; the months before it brought no bill.
			for (const month of ['04', '05'])
				await service(app, Gstr2bService).import(
					Gstr2bImportWrite.parse({
						gstRegistrationId: registrationId,
						file: {
							data: {
								gstin: ONE_STORE_GSTIN,
								rtnprd: `${month}2026`,
								gendt: `14-0${Number(month) + 1}-2026`,
								docdata: { b2b: [] },
							},
						},
					}),
					owner,
				);
			await store()
				.collection('accountsTemplates')
				.updateOne(
					{ code: 'RS-GST-RETURNS' },
					{ $set: { 'versions.$[].content.entries.$[rule].code': 'earliest' } },
					{ arrayFilters: [{ 'rule.key': 'rcm_tax_period' }] },
				);
		});
		beforeEach(async () => {
			for (const made of ['gstReturns', 'gstReturnDrafts']) await store().collection(made).deleteMany({});
		});
		const taxMonth = async (bill: ExpenseBill) =>
			(await invoices.get(bill.selfInvoiceId as string))?.taxOn?.slice(0, 7);

		// [what, bill, the day it is paid, the last month filed before, the month its tax is in]
		it.each([
			['a transporter paid after the self-invoice', 'transport', 'T/201', TODAY, '', '2026-07'],
			['a transporter paid before it', 'transport', 'T/202', '2026-06-25', '', '2026-06'],
			['a transporter paid before it, June filed', 'transport', 'T/203', '2026-06-25', '2026-06', '2026-07'],
			['an advocate paid before it', 'fee', 'A/202', '2026-06-25', '', '2026-06'],
			['an advocate paid before it, June filed', 'fee', 'A/203', '2026-06-25', '2026-06', '2026-07'],
		] as const)('%s', async (_what, kind, number, paidOn, lastFiled, expected) => {
			const before = { june: await return3b('2026-06'), july: await return3b('2026-07') };
			await filedUpTo(lastFiled);
			const bill = await bills().post((await draft(kind, number)).id, owner);
			expect(await taxMonth(bill)).toBe('2026-07');
			const paid = await pay(bill, paidOn);
			expect(await taxMonth(bill)).toBe(expected);
			const tax = kind === 'transport' ? 500 : 4_500;
			const after = { june: await return3b('2026-06'), july: await return3b('2026-07') };
			expect([after.june.payable - before.june.payable, after.july.payable - before.july.payable]).toEqual(
				expected === '2026-06' ? [tax, 0] : [0, tax],
			);
			expect(after.june.claimed + after.july.claimed).toBe(before.june.claimed + before.july.claimed + tax);
			// The payment cancelled while June is open: back to the self-invoice's own month.
			const { voucher } = paid;
			await service(app, SelfInvoicesService).cancelPaymentVoucher(
				voucher.id,
				{ reason: 'Typed for the test' },
				owner,
			);
			expect(await taxMonth(bill)).toBe('2026-07');
			await bills().cancel(bill.id, 'Typed for the test', owner);
			expect([await return3b('2026-06'), await return3b('2026-07')]).toEqual([before.june, before.july]);
		});

		it('a bill whose tax is in a return already filed stays, though the self-invoice’s own month is open', async () => {
			const bill = await bills().post((await draft('fee', 'A/204')).id, owner);
			const { voucher } = await pay(bill, '2026-06-25');
			await filedUpTo('2026-06');
			await service(app, SelfInvoicesService).cancelPaymentVoucher(
				voucher.id,
				{ reason: 'Typed for the test' },
				owner,
			);
			expect(await taxMonth(bill)).toBe('2026-06');
			expect(await refusal(bills().cancel(bill.id, 'Typed for the test', owner))).toBe(
				'expense_bill_self_invoice_filed',
			);
		});
	});
});
