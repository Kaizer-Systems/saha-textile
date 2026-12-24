import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import type {
	Gstr2bDecision,
	Gstr2bImport,
	Gstr2bImportWrite,
	Gstr2bQuery,
	Gstr2bRow,
	Gstr2bView,
	GstRegistration,
	TaxRuleEntry,
} from '@saha-textile/contracts';
import {
	annualFiledOn,
	billClaimEndsOn,
	claimFrom2b,
	claimPeriodOf,
	claimableIn,
	countResults,
	defaultStockLocation,
	istDay,
	match2b,
	mayStayPending,
	noteNumberKey,
	parseGstr2b,
	oldestOpenYearStart,
	schemeOn,
	type AdminUserRepository,
	type BooksBill,
	type CompanyRepository,
	type ExpenseBillRepository,
	type GstReturnRepository,
	type Gstr2bRepository,
	type Match2b,
	type PurchaseEntryRepository,
	type PurchaseReturnRepository,
	type TaxHeads,
	type TransferRepository,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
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
import { gstLaw, gstReturnRules } from './gst-law-entries';
import { GstLocations } from './gst-locations';
import { LateInputClaims } from './late-input-claims';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const paise = (inr: number) => Math.round(inr * 100);
/** Our bill a supplier's note is on, and our own note to the supplier it settled. */
type NotePair = Omit<NonNullable<Gstr2bRow['pair']>, 'claimed'>;
/** A month's match with what it was worked out from. */
interface MonthMatch {
	doc: Gstr2bImport | null;
	bills: BooksBill[];
	claimable: (billDate: string, month: string) => boolean;
	pairs: Map<string, NotePair>;
	rules: TaxRuleEntry[];
	registration: GstRegistration | null;
	matched: Match2b;
}
/** Months from one `YYYY-MM` to another. */
const monthsApart = (from: string, to: string) =>
	(Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(from.slice(5));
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
		/** Owner lock 12 Dec 2026: GST's law values (RS-GST), the s.16(4) limit among them, as dated rule data. */
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		/** Audit A-21: bills booked late claim by their own voucher, so 2B's claim leaves them out; without it, none. */
		@Optional()
		@Inject(LateInputClaims)
		private readonly lateClaims: Pick<LateInputClaims, 'at'> | null = null,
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
	 * Our bills that may show in a 2B up to the month: posted with credit, from a supplier with a GSTIN, dated by the
	 * month's end, as far back as credit may still be claimed. Each counts at the GSTIN of its location (audit V-02): a
	 * purchase at the location it was received at (audit 2 A-04), an expense bill (brief 25 EB2) at the one it is billed
	 * to, with its claimable tax only, so accepting one never claims the blocked part. A bill under reverse charge is
	 * looked for too, marked, with all the tax we pay on it: its line then finds it and claims nothing (NB-09; left out,
	 * the line would ask for a bill we have). A branch invoice another GSTIN of
	 * the company sent here counts once its goods arrived, with the tax on what arrived, as the receipt booked it (audit
	 * V-16). Which of them a month may still claim, and which earlier months did, core `match2b` works out.
	 */
	private async billsUpTo(gstRegistrationId: string, from: string, to: string): Promise<BooksBill[]> {
		const places = await this.places.under(gstRegistrationId);
		if (!places.here.size) return [];
		const stock = defaultStockLocation(places.all);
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
					b.cgstINR + b.sgstINR + b.igstINR + b.blockedTaxINR > 0,
			)
			.map((b) => {
				const blocked = b.reverseCharge ? paise(b.blockedTaxINR) : 0;
				const half = b.interState ? 0 : Math.floor(blocked / 2);
				return {
					entryId: b.id,
					entryNumber: b.number ?? '',
					supplierGstin: (b.supplierGstin as string).toUpperCase(),
					supplierName: b.supplierName,
					billNumber: b.billNumber,
					billDate: b.billDate,
					taxable: paise(b.taxableINR),
					igst: paise(b.igstINR) + (b.interState ? blocked : 0),
					cgst: paise(b.cgstINR) + (b.interState ? 0 : blocked - half),
					sgst: paise(b.sgstINR) + half,
					...(b.reverseCharge ? { reverseCharge: true } : {}),
				};
			});
		const purchases: BooksBill[] = entries
			.filter((e) => places.here.has(e.locationId ?? stock ?? '') && e.itcClaimable && !!e.supplierGstin)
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
		const received = branches.filter((b) => b.receivedOn <= to).map((b) => b.bill);
		return [...purchases, ...expense, ...received];
	}

	/**
	 * The month's match, worked out from every 2B imported up to it (core `match2b`): the bills it may still claim under
	 * s.16(4) — read from RS-GST by the supplier's invoice date, the GSTIN's scheme (a quarterly filer's last return is
	 * the July–September quarter) and its GSTR-9 of the bill's year if filed earlier (audit 2 C-07) — less those an
	 * earlier month's 2B claimed; amendments against what earlier months took; supplier notes with the bill each is on.
	 */
	private async match(gstRegistrationId: string, month: string): Promise<MonthMatch> {
		const to = monthEnd(month);
		const [registration, law, rules, filings, imports, late] = await Promise.all([
			this.company.getRegistration(gstRegistrationId),
			gstLaw(this.templates),
			gstReturnRules(this.templates),
			this.filings.list(),
			this.imports.listForRegistration(gstRegistrationId),
			this.lateClaimsOf(gstRegistrationId),
		]);
		const from = oldestOpenYearStart(to, law);
		const annual = annualFiledOn(filings, gstRegistrationId, law);
		const claimable = (billDate: string, at: string) =>
			claimableIn(at, schemeOn(registration, at), billClaimEndsOn(billDate, law, annual));
		const upTo = imports.filter((doc) => doc.month <= month);
		const withNotes = upTo.flatMap((doc) =>
			doc.lines.filter((l) => l.kind !== 'invoice').map((l) => l.supplierGstin),
		);
		const [bills, pairs] = await Promise.all([
			this.billsUpTo(gstRegistrationId, from, to),
			this.notePairs(withNotes, from, to),
		]);
		const matched = match2b({
			month,
			imports: upTo,
			bills,
			claimable,
			late,
			noteBill: new Map([...pairs].map(([key, pair]) => [key, pair.entryId])),
			law,
			rules,
		});
		return {
			doc: upTo.find((doc) => doc.month === month) ?? null,
			bills,
			claimable,
			pairs,
			rules,
			registration,
			matched,
		};
	}

	/** The bills a month's 2B is looked through for: those it may still claim that no earlier month did. */
	async booksBills(gstRegistrationId: string, month: string): Promise<BooksBill[]> {
		const { bills, claimable, matched } = await this.match(gstRegistrationId, month);
		return bills.filter((b) => claimable(b.billDate, month) && !matched.claimedBefore.has(b.entryId));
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

	/**
	 * The month's rows (every result) and the import they come from. A supplier's note carries the bill our books tie it
	 * to, our own note to the supplier it settled, and the credit claimed on that bill before the month (audit C-15), so
	 * a note on a bill never claimed is seen as one.
	 */
	async rows(gstRegistrationId: string, month: string): Promise<{ doc: Gstr2bImport | null; rows: Gstr2bRow[] }> {
		const { doc, pairs, matched } = await this.match(gstRegistrationId, month);
		return {
			doc,
			rows: matched.rows.map((row) => {
				const pair =
					row.kind === 'invoice' ? undefined : pairs.get(noteNumberKey(row.supplierGstin, row.number));
				return pair
					? { ...row, pair: { ...pair, claimed: matched.claimedBefore.get(pair.entryId) ?? null } }
					: row;
			}),
		};
	}

	/**
	 * Audit C-15: the bill each supplier's note is on (core `noteNumberKey` → the pair): by our note to the supplier it
	 * settled (its settlement names the supplier's note), or by the credit notes recorded on an expense bill. Only
	 * suppliers with a note in the 2Bs read are looked at.
	 */
	private async notePairs(gstins: readonly string[], from: string, to: string): Promise<Map<string, NotePair>> {
		const suppliers = new Set(gstins.map((gstin) => gstin.toUpperCase()));
		const pairs = new Map<string, NotePair>();
		if (!suppliers.size) return pairs;
		const [entries, expenseBills] = await Promise.all([
			this.entries.postedBetween(from, to),
			this.expenseBills.list({ status: 'posted', from, to }),
		]);
		const theirs = new Map(
			entries.flatMap((e) =>
				e.supplierGstin && suppliers.has(e.supplierGstin.toUpperCase())
					? [[e.id, { ...e, supplierGstin: e.supplierGstin }]]
					: [],
			),
		);
		// Our notes to the supplier, read once per supplier (audit R P9), each tied back to its bill.
		for (const supplierId of new Set([...theirs.values()].map((e) => e.supplierId)))
			for (const ret of await this.returns.forSupplier(supplierId)) {
				const e = theirs.get(ret.purchaseEntryId);
				if (!e) continue;
				for (const settled of ret.settlements)
					if (settled.how === 'credit_note' && settled.reference)
						pairs.set(noteNumberKey(e.supplierGstin, settled.reference), {
							billNumber: e.billNumber,
							entryId: e.id,
							entryNumber: e.number ?? '',
							ourNote: ret.number,
						});
			}
		for (const b of expenseBills)
			if (b.supplierGstin && suppliers.has(b.supplierGstin.toUpperCase()))
				for (const credit of b.creditNotes ?? [])
					pairs.set(noteNumberKey(b.supplierGstin, credit.number), {
						billNumber: b.billNumber,
						entryId: b.id,
						entryNumber: b.number ?? '',
						ourNote: null,
					});
		return pairs;
	}

	/** A-21: the bills of a GSTIN's locations whose credit is claimed by their own late-claim voucher, with that credit. */
	private async lateClaimsOf(gstRegistrationId: string): Promise<Map<string, TaxHeads>> {
		if (!this.lateClaims) return new Map();
		const { here } = await this.places.under(gstRegistrationId);
		return new Map((await this.lateClaims.at(here)).map((claim) => [claim.billId, claim.tax]));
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
		// What was recorded for a line carried here from an earlier month's 2B is not in the file, and is kept too.
		for (const doc of await this.imports.listForRegistration(registration.id))
			if (doc.month < parsed.month) for (const line of doc.lines) keys.add(line.key);
		const kept = <T>(recorded: Readonly<Record<string, T>> | undefined): Record<string, T> =>
			Object.fromEntries(Object.entries(recorded ?? {}).filter(([key]) => keys.has(key)));
		const doc: Gstr2bImport = {
			id: existing?.id ?? `g2b_${randomUUID()}`,
			gstRegistrationId: registration.id,
			gstin: registration.gstin,
			month: parsed.month,
			generatedOn: parsed.generatedOn,
			lines: parsed.lines,
			notRead: parsed.notRead,
			decisions: kept(existing?.decisions),
			giveBacks: kept(existing?.giveBacks),
			importedBy: principal?.userId ?? null,
			importedByName: await this.nameOf(principal),
			importedAt: now.toISOString(),
			version: existing?.version ?? 0,
		};
		await this.save(doc, existing ? existing.version : null);
		return this.view({ gstRegistrationId: registration.id, month: parsed.month, chip: 'all' });
	}

	/**
	 * What was done on the portal (IMS) for a line: one of the month's 2B, or one an earlier 2B left undecided. With
	 * accept, a line that takes credit back may say how much (audit C-15), from the return period the portal allows it
	 * (RS-GST-RETURNS `ims_give_back`) and never more than the line itself takes. A supplier's credit note stays pending
	 * only for as many of the GSTIN's own return periods as the portal keeps it (`ims_pending_periods`).
	 */
	async decide(write: Gstr2bDecision): Promise<Gstr2bView> {
		const registration = await this.registration(write.gstRegistrationId);
		const { doc, rules, matched } = await this.match(registration.id, write.month);
		if (!doc) throw refuse('gstr2b_not_imported');
		if (await this.locked(registration.id, write.month)) throw refuse('gstr2b_month_filed');
		const row = matched.rows.find((r) => r.key === write.key && r.twoB);
		if (!row) throw refuse('gstr2b_line_unknown');
		if (row.kind === 'credit' && write.action === 'pending') {
			const period = (month: string) => claimPeriodOf(month, schemeOn(registration, month));
			const apart = (from: string, to: string) =>
				Math.ceil(monthsApart(period(from), period(to)) / (schemeOn(registration, to) === 'qrmp' ? 3 : 1));
			if (!mayStayPending(matched.pendingSince.get(write.key) ?? null, write.month, rules, apart))
				throw refuse('gstr2b_note_pending_over');
		}
		const giveBacks = { ...doc.giveBacks };
		delete giveBacks[write.key];
		const stated = write.giveBack;
		if (stated) {
			const most = row.mostBack;
			if (write.action !== 'accept' || !most) throw refuse('gstr2b_give_back_not_here');
			if ((['igst', 'cgst', 'sgst'] as const).some((head) => stated[head] > most[head]))
				throw refuse('gstr2b_give_back_over');
			giveBacks[write.key] = stated;
		}
		await this.save(
			{ ...doc, decisions: { ...doc.decisions, [write.key]: write.action }, giveBacks },
			write.version,
		);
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
