import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { VoucherSourceType } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	CHARGE_SOURCES,
	chargesWithoutInvoice,
	feesTaken,
	INPUT_TAX_SOURCES,
	inputTaxNotListed,
	type InputTaxVoucher,
} from '../src/gst/input-tax-sources';
import { VOUCHER_SOURCES } from '../src/ledger/voucher-sources';

/** The one list of what books input tax (review R2-02, R4-14). */

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Every shipping file that names an input tax ledger's role, with the sources it posts for. None: it only reads the
 * ledgers. A new posting of input tax fails here until its file is listed, and its source must claim its credit.
 */
const POSTS: Record<string, VoucherSourceType[]> = {
	'packages/core-domain/src/ledger/money-postings.ts': ['purchaseEntry', 'purchaseReturn'],
	'packages/core-domain/src/ledger/expense-bills.ts': ['expenseBill', 'expenseBillCreditNote'],
	'packages/core-domain/src/ledger/foreign-receipt.ts': ['orderPayment'],
	'packages/core-domain/src/settlements/settlement-rules.ts': ['settlement', 'feeInvoice'],
	'packages/core-domain/src/bank/reconcile-rules.ts': ['bankLine'],
	'apps/api/src/banks/reconcile.service.ts': ['bankLine'],
	'packages/core-domain/src/cash/cash-rules.ts': ['pettyExpense'],
	'packages/core-domain/src/disputes/dispute-rules.ts': ['paymentDispute'],
	'packages/core-domain/src/locations/transfer-rules.ts': ['stockTransfer'],
	'packages/core-domain/src/invoicing/paypal-refund-rules.ts': ['paypalRefund'],
	'packages/core-domain/src/invoicing/credit-note-rules.ts': [
		'creditNoteInputTax',
		'creditNoteInputTaxCancel',
		'debitNoteInputTax',
		'stockAdjustment',
		'purchaseItcReversal',
	],
	'packages/core-domain/src/gst/gstr3b-rules.ts': ['gstSetOff', 'isdDistribution'],
	'packages/core-domain/src/gst/lapsed-credit.ts': ['gstLapsedCredit'],
	'packages/core-domain/src/ledger/books-import.ts': ['import'],
	// Read only: the chart and its roles, the edited voucher's tax lines, the returns' and the overview's reading.
	'packages/core-domain/src/ledger/chart.ts': [],
	'packages/core-domain/src/ledger/roles.ts': [],
	'packages/core-domain/src/ledger/voucher-sources.ts': [],
	'packages/core-domain/src/ledger/edit-tax-lines.ts': [],
	'packages/core-domain/src/ledger/overview-rules.ts': [],
	'packages/core-domain/src/gst/opening-gst-credit.ts': [],
	'packages/adapters-db-mongo/src/migrations/gst-credit-by-return.ts': [],
	'apps/api/src/gst/input-tax-documents.ts': [],
	'apps/api/src/gst/late-input-claims.ts': [],
	'apps/api/src/gst/gst-set-off.service.ts': [],
	'apps/api/src/gst/gstr3b-inputs.ts': [],
	'apps/api/src/gst/gst-by-month.service.ts': [],
};

const shipping = (dir: string): string[] =>
	readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
		.filter((file) => file.endsWith('.ts') && !/\.(test|spec)\.ts$/.test(file))
		.map((file) => join(ROOT, dir, file));

