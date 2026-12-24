import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type {
	GstLapsedCredit,
	GstLapsedCreditPost,
	GstLapsedCreditQuery,
	GstLapsedCreditRow,
} from '@saha-textile/contracts';
import {
	LAPSED_CREDIT_LEDGER,
	annualFiledOn,
	claimMonths,
	billMatchKey,
	defaultStockLocation,
	financialYear,
	istDay,
	lapseVoucherDay,
	lapsedCredit,
	lapsedCreditPosting,
	schemeOn,
	type CompanyRepository,
	type ExpenseBillRepository,
	type GstReturnRepository,
	type Gstr2bRepository,
	type LapseBill,
	type PurchaseEntryRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import {
	COMPANY_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	GST_RETURN_REPOSITORY,
	GSTR2B_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { gstLaw } from './gst-law-entries';
import { GstLocations } from './gst-locations';
import { LateInputClaims } from './late-input-claims';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const paise = (inr: number) => Math.round(inr * 100);
/** The write-off's key: one journal per bill, whoever asks and however often. */
const keyOf = (kind: string, billId: string) => `gstLapsedCredit:${kind}:${billId}`;

/**
 * Audit 2 C-07 (s.16(4)): credit the books took on a bill and can no longer claim, by GSTIN and GST year: never claimed
 * in a GSTR-3B filed by the day the claim ended (RS-GST by the supplier's invoice date, or the GSTR-9 of the bill's GST
 * year if filed earlier), or claimed in one filed after it, read from the GSTIN's 2Bs and its filings. Each bill's lost
 * credit is written off once, by a journal: the time-barred input tax ledger (an expense; whether a purchase's should
 * join the stock's cost is the CA's point) against the input tax heads at the bill's location, dated in the first month
 * still open for input tax on or after the day it was lost.
 */
@Injectable()
export class GstLapsedCreditService {
	constructor(
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getRegistration' | 'getProfile'>,
		@Inject(GstLocations) private readonly places: Pick<GstLocations, 'under'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(GSTR2B_REPOSITORY) private readonly imports: Pick<Gstr2bRepository, 'listForRegistration'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: Pick<PurchaseEntryRepository, 'postedBetween'>,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly expenseBills: Pick<ExpenseBillRepository, 'list'>,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		@Inject(LedgerService)
		private readonly ledger: Pick<
			LedgerService,
			'post' | 'ensureRoleLedger' | 'voucherByKey' | 'closedForInputTax'
		>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		/** Audit A-21: a bill booked late is claimed in the month its claim voucher is dated; without it, none. */
		@Optional()
		@Inject(LateInputClaims)
		private readonly lateClaims: Pick<LateInputClaims, 'at'> | null = null,
	) {}

	/** The GSTIN's lost credit, bill by bill, with each GST year's totals. */
	async list(query: GstLapsedCreditQuery, now = new Date()): Promise<GstLapsedCredit> {
		const registration = await this.company.getRegistration(query.gstRegistrationId);
		if (!registration) throw new NotFoundException(accountsRefusal('gst_registration_unknown'));
		const today = istDay(now);
		const [places, law, filings, imports, profile] = await Promise.all([
			this.places.under(registration.id),
			gstLaw(this.templates),
			this.filings.list(),
			this.imports.listForRegistration(registration.id),
			this.company.getProfile(),
		]);
		const from = profile?.booksStartOn ?? null;
		if (!places.here.size || !from) return { gstin: registration.gstin, rows: [], years: [] };
		const stock = defaultStockLocation(places.all);
		const [entries, expenseBills] = await Promise.all([
			this.entries.postedBetween(from, today),
			this.expenseBills.list({ status: 'posted', from, to: today }),
		]);
		const bill = (b: Omit<LapseBill, 'taxable'>, taxableINR: number): LapseBill => ({
			...b,
			taxable: paise(taxableINR),
			supplierGstin: b.supplierGstin.toUpperCase(),
		});
		const bills: LapseBill[] = [
			...entries.flatMap((e) => {
				const locationId = e.locationId ?? stock ?? '';
				const tax = {
					igst: paise(e.totals.igstINR),
					cgst: paise(e.totals.cgstINR),
					sgst: paise(e.totals.sgstINR),
				};
				return places.here.has(locationId) &&
					e.itcClaimable &&
					e.supplierGstin &&
					tax.igst + tax.cgst + tax.sgst
					? [
							bill(
								{
									kind: 'purchase',
									locationId,
									entryId: e.id,
									entryNumber: e.number ?? '',
									supplierGstin: e.supplierGstin,
									supplierName: e.supplierName,
									billNumber: e.billNumber,
									billDate: e.billDate,
									...tax,
								},
								e.totals.taxableINR,
							),
						]
					: [];
			}),
			// An expense bill's claimable tax only: its blocked part was never credit (brief 25 EB2). Reverse-charge tax is
			// claimed through its self-invoice, never through 2B, so no 2B can lose it (NB-09).
			...expenseBills.flatMap((b) =>
				places.here.has(b.locationId) &&
				b.supplierGstin &&
				!b.reverseCharge &&
				b.igstINR + b.cgstINR + b.sgstINR > 0
					? [
							bill(
								{
									kind: 'expense',
									locationId: b.locationId,
									entryId: b.id,
									entryNumber: b.number ?? '',
									supplierGstin: b.supplierGstin,
									supplierName: b.supplierName,
									billNumber: b.billNumber,
									billDate: b.billDate,
									igst: paise(b.igstINR),
									cgst: paise(b.cgstINR),
									sgst: paise(b.sgstINR),
								},
								b.taxableINR,
							),
						]
					: [],
			),
		].filter((b) => !query.year || financialYear(b.billDate.slice(0, 7), law)?.label === query.year);
		const filed3b = new Map(
			filings
				.filter((f) => f.gstRegistrationId === registration.id && f.returnType === 'GSTR-3B')
				.map((f) => [f.month, f.filedOn] as const),
		);
		// A-21: a bill booked late claims by its own voucher: the month that voucher is dated is the return it was
		// claimed in, whatever 2B said of its month.
		const claims = new Map(claimMonths(imports, bills, law));
		const billOf = new Map(bills.map((b) => [b.entryId, b]));
		for (const claim of (await this.lateClaims?.at(places.here)) ?? []) {
			const late = billOf.get(claim.billId);
			if (late)
				claims.set(
					billMatchKey(late.supplierGstin, late.billNumber, late.billDate, law),
					claim.date.slice(0, 7),
				);
		}
		const lost = lapsedCredit({
			bills,
			claims,
			filed3b,
			law,
			annual: annualFiledOn(filings, registration.id, law),
			schemeOf: (month) => schemeOn(registration, month),
			today,
		});
		const rows: GstLapsedCreditRow[] = [];
		for (const l of lost) {
			const voucher = await this.ledger.voucherByKey(keyOf(l.bill.kind, l.bill.entryId));
			rows.push({
				billId: l.bill.entryId,
				kind: l.bill.kind,
				number: l.bill.entryNumber,
				billNumber: l.bill.billNumber,
				billDate: l.bill.billDate,
				supplierGstin: l.bill.supplierGstin,
				supplierName: l.bill.supplierName,
				gstYear: l.gstYear,
				endsOn: l.endsOn,
				lapsedOn: l.lapsedOn,
				reason: l.reason,
				claimedIn: l.claimedIn,
				claimFiledOn: l.claimFiledOn,
				locationId: l.bill.locationId,
				tax: { igst: l.bill.igst, cgst: l.bill.cgst, sgst: l.bill.sgst },
				voucherId: voucher?.id ?? null,
				voucherNumber: voucher?.number ?? null,
			});
		}
		return { gstin: registration.gstin, rows, years: yearsOf(rows) };
	}

	/**
	 * Writes one bill's lost credit off: refused for a bill whose credit is not lost (`gst_lapse_unknown`) or when no
	 * month from the day it was lost is open for input tax (`gst_lapse_no_open_month`); a bill written off already gives
	 * its journal again.
	 */
	async writeOff(
		write: GstLapsedCreditPost,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<GstLapsedCreditRow> {
		const view = await this.list({ gstRegistrationId: write.gstRegistrationId }, now);
		const row = view.rows.find((r) => r.billId === write.billId && r.kind === write.kind);
		if (!row) throw refuse('gst_lapse_unknown');
		if (row.voucherId) return row;
		const date = lapseVoucherDay(
			row.lapsedOn,
			await this.ledger.closedForInputTax(write.gstRegistrationId),
			istDay(now).slice(0, 7),
		);
		if (!date) throw refuse('gst_lapse_no_open_month');
		const by = principal?.userId ?? null;
		const ledgerId = await this.ledger.ensureRoleLedger(
			LAPSED_CREDIT_LEDGER.role,
			LAPSED_CREDIT_LEDGER.name,
			LAPSED_CREDIT_LEDGER.groupKey,
			by,
		);
		const voucher = await this.transactions.withTransaction((context) =>
			this.ledger.post(
				{
					kind: 'journal',
					date,
					narration: `Input tax time-barred (s.16(4)): ${row.supplierName} bill ${row.billNumber} of ${row.billDate}, claim ended ${row.endsOn}`,
					source: { type: 'gstLapsedCredit', id: row.billId, number: row.number || null },
					idempotencyKey: keyOf(row.kind, row.billId),
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
					lines: lapsedCreditPosting(row.tax).map(({ role, ...amounts }) => ({
						ledger: role === LAPSED_CREDIT_LEDGER.role ? { id: ledgerId } : { role },
						locationId: row.locationId,
						...amounts,
					})),
				},
				context,
				by,
			),
		);
		return { ...row, voucherId: voucher.id, voucherNumber: voucher.number };
	}
}

/** Each GST year's bills, lost credit and how much of it is written off, oldest year first. */
function yearsOf(rows: readonly GstLapsedCreditRow[]): GstLapsedCredit['years'] {
	const years = new Map<string, GstLapsedCredit['years'][number]>();
	for (const row of rows) {
		const year = years.get(row.gstYear) ?? {
			year: row.gstYear,
			bills: 0,
			tax: { igst: 0, cgst: 0, sgst: 0 },
			writtenOff: 0,
		};
		const total = row.tax.igst + row.tax.cgst + row.tax.sgst;
		years.set(row.gstYear, {
			year: row.gstYear,
			bills: year.bills + 1,
			tax: {
				igst: year.tax.igst + row.tax.igst,
				cgst: year.tax.cgst + row.tax.cgst,
				sgst: year.tax.sgst + row.tax.sgst,
			},
			writtenOff: year.writtenOff + (row.voucherId ? total : 0),
		});
	}
	return [...years.values()].sort((a, b) => a.year.localeCompare(b.year));
}
