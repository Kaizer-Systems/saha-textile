import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
	Gstr2bDecision,
	Gstr2bImport,
	Gstr2bImportWrite,
	Gstr2bQuery,
	Gstr2bRow,
	Gstr2bView,
} from '@saha-textile/contracts';
import {
	claimFrom2b,
	claimedBillKeys,
	countResults,
	defaultStockLocation,
	istDay,
	lastClaimMonth,
	normalizeBillNumber,
	notesOnUnclaimedBills,
	parseGstr2b,
	reconcile2b,
	settledInvoiceKeys,
	type AdminUserRepository,
	type BooksBill,
	type CompanyRepository,
	type ExpenseBillRepository,
	type GstReturnRepository,
	type Gstr2bRepository,
	type ImsAction,
	type PurchaseEntryRepository,
	type PurchaseReturnRepository,
	type TransferRepository,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import {
	ADMIN_USER_REPOSITORY,
	COMPANY_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	GST_RETURN_REPOSITORY,
	GSTR2B_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
	TRANSFER_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { GstLocations } from './gst-locations';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const paise = (inr: number) => Math.round(inr * 100);
/** A bill's taxable value and tax, in rupees. */
type TaxLike = { taxableINR: number; igstINR: number; cgstINR: number; sgstINR: number };
const monthEnd = (month: string) => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/**
 * GSTR-2B against our purchases (accounts brief G5). The 2B file downloaded from the portal is imported per GSTIN and
 * month; every look matches it again to our posted bills (nothing is written until someone records what was done on the
 * portal for a line). The credit GSTR-3B may claim is the accepted lines' credit (core `claimFrom2b`). Once the month's
 * GSTR-3B is filed, its 2B can't change.
 */
@Injectable()
export class Gstr2bService {
	constructor(
		@Inject(GSTR2B_REPOSITORY) private readonly imports: Gstr2bRepository,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getRegistration'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: Pick<PurchaseEntryRepository, 'postedBetween'>,
		/** Audit V-02: a GSTIN's locations by the one location→registration rule (`GstLocations`). */
		@Inject(GstLocations) private readonly places: Pick<GstLocations, 'under'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly expenseBills: Pick<ExpenseBillRepository, 'list'>,
		/** Audit V-16: branch invoices another GSTIN of the company issued to this one. */
		@Inject(TRANSFER_REPOSITORY) private readonly transfers: Pick<TransferRepository, 'branchInvoicesTo'>,
		/** Audit 2 C-15: our debit notes, which name the supplier's credit note that settled them. */
		@Inject(PURCHASE_RETURN_REPOSITORY) private readonly returns: Pick<PurchaseReturnRepository, 'forSupplier'>,
	) {}

	private async registration(id: string) {
		const registration = await this.company.getRegistration(id);
		if (!registration) throw new NotFoundException(accountsRefusal('gst_registration_unknown'));
		return registration;
	}

	/** True once the month's GSTR-3B is filed for the GSTIN. */
	private async locked(gstRegistrationId: string, month: string): Promise<boolean> {
		return (await this.filings.list()).some(
			(f) => f.gstRegistrationId === gstRegistrationId && f.returnType === 'GSTR-3B' && f.month === month,
		);
	}

	private async nameOf(principal: AuthenticatedPrincipal | undefined): Promise<string> {
		if (!principal) return '';
		const user = await this.admins.findById(principal.userId).catch(() => null);
		return user?.displayName || user?.email || user?.username || principal.userId;
	}

	/**
	 * Our bills that may show in this month's 2B: posted with credit, from a supplier with a GSTIN, dated by the month's
	 * end and still within the s.16(4) time limit, and not settled in an earlier month's 2B (one kept pending there
	 * stays open: audit 2 C-15). Each counts at the GSTIN of its location (audit V-02): a purchase at the location it was
	 * received at (audit 2 A-04), an expense bill (brief 25 EB2) at the one it is billed to, with its claimable tax only,
	 * so accepting one never claims the blocked part. A branch invoice another GSTIN of the company sent here counts once
	 * its goods arrived, with the tax on what arrived, as the receipt booked it (audit V-16).
	 */
	async booksBills(gstRegistrationId: string, month: string): Promise<BooksBill[]> {
		const places = await this.places.under(gstRegistrationId);
		if (!places.here.size) return [];
		const stock = defaultStockLocation(places.all);
		const from = `${Number(month.slice(0, 4)) - 2}-04-01`;
		const to = monthEnd(month);
		const earlier = (await this.imports.listForRegistration(gstRegistrationId)).filter((i) => i.month < month);
		const seen = settledInvoiceKeys(earlier);
		const unseen = (b: BooksBill) => !seen.has(`${b.supplierGstin}|invoice|${normalizeBillNumber(b.billNumber)}`);
		const [entries, expenseBills, branches] = await Promise.all([
			this.entries.postedBetween(from, to),
			this.expenseBills.list({ status: 'posted', from, to }),
			this.receivedBranchInvoices(gstRegistrationId, from, to),
		]);
		const expense: BooksBill[] = expenseBills
			.filter(
				(b) =>
					places.here.has(b.locationId) &&
					!!b.supplierGstin &&
					b.cgstINR + b.sgstINR + b.igstINR + b.blockedTaxINR > 0 &&
					lastClaimMonth(b.billDate) >= month,
			)
			.map((b) => ({
				entryId: b.id,
				entryNumber: b.number ?? '',
				supplierGstin: (b.supplierGstin as string).toUpperCase(),
				supplierName: b.supplierName,
				billNumber: b.billNumber,
				billDate: b.billDate,
				taxable: paise(b.taxableINR),
				igst: paise(b.igstINR),
				cgst: paise(b.cgstINR),
				sgst: paise(b.sgstINR),
			}));
		const purchases: BooksBill[] = entries
			.filter(
				(e) =>
					places.here.has(e.locationId ?? stock ?? '') &&
					e.itcClaimable &&
					!!e.supplierGstin &&
					lastClaimMonth(e.billDate) >= month,
			)
			.map((e) => ({
				entryId: e.id,
				entryNumber: e.number ?? '',
				supplierGstin: (e.supplierGstin as string).toUpperCase(),
				supplierName: e.supplierName,
				billNumber: e.billNumber,
				billDate: e.billDate,
				taxable: paise(e.totals.taxableINR),
				igst: paise(e.totals.igstINR),
				cgst: paise(e.totals.cgstINR),
				sgst: paise(e.totals.sgstINR),
			}))
			.filter((b) => b.igst + b.cgst + b.sgst > 0);
		const received = branches
			.filter((b) => b.receivedOn <= to && lastClaimMonth(b.bill.billDate) >= month)
			.map((b) => b.bill);
		return [...purchases, ...expense, ...received].filter(unseen);
	}

	/**
	 * Audit V-16: branch invoices issued to the GSTIN (a supply between two registrations of one PAN, s.25(4)), each with
	 * the day its goods were received and the input tax the receipt booked: each tax's share of what arrived.
	 */
	async receivedBranchInvoices(
		gstRegistrationId: string,
		from: string,
		to: string,
	): Promise<{ bill: BooksBill; receivedOn: string }[]> {
		const registration = await this.company.getRegistration(gstRegistrationId);
		if (!registration) return [];
		const bills: { bill: BooksBill; receivedOn: string }[] = [];
		for (const transfer of await this.transfers.branchInvoicesTo(registration.gstin, from, to)) {
			const receipt = transfer.timeline.find((s) => s.status === 'received' || s.status === 'received_short');
			if (!receipt) continue;
			const invoice = transfer.branchInvoice;
			const cost = paise(transfer.valueINR);
			const arrived = cost - paise(transfer.shortValueINR);
			const share = (inr: number) => (cost ? Math.round((paise(inr) * arrived) / cost) : 0);
			bills.push({
				bill: {
					entryId: transfer.id,
					entryNumber: transfer.number,
					supplierGstin: invoice.fromGstin.toUpperCase(),
					// Two registrations of one PAN carry one legal name.
					supplierName: registration.legalName,
					billNumber: invoice.number,
					billDate: invoice.date,
					taxable: paise(invoice.taxableINR),
					igst: share(invoice.igstINR),
					cgst: share(invoice.cgstINR),
					sgst: share(invoice.sgstINR),
				},
				receivedOn: istDay(receipt.at),
			});
		}
		return bills;
	}

	/** The month's rows (every result), the import they come from, and whether the month is locked. */
	async rows(gstRegistrationId: string, month: string): Promise<{ doc: Gstr2bImport | null; rows: Gstr2bRow[] }> {
		const [doc, bills] = await Promise.all([
			this.imports.find(gstRegistrationId, month),
			this.booksBills(gstRegistrationId, month),
		]);
		const decisions = doc?.decisions ?? {};
		const rows = reconcile2b(doc?.lines ?? [], bills, decisions);
		return { doc, rows: await this.notesOnRejectedBills(gstRegistrationId, month, rows, decisions) };
	}

	/**
	 * Audit 2 C-15: a supplier's credit note on a bill whose credit was never claimed (its 2B line rejected, kept pending
	 * or never there) would cut a claim never made, so, unless something was recorded for it, it starts as rejected (core
	 * `notesOnUnclaimedBills`). The note is tied to its bill by our debit note it settled (its settlement's reference) or
	 * by the credit notes recorded on an expense bill; claims are read from this GSTIN's 2Bs up to the month.
	 */
	private async notesOnRejectedBills(
		gstRegistrationId: string,
		month: string,
		rows: Gstr2bRow[],
		decisions: Readonly<Record<string, string>>,
	): Promise<Gstr2bRow[]> {
		const open = new Set(
			rows.filter((r) => r.result === 'note' && r.kind === 'credit' && !decisions[r.key]).map((r) => r.key),
		);
		if (!open.size) return rows;
		const from = `${Number(month.slice(0, 4)) - 2}-04-01`;
		const to = monthEnd(month);
		const suppliers = new Set(rows.filter((r) => open.has(r.key)).map((r) => r.supplierGstin));
		const ofSupplier = (gstin: string | null): gstin is string => !!gstin && suppliers.has(gstin.toUpperCase());
		const key = (gstin: string, kind: 'invoice' | 'credit', number: string) =>
			`${gstin.toUpperCase()}|${kind}|${normalizeBillNumber(number)}`;
		const [entries, expenseBills, imports] = await Promise.all([
			this.entries.postedBetween(from, to),
			this.expenseBills.list({ status: 'posted', from, to }),
			this.imports.listForRegistration(gstRegistrationId),
		]);
		const billOf = new Map<string, string>();
		const bills: BooksBill[] = [];
		const bill = (id: string, gstin: string, number: string, date: string, tax: TaxLike) =>
			bills.push({
				entryId: id,
				entryNumber: '',
				supplierGstin: gstin.toUpperCase(),
				supplierName: '',
				billNumber: number,
				billDate: date,
				taxable: paise(tax.taxableINR),
				igst: paise(tax.igstINR),
				cgst: paise(tax.cgstINR),
				sgst: paise(tax.sgstINR),
			});
		const theirs = new Map(
			entries.flatMap((e) =>
				ofSupplier(e.supplierGstin) ? [[e.id, { ...e, supplierGstin: e.supplierGstin }]] : [],
			),
		);
		for (const e of theirs.values()) bill(e.id, e.supplierGstin, e.billNumber, e.billDate, e.totals);
		// Our debit notes, read once per supplier (audit R P9), each tied back to its bill.
		for (const supplierId of new Set([...theirs.values()].map((e) => e.supplierId)))
			for (const ret of await this.returns.forSupplier(supplierId)) {
				const e = theirs.get(ret.purchaseEntryId);
				if (!e) continue;
				for (const settled of ret.settlements)
					if (settled.how === 'credit_note' && settled.reference)
						billOf.set(
							key(e.supplierGstin, 'credit', settled.reference),
							key(e.supplierGstin, 'invoice', e.billNumber),
						);
			}
		for (const b of expenseBills)
			if (ofSupplier(b.supplierGstin)) {
				bill(b.id, b.supplierGstin, b.billNumber, b.billDate, b);
				for (const note of b.creditNotes ?? [])
					billOf.set(
						key(b.supplierGstin, 'credit', note.number),
						key(b.supplierGstin, 'invoice', b.billNumber),
					);
			}
		const claimed = claimedBillKeys(
			imports.filter((doc) => doc.month <= month),
			bills,
		);
		return notesOnUnclaimedBills(rows, decisions as Readonly<Record<string, ImsAction>>, billOf, claimed);
	}

	/** G5: the month's 2B against our bills, one chip at a time, with the credit 3B may claim. */
	async view(query: Gstr2bQuery): Promise<Gstr2bView> {
		const registration = await this.registration(query.gstRegistrationId);
		const [{ doc, rows }, locked] = await Promise.all([
			this.rows(registration.id, query.month),
			this.locked(registration.id, query.month),
		]);
		return {
			gstin: registration.gstin,
			month: query.month,
			importId: doc?.id ?? null,
			importedAt: doc?.importedAt ?? null,
			importedByName: doc?.importedByName ?? '',
			generatedOn: doc?.generatedOn ?? null,
			notRead: doc?.notRead ?? [],
			counts: countResults(rows),
			rows: query.chip === 'all' ? rows : rows.filter((r) => r.result === query.chip),
			claim: claimFrom2b(rows),
			locked,
			version: doc?.version ?? 0,
		};
	}

	/**
	 * Import (or import again) the portal's 2B file for its month. It must be this GSTIN's; what was recorded for lines
	 * still in the new file is kept.
	 */
	async import(write: Gstr2bImportWrite, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		const registration = await this.registration(write.gstRegistrationId);
		let parsed: ReturnType<typeof parseGstr2b>;
		try {
			parsed = parseGstr2b(write.file);
		} catch (error) {
			// parseGstr2b refuses a file only with an Error naming what it couldn't read.
			throw refuse((error as Error).message);
		}
		if (parsed.gstin !== registration.gstin) throw refuse('gstr2b_other_gstin');
		if (await this.locked(registration.id, parsed.month)) throw refuse('gstr2b_month_filed');
		const existing = await this.imports.find(registration.id, parsed.month);
		const keys = new Set(parsed.lines.map((l) => l.key));
		const decisions = Object.fromEntries(
			Object.entries(existing?.decisions ?? {}).filter(([key]) => keys.has(key)),
		) as Gstr2bImport['decisions'];
		const doc: Gstr2bImport = {
			id: existing?.id ?? `g2b_${randomUUID()}`,
			gstRegistrationId: registration.id,
			gstin: registration.gstin,
			month: parsed.month,
			generatedOn: parsed.generatedOn,
			lines: parsed.lines,
			notRead: parsed.notRead,
			decisions,
			importedBy: principal?.userId ?? null,
			importedByName: await this.nameOf(principal),
			importedAt: now.toISOString(),
			version: existing?.version ?? 0,
		};
		await this.save(doc, existing ? existing.version : null);
		return this.view({ gstRegistrationId: registration.id, month: parsed.month, chip: 'all' });
	}

	/** What was done on the portal (IMS) for one of 2B's lines. */
	async decide(write: Gstr2bDecision): Promise<Gstr2bView> {
		const registration = await this.registration(write.gstRegistrationId);
		const doc = await this.imports.find(registration.id, write.month);
		if (!doc) throw refuse('gstr2b_not_imported');
		if (await this.locked(registration.id, write.month)) throw refuse('gstr2b_month_filed');
		if (!doc.lines.some((l) => l.key === write.key)) throw refuse('gstr2b_line_unknown');
		await this.save({ ...doc, decisions: { ...doc.decisions, [write.key]: write.action } }, write.version);
		return this.view({ gstRegistrationId: registration.id, month: write.month, chip: 'all' });
	}

	private async save(doc: Gstr2bImport, expectedVersion: number | null) {
		try {
			return await this.imports.save(doc, expectedVersion);
		} catch (error) {
			if (error instanceof Error && (error.message === 'gstr2b_changed' || error.message === 'gstr2b_exists'))
				throw new ConflictException(accountsRefusal('gstr2b_changed'));
			throw error;
		}
	}
}
