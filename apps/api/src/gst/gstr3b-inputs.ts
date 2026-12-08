import { Inject, Injectable } from '@nestjs/common';
import { VoucherKind, type JournalVoucher, type SelfInvoice } from '@saha-textile/contracts';
import {
	claimFrom2b,
	day180,
	defaultStockLocation,
	resolveRole,
	isdCreditInBooks,
	reversedInBooks,
	rule37,
	type GeneralLedgerRepository,
	type Gstr3bInput,
	type ExpenseBillRepository,
	type LocationRepository,
	type PaymentVoucherRepository,
	type PurchaseEntryRepository,
	type Rule37Bill,
	type SelfInvoiceRepository,
	type SupplierPaymentRepository,
	type TaxHeads,
} from '@saha-textile/core-domain';

import {
	EXPENSE_BILL_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYMENT_VOUCHER_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	SELF_INVOICE_REPOSITORY,
	SUPPLIER_PAYMENT_REPOSITORY,
} from '../infra/tokens';
import { Gstr2bService } from './gstr2b.service';

const paise = (inr: number) => Math.round(inr * 100);
const addHeads = (a: TaxHeads, b: TaxHeads): TaxHeads => ({
	igst: a.igst + b.igst,
	cgst: a.cgst + b.cgst,
	sgst: a.sgst + b.sgst,
});
const PAGE = 200;

/** What GSTR-3B takes from the books and 2B, beyond the filed GSTR-1. */
export type Gstr3bBooks = Omit<Gstr3bInput, 'gstin' | 'month' | 'gstr1Portal' | 'adjustments'>;

/**
 * GSTR-3B's inputs for a GSTIN and month (accounts brief G6): reverse-charge self-invoices issued in the month, credit
 * from 2B's accepted lines, credit the books took back (s.17(5)(h)), and rule 37's 180-day reversals and reclaims.
 */
@Injectable()
export class Gstr3bInputs {
	constructor(
		@Inject(Gstr2bService) private readonly gstr2b: Pick<Gstr2bService, 'rows'>,
		@Inject(SELF_INVOICE_REPOSITORY) private readonly selfInvoices: Pick<SelfInvoiceRepository, 'issuedForGstin'>,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly ledger: Pick<GeneralLedgerRepository, 'chart' | 'listVouchers'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: Pick<PurchaseEntryRepository, 'postedBetween'>,
		@Inject(SUPPLIER_PAYMENT_REPOSITORY) private readonly payments: Pick<SupplierPaymentRepository, 'forEntry'>,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly expenseBills: Pick<ExpenseBillRepository, 'list' | 'get'>,
		@Inject(PAYMENT_VOUCHER_REPOSITORY) private readonly vouchers: Pick<PaymentVoucherRepository, 'forDocument'>,
	) {}

	async collect(gstRegistrationId: string, month: string): Promise<Gstr3bBooks> {
		const first = `${month}-01`;
		const [y, m] = month.split('-').map(Number) as [number, number];
		const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
		const locations = await this.locations.list();
		const here = new Set(locations.filter((l) => l.gstRegistrationId === gstRegistrationId).map((l) => l.id));
		const stock = locations.find((l) => l.id === defaultStockLocation(locations));
		const [invoices, twoB, books, rule] = await Promise.all([
			this.selfInvoices.issuedForGstin(gstRegistrationId, first, last),
			this.gstr2b.rows(gstRegistrationId, month),
			this.fromBooks(first, last, here),
			this.rule37(month, last, stock?.gstRegistrationId === gstRegistrationId, here),
		]);
		return {
			selfInvoices: invoices.map((s) => ({
				taxable: paise(s.taxableINR),
				igst: paise(s.igstINR),
				cgst: paise(s.cgstINR),
				sgst: paise(s.sgstINR),
				// Revision 10, H2: claimed in 4(A)(2).
				importOfServices: !!s.importOfServices,
			})),
			blockedReverseCharge: await this.blockedReverseCharge(invoices),
			twoBImported: twoB.doc !== null,
			itc2b: claimFrom2b(twoB.rows),
			acceptedNotInBooks: twoB.rows.filter((r) => r.result === 'only_2b' && r.action === 'accept').length,
			reversedInBooks: books.reversed,
			rule37: rule.reversed,
			reclaimed: rule.reclaimed,
			isdCredit: books.isd,
		};
	}

	/** Input tax the books took back between two days at a GSTIN's locations (GSTR-9 table 7). */
	async reversedFor(gstRegistrationId: string, from: string, to: string): Promise<TaxHeads> {
		const here = new Set(
			(await this.locations.list()).filter((l) => l.gstRegistrationId === gstRegistrationId).map((l) => l.id),
		);
		const [books, invoices] = await Promise.all([
			this.fromBooks(from, to, here),
			this.selfInvoices.issuedForGstin(gstRegistrationId, from, to),
		]);
		// D7.10 (a): 3B's 4(B)(1) carries the blocked reverse-charge tax, so the year's reversals do too (table 7).
		return addHeads(books.reversed, await this.blockedReverseCharge(invoices));
	}

