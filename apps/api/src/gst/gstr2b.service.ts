import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
	Gstr2bDecision,
	Gstr2bImport,
	Gstr2bImportWrite,
	Gstr2bQuery,
	Gstr2bRow,
	Gstr2bView,
	GstRegistration,
	PurchaseReturn,
	TaxRuleEntry,
} from '@saha-textile/contracts';
import {
	annualFiledOn,
	billClaimEndsOn,
	claimFrom2b,
	claimPeriodOf,
	billMatchKey,
	claimableIn,
	countResults,
	creditOpenIn,
	creditTotals,
	match2b,
	mayStayPending,
	noteNumberKey,
	PaperAmountError,
	parseGstr2b,
	schemeOn,
	supplierNotePairs,
	type AdminUserRepository,
	type BooksBill,
	type CompanyRepository,
	type CreditByReturn,
	type ExpenseBillRepository,
	type GstReturnRepository,
	type Gstr2bRepository,
	type Match2b,
	type PurchaseEntryRepository,
	type PurchaseReturnRepository,
	type Rule37Bill,
	type SupplierNotePair,
	type TaxHeads,
	monthEnd,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import {
	ADMIN_USER_REPOSITORY,
	COMPANY_REPOSITORY,
	EXPENSE_BILL_REPOSITORY,
	GST_RETURN_REPOSITORY,
	GSTR2B_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { billsReadFrom, CreditReturns } from './credit-returns';
import { gstLaw, gstReturnRules } from './gst-law-entries';
import { InputTaxDocuments, type InputTaxDocument } from './input-tax-documents';

const refuse = (code: string, params?: Record<string, string>) =>
	new BadRequestException(accountsRefusal(code, params));

/** A month's match with what it was worked out from. */
interface MonthMatch {
	doc: Gstr2bImport | null;
	documents: InputTaxDocument[];
	bills: BooksBill[];
	claimable: (billDate: string, month: string) => boolean;
	pairs: Map<string, SupplierNotePair>;
	rules: TaxRuleEntry[];
	registration: GstRegistration | null;
	/** The approved returns read, and the first day whose bills were. */
	returns: CreditByReturn[];
	from: string;
	upTo: Gstr2bImport[];
	law: TaxRuleEntry[];
	/** The match with each bill's payments, as the month's own return works it out. */
	settle: (unpaid: ReadonlyMap<string, Rule37Bill>) => Match2b;
	matched: Match2b;
}
/** A month as its GSTR-3B is worked out: what the 2B gives, and what is still needed of our bills to settle them. */
export interface WorkingMonth {
	doc: Gstr2bImport | null;
	/** The first day whose bills count, and every document of ours read since it. */
	from: string;
	documents: readonly InputTaxDocument[];
	/** Whether a bill of a day may still be claimed in the month (s.16(4)), and whether any 2B up to it lists a bill. */
	claimable: (billDate: string) => boolean;
	in2b: (supplierGstin: string, number: string, date: string) => boolean;
	/** Bill id → the credit standing on it, and what earlier returns took back of it for not being paid. */
	standing: ReadonlyMap<string, TaxHeads>;
	held: ReadonlyMap<string, TaxHeads>;
	settle: (unpaid: ReadonlyMap<string, Rule37Bill>) => Match2b;
}
/** Months from one `YYYY-MM` to another. */
const monthsApart = (from: string, to: string) =>
	(Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(from.slice(5));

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
		/** Every document that books a supplier's input tax, each at the GSTIN of its location. */
		@Inject(InputTaxDocuments) private readonly documents: Pick<InputTaxDocuments, 'of'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
		@Inject(EXPENSE_BILL_REPOSITORY) private readonly expenseBills: Pick<ExpenseBillRepository, 'list'>,
		/** Audit 2 C-15: our debit notes, which name the supplier's credit note that settled them. */
		@Inject(PURCHASE_RETURN_REPOSITORY) private readonly returns: Pick<PurchaseReturnRepository, 'forSupplier'>,
		/** Owner lock 12 Dec 2026: GST's law values (RS-GST), the s.16(4) limit among them, as dated rule data. */
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		/** What each approved GSTR-3B really claimed, bill by bill: where every match starts from. */
		@Inject(CreditReturns) private readonly credits: Pick<CreditReturns, 'of'>,
		/** The date rules: a 2B is for a month that is over. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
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
	 * Our documents whose bills may show in a 2B up to the month (`InputTaxDocuments`): dated by the month's end, as far
	 * back as credit may still be claimed. An expense bill's blocked part is kept apart, so its line is compared with all
	 * of its tax and never claims that part. A bill under reverse charge is looked for too, marked, with all the tax we
	 * pay on it: its line then finds it and claims nothing (NB-09; left out, the line would ask for a bill we have). A bill
	 * one of the GSTIN's returns claimed stays with it when its location moves to another GSTIN: it is not cancelled. Which
	 * of them a month may still claim, from which month on (the later of the bill's day and the goods',
	 * `BooksBill.creditFrom`), and which earlier returns did, core `match2b` works out.
	 */
	private documentsUpTo(
		gstRegistrationId: string,
		from: string,
		to: string,
		returns: readonly CreditByReturn[],
	): Promise<InputTaxDocument[]> {
		const claimed = new Set(returns.flatMap(({ credit }) => credit.map(({ billId }) => billId)));
		return this.documents.of(gstRegistrationId, from, to, claimed);
	}

	/**
	 * The month's match, worked out from every 2B imported up to it (core `match2b`): the bills it may still claim under
	 * s.16(4) — read from RS-GST by the supplier's invoice date, the GSTIN's scheme (a quarterly filer's last return is
	 * the July–September quarter) and its GSTR-9 of the bill's year if filed earlier (audit 2 C-07) — less those an
	 * earlier return claimed; amendments against what earlier returns took; supplier notes with the bill each is on.
	 * `working` leaves the month's own return out, to work it out; without it the month shows what its return counted.
	 */
	private async match(gstRegistrationId: string, month: string, working = false): Promise<MonthMatch> {
		const to = monthEnd(month);
		const [registration, law, rules, filings, imports, credits] = await Promise.all([
			this.company.getRegistration(gstRegistrationId),
			gstLaw(this.templates),
			gstReturnRules(this.templates),
			this.filings.list(),
			this.imports.listForRegistration(gstRegistrationId),
			this.credits.of(gstRegistrationId),
		]);
		const returns = working ? credits.filter(({ months }) => !months.includes(month)) : credits;
		const from = billsReadFrom(returns, to, law);
		const annual = annualFiledOn(filings, gstRegistrationId, law);
		const claimable = (billDate: string, at: string) =>
			claimableIn(at, schemeOn(registration, at), billClaimEndsOn(billDate, law, annual));
		const upTo = imports.filter((doc) => doc.month <= month);
		const withNotes = upTo.flatMap((doc) =>
			doc.lines.filter((l) => l.kind !== 'invoice').map((l) => l.supplierGstin),
		);
		const [documents, pairs] = await Promise.all([
			this.documentsUpTo(gstRegistrationId, from, to, returns),
			this.notePairs(withNotes, from, to),
		]);
		const bills = documents.map(({ bill }) => bill);
		const settle = (unpaid?: ReadonlyMap<string, Rule37Bill>) =>
			match2b({
				month,
				imports: upTo,
				bills,
				claimable,
				returns,
				unpaid,
				noteBill: new Map([...pairs].map(([key, pair]) => [key, pair.entryId])),
				noteBlocked: new Map([...pairs].flatMap(([key, { blocked }]) => (blocked ? [[key, blocked]] : []))),
				law,
				rules,
			});
		return {
			doc: upTo.find((doc) => doc.month === month) ?? null,
			documents,
			bills,
			claimable,
			pairs,
			rules,
			registration,
			returns,
			from,
			upTo,
			law,
			settle,
			matched: settle(),
		};
	}

	/**
	 * The month as its GSTR-3B is worked out, from what the returns before it claimed. `settle` gives the month's credit
	 * list once the caller has the payments of the bills whose credit stands (rule 37).
	 */
	async working(gstRegistrationId: string, month: string): Promise<WorkingMonth> {
		const month3b = await this.match(gstRegistrationId, month, true);
		const { doc, documents, from, upTo, law, claimable, matched, settle } = month3b;
		const listed = new Set(
			upTo.flatMap((one) =>
				one.lines
					.filter((l) => l.kind === 'invoice')
					.map((l) => billMatchKey(l.supplierGstin, l.number, l.date, law)),
			),
		);
		return {
			doc,
			from,
			documents,
			claimable: (billDate) => claimable(billDate, month),
			in2b: (...bill) => listed.has(billMatchKey(...bill, law)),
			standing: matched.standing,
			held: matched.held,
			settle,
		};
	}

	/** The bills a month's 2B is looked through for: those it may still claim that no earlier month did. */
	async booksBills(gstRegistrationId: string, month: string): Promise<BooksBill[]> {
		const { bills, claimable, matched } = await this.match(gstRegistrationId, month);
		return bills.filter(
			(b) => claimable(b.billDate, month) && creditOpenIn(b, month) && !matched.claimedBefore.has(b.entryId),
		);
	}

	/**
	 * The month's rows (every result), the import they come from and the credit they give. A supplier's note carries the
	 * bill our books tie it to, our own note to the supplier it settled, and the credit claimed on that bill before the
	 * month (audit C-15), so a note on a bill never claimed is seen as one. A month with an approved return of its own
	 * gives what that return claimed, also on a bill cancelled since.
	 */
	async rows(
		gstRegistrationId: string,
		month: string,
	): Promise<{ doc: Gstr2bImport | null; rows: Gstr2bRow[]; claim: TaxHeads }> {
		const { doc, pairs, returns, matched } = await this.match(gstRegistrationId, month);
		const own = returns.find(({ months }) => months.length === 1 && months[0] === month);
		return {
			doc,
			claim: own ? creditTotals(own.credit).from2b : claimFrom2b(matched.rows),
			rows: matched.rows.map((row) => {
				const pair =
					row.kind === 'invoice' ? undefined : pairs.get(noteNumberKey(row.supplierGstin, row.number));
				if (!pair) return row;
				// The part of the note that is never credit stands on the row itself.
				const { blocked: _onRow, ...bill } = pair;
				return { ...row, pair: { ...bill, claimed: matched.claimedBefore.get(pair.entryId) ?? null } };
			}),
		};
	}

	/**
	 * Audit C-15: the bill each supplier's note is on (core `supplierNotePairs`). Only suppliers with a note in the 2Bs
	 * read are looked at.
	 */
	private async notePairs(
		gstins: readonly string[],
		from: string,
		to: string,
	): Promise<Map<string, SupplierNotePair>> {
		const suppliers = new Set(gstins.map((gstin) => gstin.toUpperCase()));
		if (!suppliers.size) return new Map();
		const theirs = <T extends { supplierGstin?: string | null }>(bills: readonly T[]) =>
			bills.filter((bill) => suppliers.has((bill.supplierGstin ?? '').toUpperCase()));
		const [entries, expenseBills] = await Promise.all([
			this.entries.postedBetween(from, to).then(theirs),
			this.expenseBills.list({ status: 'posted', from, to }).then(theirs),
		]);
		// Our notes to the supplier, read once per supplier (audit R P9).
		const returns: PurchaseReturn[] = [];
		for (const supplierId of new Set(entries.map((e) => e.supplierId)))
			returns.push(...(await this.returns.forSupplier(supplierId)));
		return supplierNotePairs(entries, returns, expenseBills);
	}

	/** G5: the month's 2B against our bills, one chip at a time, with the credit 3B may claim. */
	async view(query: Gstr2bQuery): Promise<Gstr2bView> {
		const registration = await this.registration(query.gstRegistrationId);
		const [{ doc, rows, claim }, locked] = await Promise.all([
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
			claim,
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
			// parseGstr2b refuses a file only with an Error naming what it couldn't read, and the paper when it knows which.
			throw refuse((error as Error).message, error instanceof PaperAmountError ? error.paper : undefined);
		}
		if (parsed.gstin !== registration.gstin) throw refuse('gstr2b_other_gstin');
		await checkDay(this.dates, 'gstr2b.month', parsed.month, principal, { now, path: 'month' });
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
			noteBills: kept(existing?.noteBills),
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
	 * (RS-GST-RETURNS `ims_give_back`) and never more than the line itself takes. A line whose goods came after the month
	 * is not accepted in it (s.16(2)(b)). A supplier's credit note stays pending only for as many of the GSTIN's own
	 * return periods as the portal keeps it (`ims_pending_periods`). A note our books tie to no bill is accepted only with
	 * the bill it is on, or that it is on none of ours: the credit of a bill whose entry was voided goes back with the
	 * void already.
	 */
	async decide(write: Gstr2bDecision): Promise<Gstr2bView> {
		const registration = await this.registration(write.gstRegistrationId);
		const { doc, rules, matched } = await this.match(registration.id, write.month);
		if (!doc) throw refuse('gstr2b_not_imported');
		if (await this.locked(registration.id, write.month)) throw refuse('gstr2b_month_filed');
		const row = matched.rows.find((r) => r.key === write.key && r.twoB);
		if (!row) throw refuse('gstr2b_line_unknown');
		if (row.creditFrom && write.action === 'accept') throw refuse('gstr2b_goods_later');
		if (row.kind === 'credit' && write.action === 'pending') {
			const period = (month: string) => claimPeriodOf(month, schemeOn(registration, month));
			const apart = (from: string, to: string) =>
				Math.ceil(monthsApart(period(from), period(to)) / (schemeOn(registration, to) === 'qrmp' ? 3 : 1));
			if (!mayStayPending(matched.pendingSince.get(write.key) ?? null, write.month, rules, apart))
				throw refuse('gstr2b_note_pending_over');
		}
		const noteBills = { ...doc.noteBills };
		if (write.onBill !== undefined) {
			if (!row.tie || (write.onBill && !row.tie.choices.some(({ billId }) => billId === write.onBill)))
				throw refuse('gstr2b_note_bill_unknown');
			noteBills[write.key] = write.onBill;
		} else if (write.action === 'accept' && row.tie?.how === null && row.tie.choices.length)
			throw refuse('gstr2b_note_which_bill');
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
			{ ...doc, decisions: { ...doc.decisions, [write.key]: write.action }, giveBacks, noteBills },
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