describe('where input tax is booked', () => {
	it('every file that posts it is listed, and each of its sources says how the credit is claimed', () => {
		const dirs = ['packages/core-domain/src', 'packages/adapters-db-mongo/src', 'apps/api/src'];
		const found = dirs
			.flatMap(shipping)
			.filter((file) => /\binput_(?:igst|cgst|sgst|\$\{)|\bruleEntryRows\(/.test(readFileSync(file, 'utf8')))
			.map((file) => relative(ROOT, file).replaceAll('\\', '/'));
		expect(found.sort()).toEqual(Object.keys(POSTS).sort());
		const unclaimed = Object.values(POSTS)
			.flat()
			.filter((source) => INPUT_TAX_SOURCES[source] === 'none');
		expect(unclaimed).toEqual([]);
	});

	it('places every voucher source once', () => {
		expect(Object.keys(INPUT_TAX_SOURCES).sort()).toEqual(Object.keys(VOUCHER_SOURCES).sort());
		expect([...CHARGE_SOURCES].sort()).toEqual([
			'bankLine',
			'orderPayment',
			'paymentDispute',
			'paypalRefund',
			'settlement',
		]);
	});
});

const INPUT = { igst: 'led_igst', cgst: 'led_cgst', sgst: 'led_sgst' };
const HERE = new Set(['loc_bar']);
const entry = (type: string | null, igst: number, over: Partial<InputTaxVoucher> = {}): InputTaxVoucher => ({
	number: `JV/${type}`,
	date: '2026-05-10',
	kind: 'journal',
	source: type ? { type, id: 'x' } : null,
	lines: [
		{ ledgerId: 'led_igst', locationId: 'loc_bar', debitPaise: Math.max(0, igst), creditPaise: Math.max(0, -igst) },
		{ ledgerId: 'led_other', locationId: 'loc_bar', debitPaise: 0, creditPaise: igst },
	],
	...over,
});

describe('input tax no bill here claims', () => {
	it.each<[string, InputTaxVoucher, boolean]>([
		['a purchase entry has its bill', entry('purchaseEntry', 180), false],
		['a payout’s charge waits for its invoice', entry('settlement', 180), false],
		['a journal typed by hand', entry(null, 180), true],
		['a source that should book none', entry('payroll', 180), true],
		['a source retired since', entry('oldImport', 180), true],
		['the opening balances', entry(null, 180, { kind: 'opening' }), false],
		['one that takes input tax out', entry(null, -180), false],
		[
			'another GSTIN’s location',
			entry(null, 180, { lines: [{ ...entry(null, 180).lines[0]!, locationId: 'loc_tr' }] }),
			false,
		],
	])('%s', (_what, voucher, listed) => {
		expect(inputTaxNotListed([voucher], INPUT, HERE)).toEqual(
			listed
				? [
						{
							why: 'input_tax_not_listed',
							supplierName: '',
							number: voucher.number,
							billId: null,
							tax: { igst: 180, cgst: 0, sgst: 0 },
						},
					]
				: [],
		);
	});
});

describe('the fees a gateway took with its disputes and refunds', () => {
	it('are the charges and the GST on them, one given back taken off', () => {
		const line = (ledgerId: string, paise: number) => ({
			ledgerId,
			locationId: 'loc_bar',
			debitPaise: Math.max(0, paise),
			creditPaise: Math.max(0, -paise),
		});
		const of = (charged: number, gst: number) => ({
			lines: [line('led_fees', charged), line('led_igst', gst), line('led_paypal', -charged - gst)],
		});
		expect(feesTaken([of(1_000, 180), of(500, 90), of(-500, -90)], 'led_fees', INPUT)).toEqual({
			chargesPaise: 1_000,
			gstPaise: 180,
		});
		expect(feesTaken([], 'led_fees', INPUT)).toEqual({ chargesPaise: 0, gstPaise: 0 });
	});
});

describe('charges whose invoice has not come', () => {
	it('adds a provider’s month up, oldest first, and leaves one the provider gave back', () => {
		const tax = (igst: number) => ({ igst, cgst: 0, sgst: 0 });
		expect(
			chargesWithoutInvoice([
				{ provider: 'PayPal', month: '2026-06', tax: tax(90) },
				{ provider: 'CCAvenue', month: '2026-05', tax: tax(360) },
				{ provider: 'CCAvenue', month: '2026-05', tax: tax(40) },
				{ provider: 'PayPal', month: '2026-05', tax: tax(18) },
				{ provider: 'PayPal', month: '2026-05', tax: tax(-18) },
			]).map((row) => [row.why, row.supplierName, row.number, row.tax.igst]),
		).toEqual([
			['charge_without_invoice', 'CCAvenue', '2026-05', 400],
			['charge_without_invoice', 'PayPal', '2026-06', 90],
		]);
	});
});