	/**
	 * CA question D7.10 (a): the blocked part (s.17(5)) of the reverse-charge tax on bills whose self-invoices were
	 * issued (an expense bill's blocked lines); 4(B)(1) takes it back, as the books keep it in the expense's cost.
	 */
	private async blockedReverseCharge(invoices: readonly SelfInvoice[]): Promise<TaxHeads> {
		const blocked: TaxHeads = { igst: 0, cgst: 0, sgst: 0 };
		for (const invoice of invoices) {
			const bill = invoice.expenseBillId ? await this.expenseBills.get(invoice.expenseBillId) : null;
			const tax = paise(bill?.blockedTaxINR ?? 0);
			if (invoice.interState) blocked.igst += tax;
			else {
				const half = Math.round(tax / 2);
				blocked.cgst += half;
				blocked.sgst += tax - half;
			}
		}
		return blocked;
	}

	/**
	 * From the month's vouchers at the GSTIN's locations: 4B(1), input tax the books took back, and 4A(4), credit an ISD
	 * distributed to it; nothing before the books are set up.
	 */
	private async fromBooks(
		from: string,
		to: string,
		here: ReadonlySet<string>,
	): Promise<{ reversed: TaxHeads; isd: TaxHeads }> {
		const chart = await this.ledger.chart();
		let ids: Record<keyof TaxHeads, string>;
		try {
			ids = {
				igst: resolveRole(chart.ledgers, 'input_igst').id,
				cgst: resolveRole(chart.ledgers, 'input_cgst').id,
				sgst: resolveRole(chart.ledgers, 'input_sgst').id,
			};
		} catch {
			return { reversed: { igst: 0, cgst: 0, sgst: 0 }, isd: { igst: 0, cgst: 0, sgst: 0 } };
		}
		const vouchers: JournalVoucher[] = [];
		for (let page = 1; ; page += 1) {
			const found = await this.ledger.listVouchers({
				from,
				to,
				kinds: VoucherKind.options,
				search: '',
				page,
				pageSize: PAGE,
			});
			vouchers.push(...found.items);
			if (vouchers.length >= found.total || !found.items.length) break;
		}
		return { reversed: reversedInBooks(vouchers, ids, here), isd: isdCreditInBooks(vouchers, ids, here) };
	}

	/**
	 * Rule 37 over bills whose 180 days have ended by the month's last day: purchase entries when the GSTIN holds the
	 * stock location, and expense bills billed to its locations (brief 25 EB2), on their claimable tax.
	 */
	private async rule37(month: string, last: string, stockHere: boolean, here: ReadonlySet<string>) {
		const from = `${Number(month.slice(0, 4)) - 2}-04-01`;
		const due = stockHere
			? (await this.entries.postedBetween(from, last)).filter(
					(e) => e.itcClaimable && e.supplierGstin && day180(e.billDate) <= last,
				)
			: [];
		const expense = (await this.expenseBills.list({ status: 'posted', from, to: last })).filter(
			(b) =>
				here.has(b.locationId) &&
				!!b.supplierGstin &&
				b.cgstINR + b.sgstINR + b.igstINR > 0 &&
				day180(b.billDate) <= last,
		);
		const expenseBills: Rule37Bill[] = await Promise.all(
			expense.map(async (b) => ({
				entryId: b.id,
				billDate: b.billDate,
				totalPaise: paise(b.totalINR),
				creditedPaise: 0,
				tax: { igst: paise(b.igstINR), cgst: paise(b.cgstINR), sgst: paise(b.sgstINR) },
				payments: (await this.vouchers.forDocument('expenseBill', b.id))
					.filter((v) => v.status === 'paid')
					.map((v) => ({ paidOn: v.date, paise: paise(v.amountINR) })),
			})),
		);
		const bills: Rule37Bill[] = await Promise.all(
			due.map(async (e) => ({
				entryId: e.id,
				billDate: e.billDate,
				totalPaise: paise(e.totals.totalINR),
				creditedPaise: paise(e.creditedINR),
				tax: { igst: paise(e.totals.igstINR), cgst: paise(e.totals.cgstINR), sgst: paise(e.totals.sgstINR) },
				payments: (await this.payments.forEntry(e.id))
					.filter((p) => !p.reversedAt)
					.map((p) => ({ paidOn: p.paidOn, paise: paise(p.amountINR) })),
			})),
		);
		return rule37([...bills, ...expenseBills], month);
	}
}
