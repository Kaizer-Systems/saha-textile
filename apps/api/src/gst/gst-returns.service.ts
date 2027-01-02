import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	GST_FIGURES_NEEDED,
	type GstRegistration,
	GstArn,
	GstCalendar,
	GstCalendarQuery,
	GstCalendarRow,
	GstReturnChange,
	GstReturnChanges,
	GstReturnDraft,
	GstReturnFiledOutside,
	GstReturnPrepare,
	GstReturnStep,
	GstReturnView,
	GstReversalGrounds,
	GstReversalGroundsQuery,
	GstHsnRates,
	GstHsnRatesQuery,
	GstRates,
	GstRatesQuery,
	GstTaxHeads,
	ShipmentExport,
	TaxInvoice,
	type TaxRuleEntry,
} from '@saha-textile/contracts';
import {
	billCreditFiled,
	closedReturns,
	cmp08FiledOutside,
	coveredMonths,
	creditNotAsFiled,
	dueFromRules,
	filingHeldBy,
	gstPeriodProblem,
	filingMonthOf,
	gstRatesOn,
	financialYear,
	HSN_RATE_SET,
	returnsFor,
	gstr1,
	gstr1FiledOutside,
	gstr3b,
	gstr3bFiledOutside,
	istDay,
	latePapersIn3b,
	markFiledProblem,
	monthEnd,
	monthPlus,
	monthsBetween,
	quarterOf,
	reclaimBalance,
	reversalGrounds,
	setOffPostsNothing,
	termsOn,
	type AdminUserRepository,
	type CompanyRepository,
	type CreditNoteRepository,
	type DebitNoteRepository,
	type GstReturnDraftRepository,
	type GstReturnRepository,
	type ShipmentRepository,
	type TaxInvoiceRepository,
	type TransactionContext,
	type TransferRepository,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import {
	ADMIN_USER_REPOSITORY,
	COMPANY_REPOSITORY,
	CREDIT_NOTE_REPOSITORY,
	DEBIT_NOTE_REPOSITORY,
	GST_RETURN_DRAFT_REPOSITORY,
	GST_RETURN_REPOSITORY,
	SHIPMENT_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSFER_REPOSITORY,
} from '../infra/tokens';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { AssetSales } from './asset-sales';
import { gstLaw, gstReturnRules, hsnRates } from './gst-law-entries';
import { cashOnly, GstSchemesService, quarterCredit, type SchemeWork } from './gst-schemes.service';
import { branchTaxInvoice } from '../transfers/branch-tax-invoice';
import { GstReturnTurns } from './gst-return-turns';
import { Gstr3bInputs } from './gstr3b-inputs';
import { IssuedPapers } from './issued-papers';
import { OpeningGstCredit } from './opening-gst-credit';
import { sameReturnFigures } from './return-figures';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));

/** GSTR-1's portal lists that carry a document's own number, and the table each is (copy check 6, round 4 G4a). */
const PORTAL_TABLES: ReadonlyArray<readonly [string, string]> = [
	['b2b', '4A'],
	['b2cl', '5'],
	['exp', '6A'],
	['cdnr', '9B'],
	['cdnur', '9B'],
];

const heads = ({ igst, cgst, sgst }: GstTaxHeads): GstTaxHeads => ({ igst, cgst, sgst });

/** How many months back the calendar lists. */
const CALENDAR_MONTHS = 12;

/**
 * GST returns from the books (accounts brief G3, G4). GSTR-1 is prepared from a GSTIN's invoices and notes of the month
 * (core `gstr1`), checked by the accountant (`accounts.post`), approved by the CA or the owner (`gst_return.approve`) when it
 * has no problems, and filed on the portal; entering the ARN (`markFiled`) makes it filed and locks the month's sales.
 * It can be prepared again until approved.
 */
@Injectable()
export class GstReturnsService {
	constructor(
		@Inject(GST_RETURN_DRAFT_REPOSITORY) private readonly drafts: GstReturnDraftRepository,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getRegistration' | 'getProfile'>,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'listForGstin' | 'get'>,
		@Inject(CREDIT_NOTE_REPOSITORY) private readonly creditNotes: Pick<CreditNoteRepository, 'listForGstin'>,
		@Inject(DEBIT_NOTE_REPOSITORY) private readonly debitNotes: Pick<DebitNoteRepository, 'listForGstin'>,
		/** Due dates come from the installed due-date rule set (RS-DUE), which the CA keeps current. */
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
		/** GSTR-3B's figures from the books and 2B. */
		@Inject(Gstr3bInputs) private readonly inputs: Pick<Gstr3bInputs, 'collect'>,
		/** QRMP, composition and ISD returns (G1–G3, G7). */
		@Inject(GstSchemesService)
		private readonly schemes: Pick<
			GstSchemesService,
			'work' | 'quarterGstr1' | 'quarterGstr3b' | 'quarterMonths' | 'quarterDeposits' | 'compositionRate'
		>,
		/** REQUEST-37: branch invoices of stock sent to another GSTIN of the company, B2B supplies in GSTR-1. */
		@Inject(TRANSFER_REPOSITORY) private readonly transfers: Pick<TransferRepository, 'branchInvoicesFrom'>,
		/** Audit V-01: the credit the first 3B worked out here starts from. */
		@Inject(OpeningGstCredit) private readonly opening: Pick<OpeningGstCredit, 'forFirst'>,
		/** Decision 7: the parcels export invoices went with, for 6A's shipping bill and port; last, as it is optional. */
		@Optional()
		@Inject(SHIPMENT_REPOSITORY)
		private readonly shipments: Pick<ShipmentRepository, 'findByIds'> | null = null,
		/** N5: table 13 reads the register of issued numbers, with each paper's cancelled state. */
		@Optional()
		@Inject(IssuedPapers)
		private readonly papers: Pick<IssuedPapers, 'between'> | null = null,
		/**
		 * The fixed assets sold with GST. Not optional to the API: a missing provider stops the start. A service built by
		 * hand without it, as in a unit test of another table, prepares the return without them.
		 */
		@Inject(AssetSales) private readonly assetSales: Pick<AssetSales, 'between'> | null = null,
		/**
		 * Closing a return and entering a paper late take turns, so no paper is told a return still takes it that is just
		 * being approved. Not optional to the API; a service built by hand without it closes returns on their own.
		 */
		@Inject(GstReturnTurns) private readonly turns: Pick<GstReturnTurns, 'close'> | null = null,
	) {}

	/** Decision 7: each export invoice's shipping bill and port, from its parcel; none while export is off. */
	private async shippingBills(invoices: readonly TaxInvoice[]): Promise<Map<string, ShipmentExport>> {
		const exported = invoices.filter((invoice) => invoice.export && invoice.shipmentId);
		const bills = new Map<string, ShipmentExport>();
		if (!exported.length || !this.shipments) return bills;
		const parcels = await this.shipments.findByIds(exported.map((invoice) => invoice.shipmentId as string));
		for (const invoice of exported) {
			const bill = parcels.find((parcel) => parcel.id === invoice.shipmentId)?.export;
			if (bill) bills.set(invoice.id, bill);
		}
		return bills;
	}

	/** Who took a step, by name; the user id when the account has no name, '' with no one signed in. */
	private async nameOf(principal: AuthenticatedPrincipal | undefined): Promise<string> {
		if (!principal) return '';
		const user = await this.admins.findById(principal.userId).catch(() => null);
		return user?.displayName || user?.email || user?.username || principal.userId;
	}

	private async registration(id: string) {
		const registration = await this.company.getRegistration(id);
		if (!registration) throw new NotFoundException(accountsRefusal('gst_registration_unknown'));
		return registration;
	}

	private async filed(gstRegistrationId: string, returnType: string, month: string) {
		return (await this.filings.list()).find(
			(f) => f.gstRegistrationId === gstRegistrationId && f.returnType === returnType && f.month === month,
		);
	}

	/**
	 * GSTR-1 worked out from the GSTIN's invoices and notes of the month (core `gstr1`); under QRMP, of the quarter that
	 * ends with the month, less what its IFFs reported.
	 */
	private gstr1For(registration: GstRegistration, month: string) {
		if (termsOn(registration, `${month}-01`)?.scheme === 'qrmp')
			return this.schemes.quarterGstr1(registration, month, this.between);
		return this.gstr1Between(registration, `${month}-01`, monthEnd(month), month);
	}

	private readonly between = (
		registration: GstRegistration,
		from: string,
		to: string,
		month: string,
		reportedInIff?: ReadonlySet<string>,
	) => this.gstr1Between(registration, from, to, month, reportedInIff);

	/**
	 * GSTR-1's tables worked out from the books between two days. A paper entered late is listed by the month it is
	 * reported in (`PaperReturnMonths`); `by` the paper's own day instead for GSTR-9, which sets a year's supplies
	 * beside the year's returns.
	 */
	async gstr1Between(
		registration: GstRegistration,
		from: string,
		to: string,
		month: string,
		reportedInIff?: ReadonlySet<string>,
		by: 'return' | 'day' = 'return',
	) {
		const months = by === 'return' ? monthsBetween(from.slice(0, 7), to.slice(0, 7)) : undefined;
		const [sales, creditNotes, debitNotes, branchTransfers, law, rates] = await Promise.all([
			this.invoices.listForGstin(registration.gstin, from, to, months && { take: 'reportedIn' as const, months }),
			this.creditNotes.listForGstin(registration.gstin, from, to),
			this.debitNotes.listForGstin(registration.gstin, from, to),
			this.transfers.branchInvoicesFrom(registration.gstin, from, to),
			// Owner lock 12 Dec 2026: B2CL's floor is RS-GST rule data, read by each invoice's own date.
			gstLaw(this.templates),
			// For a branch invoice from before its lines' rates were kept: they are rated again on its date.
			hsnRates(this.templates),
		]);
		const invoices = [
			...sales,
			...branchTransfers.map((transfer) =>
				branchTaxInvoice(
					transfer,
					transfer.branchInvoice,
					{
						sellerName: registration.legalName,
						gstRegistrationId: registration.id,
						fromLocationId: transfer.fromLocationId,
						fromAddress: '',
						toName: registration.legalName,
						toAddress: '',
					},
					rates,
				),
			),
		];
		const originals = new Map<string, TaxInvoice>();
		for (const id of new Set([...creditNotes, ...debitNotes].map((n) => n.invoiceId))) {
			const invoice = await this.invoices.get(id);
			if (invoice) originals.set(id, invoice);
		}
		const shippingBills = await this.shippingBills(sales);
		const assets = await this.assetSales?.between(registration, from, to, law);
		// Table 13 (N5): every GST paper the registration issued in the period, from the register of issued numbers.
		// Built by hand without the reader, as in a unit test of another table, the return lists no documents.
		const { issued, documentRows } = this.papers
			? await this.papers.between(registration, from, to, { invoices: sales, creditNotes }, months)
			: { issued: [], documentRows: [] };
		return gstr1({
			gstin: registration.gstin,
			month,
			invoices,
			creditNotes,
			debitNotes,
			originals,
			hsnDigits: termsOn(registration, from)?.hsnDigits ?? 4,
			reportedInIff,
			law,
			issued,
			documentRows,
			...(assets ? { assets } : {}),
			...(shippingBills.size ? { shippingBills } : {}),
		});
	}

	/**
	 * G6: GSTR-3B from the filed GSTR-1 (as prepared here, else worked out again from the books), the month's
	 * self-invoices, 2B's accepted credit, the books' reversals and rule 37, with the accountant's changes. GSTR-1 must
	 * be filed first, since its values feed 3B. Under QRMP, for the quarter, with its PMT-06 deposits used first.
	 */
	private async gstr3bFor(registration: GstRegistration, write: GstReturnPrepare) {
		if (!(await this.filed(registration.id, 'GSTR-1', write.month))) throw refuse('gst_gstr1_not_filed');
		const gstr1Draft = await this.drafts.find(registration.id, 'GSTR-1', write.month);
		const gstr1Portal = (gstr1Draft?.portal ?? (await this.gstr1For(registration, write.month)).portal) as Record<
			string,
			unknown
		>;
		const { quarterly, before, earlier, first, missing } = await this.carriedInto(registration, write.month);
		const dueRules = await this.templates.ruleSetEntries('RS-DUE');
		const law = await gstLaw(this.templates);
		const carry = {
			// Audit V-04, table 5.1: interest on rule 37's reversals runs to this return's due date (RS-DUE), at RS-GST's
			// rate.
			interest: {
				returnDueOn: dueFromRules(
					dueRules,
					'GSTR-3B',
					write.month,
					quarterly ? 'qrmp' : 'monthly',
					registration.stateCode,
				),
				law,
			},
			// Brief 26 B13: the credit the last approved or filed 3B carried forward is used before cash.
			carriedIn: earlier ? heads(earlier.setOff.carried) : first?.carriedIn,
			opening: first?.opening ?? null,
			earlierWithoutFigures: missing,
			// Audit C-16: each reversal's row of table 4(B), and what earlier returns took back that may be claimed again.
			returnRules: await gstReturnRules(this.templates),
			toReclaim: reclaimBalance(
				before.map((d) => d.portal),
				registration.openingCredit?.toReclaim ?? null,
			),
			// Audit 2 C-14: output tax the last 3B carried below nil lowers this month's (or quarter's).
			negativeIn: earlier?.setOff.negativeCarried ?? undefined,
			...(await this.latePapers(registration, write.month, quarterly, dueRules, law)),
		};
		if (quarterly) return this.schemes.quarterGstr3b(registration, write, gstr1Portal, carry);
		const books = await this.inputs.collect(registration.id, write.month);
		return {
			...gstr3b({
				gstin: registration.gstin,
				month: write.month,
				gstr1Portal,
				...books,
				adjustments: write.adjustments,
				...carry,
			}),
			credit: books.credit,
			waiting: books.waiting,
			deposited: null,
		};
	}

	/**
	 * What a GSTR-3B counts otherwise than its period's GSTR-1, because of papers entered after the return of their own
	 * period was closed (core `latePapersIn3b`).
	 */
	private async latePapers(
		registration: GstRegistration,
		month: string,
		quarterly: boolean,
		dueRules: readonly TaxRuleEntry[],
		law: readonly TaxRuleEntry[],
	): Promise<ReturnType<typeof latePapersIn3b>> {
		const months = quarterly ? quarterOf(month).months : [month];
		const span = { from: `${months[0]}-01`, to: monthEnd(month), months };
		const moved = await this.invoices.listForGstin(registration.gstin, span.from, span.to, {
			take: 'moved',
			months,
		});
		return latePapersIn3b({ gstin: registration.gstin, month, law }, moved, span, (day) => {
			const terms = termsOn(registration, day);
			if (!terms) return null;
			const own = filingMonthOf('GSTR-3B', day.slice(0, 7), terms.scheme);
			return dueFromRules(dueRules, 'GSTR-3B', own, terms.scheme, registration.stateCode);
		});
	}

	/**
	 * The approved or filed GSTR-3Bs before a month, with their set-offs, latest first. A period marked filed counts
	 * whatever its draft's own step says; `missing` is the latest one marked filed with no figures here at all, when
	 * nothing after it says what the credit ledger stood at.
	 */
	private async gstr3bsBefore(registration: GstRegistration, month: string) {
		const [drafts, filings] = await Promise.all([
			this.drafts.listForRegistration(registration.id),
			this.filings.list(),
		]);
		const filed = new Set(
			filings
				.filter((f) => f.gstRegistrationId === registration.id && f.returnType === 'GSTR-3B')
				.map((f) => f.month),
		);
		const before = drafts
			.filter(
				(d): d is GstReturnDraft & { setOff: NonNullable<GstReturnDraft['setOff']> } =>
					d.returnType === 'GSTR-3B' &&
					d.month < month &&
					d.setOff !== null &&
					(d.status === 'approved' || d.status === 'filed' || filed.has(d.month)),
			)
			.sort((a, b) => b.month.localeCompare(a.month));
		const known = [before[0]?.month ?? '', registration.openingCredit?.lastPeriod ?? ''].sort()[1] as string;
		const missing = [...filed].filter((m) => m < month && m > known).sort();
		return { before, missing: missing.at(-1) ?? null };
	}

	/** What a GSTR-3B starts from: the one before it, or, for the GSTIN's first here, the credit ledger as recorded. */
	private async carriedInto(registration: GstRegistration, month: string) {
		const quarterly = termsOn(registration, `${month}-01`)?.scheme === 'qrmp';
		const { before, missing } = await this.gstr3bsBefore(registration, month);
		const earlier = before[0];
		// Audit V-01: the GSTIN's first 3B here starts from the credit ledger recorded from the portal.
		const first = earlier
			? null
			: await this.opening.forFirst(registration.id, quarterly ? quarterOf(month).months : [month]);
		return { quarterly, before, earlier, first, missing };
	}

	/** Audit C-16: the grounds credit can be taken back on in a return of a month, for the change pop-up's list. */
	async reversalGrounds(query: GstReversalGroundsQuery): Promise<GstReversalGrounds> {
		return { grounds: reversalGrounds(query.month, await gstReturnRules(this.templates)) };
	}

	/** What a return holds once worked out: GSTR-1, GSTR-3B, or one of the other taxpayers' returns. */
	private async work(
		registration: GstRegistration,
		write: GstReturnPrepare,
		existing: GstReturnDraft | null,
	): Promise<SchemeWork> {
		// GSTR-1 and GSTR-3B are a regular (or casual) taxpayer's; composition files CMP-08 and an ISD GSTR-6.
		const kind = termsOn(registration, `${write.month}-01`)?.kind;
		if (
			(write.returnType === 'GSTR-1' || write.returnType === 'GSTR-3B') &&
			(kind === 'composition' || kind === 'isd')
		)
			throw refuse('gst_return_not_for_this_gstin');
		if (write.returnType === 'GSTR-3B') {
			const r = await this.gstr3bFor(registration, write);
			return {
				summary: r.summary,
				problems: r.problems,
				portal: r.portal,
				setOff: { ...r.setOff, reverseChargeCash: r.reverseChargeCash, deposited: r.deposited },
				inward6a: null,
				isdShares: null,
				credit: r.credit,
				waiting: r.waiting,
			};
		}
		if (write.returnType === 'GSTR-1') {
			const r = await this.gstr1For(registration, write.month);
			return {
				summary: r.summary,
				problems: r.problems,
				portal: r.portal as unknown as Record<string, unknown>,
				setOff: null,
				inward6a: null,
				isdShares: null,
			};
		}
		return this.schemes.work(registration, write, existing, this.between);
	}

	/** G4, G6 Prepare: the return worked out from the books now; a draft not yet approved is replaced. */
	async prepare(write: GstReturnPrepare, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		const registration = await this.registration(write.gstRegistrationId);
		// A draft can be worked out while its month or quarter still runs; one still to come has no figures.
		const scheme = termsOn(registration, `${write.month}-01`)?.scheme ?? null;
		const covered = coveredMonths(write.returnType, write.month, scheme);
		const problem = gstPeriodProblem({
			from: covered[0] ?? write.month,
			to: covered.at(-1) ?? write.month,
			today: istDay(now),
			terms: registration.terms,
			booksStartMonth: null,
		});
		if (problem) throw refuse(problem);
		if (await this.filed(registration.id, write.returnType, write.month)) throw refuse('gst_return_filed');
		const existing = await this.drafts.find(registration.id, write.returnType, write.month);
		if (existing && !(await this.replaceable(existing))) throw refuse('gst_return_approved');
		const result = await this.work(registration, write, existing);
		const draft: GstReturnDraft = {
			id: existing?.id ?? `gsr_${randomUUID()}`,
			gstRegistrationId: registration.id,
			gstin: registration.gstin,
			returnType: write.returnType,
			month: write.month,
			status: 'prepared',
			summary: result.summary,
			problems: result.problems,
			portal: result.portal,
			preparedBy: principal?.userId ?? null,
			preparedAt: now.toISOString(),
			checkedBy: null,
			checkedAt: null,
			approvedBy: null,
			approvedAt: null,
			preparedByName: await this.nameOf(principal),
			checkedByName: '',
			approvedByName: '',
			arn: null,
			filedOn: null,
			setOff: result.setOff,
			nothingToSetOff: !!result.setOff && setOffPostsNothing(result.setOff),
			adjustments: write.returnType === 'GSTR-3B' ? write.adjustments : [],
			setOffVoucherId: null,
			challanVoucherId: null,
			inward6a: result.inward6a,
			isdShares: result.isdShares,
			...(result.credit ? { credit: result.credit, waiting: result.waiting } : {}),
			...this.keptRuns(existing),
			version: existing?.version ?? 0,
		};
		return this.save(draft, existing ? existing.version : null);
	}

	/** What a draft written afresh keeps of its postings undone before (NB-01), so a new posting takes new keys. */
	private keptRuns(existing: GstReturnDraft | null): Pick<GstReturnDraft, 'postingRun' | 'postingsUndone'> {
		return {
			...(existing?.postingRun ? { postingRun: existing.postingRun } : {}),
			...(existing?.postingsUndone ? { postingsUndone: existing.postingsUndone } : {}),
		};
	}

	/**
	 * Whether a draft's figures can still be replaced: one not yet approved, or one recorded as filed outside whose
	 * postings are not in the books and which no approved or filed return was worked out from.
	 */
	private async replaceable(draft: GstReturnDraft): Promise<boolean> {
		if (draft.status === 'prepared' || draft.status === 'checked') return true;
		if (!draft.filedOutside || draft.setOffVoucherId || draft.challanVoucherId || draft.expenseVoucherId)
			return false;
		return !filingHeldBy(draft, await this.donePeriods(draft.gstRegistrationId));
	}

	/** A GSTIN's periods marked filed, and those whose return is approved here. */
	private async donePeriods(gstRegistrationId: string) {
		const [filings, drafts] = await Promise.all([
			this.filings.list(),
			this.drafts.listForRegistration(gstRegistrationId),
		]);
		return closedReturns(gstRegistrationId, filings, drafts);
	}

	/** Why a period can't be approved, or recorded as filed outside, now: not over, or an earlier one still open. */
	private async notReady(registration: GstRegistration, returnType: string, month: string, now: Date) {
		const today = istDay(now);
		const [profile, done] = await Promise.all([this.company.getProfile(), this.donePeriods(registration.id)]);
		const problem = markFiledProblem({
			returnType,
			month,
			today,
			booksStartMonth: profile?.booksStartOn?.slice(0, 7) ?? null,
			terms: registration.terms,
			termsOn: (m) => termsOn(registration, `${m}-01`),
			filings: done,
		});
		return problem?.replace('gst_earlier_period_unfiled', 'gst_earlier_period_unapproved') ?? null;
	}

	/**
	 * A return filed outside the app: its figures as filed, recorded by someone who may approve returns. They become the
	 * period's approved return (core `gstr1FiledOutside`, `gstr3bFiledOutside`, `cmp08FiledOutside`), so the next period
	 * starts from the credit it left, its set-off can be posted and the year counts it; it is then marked filed with its
	 * ARN like any other. In period order, for a period that is over. A GSTR-3B whose credit, cash and tax don't add up
	 * is refused: those are not the figures filed. A draft worked out here is replaced; an approved one never is.
	 *
	 * Which bills a GSTR-3B's credit came from is worked out from its 2B, which must be imported first when it claimed any,
	 * or the next return would claim them once more; a difference from the credit filed is listed on the return.
	 */
	async filedOutside(
		write: GstReturnFiledOutside,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<GstReturnDraft> {
		const { month, filed } = write;
		if (!principal?.permissions.includes('gst_return.approve')) throw refuse('gst_return_approver_only');
		const registration = await this.registration(write.gstRegistrationId);
		if (await this.filed(registration.id, filed.returnType, month)) throw refuse('gst_return_filed');
		const problem = await this.notReady(registration, filed.returnType, month, now);
		if (problem) throw refuse(problem);
		const name = await this.nameOf(principal);
		const at = now.toISOString();
		return this.closed(registration.id, async () => {
			const existing = await this.drafts.find(registration.id, filed.returnType, month);
			if (existing && !(await this.replaceable(existing))) throw refuse('gst_return_approved');
			const work = await this.outsideWork(registration, month, filed);
			const draft: GstReturnDraft = {
				id: existing?.id ?? `gsr_${randomUUID()}`,
				gstRegistrationId: registration.id,
				gstin: registration.gstin,
				returnType: filed.returnType,
				month,
				status: 'approved',
				...work,
				problems: [],
				preparedBy: principal.userId,
				preparedAt: at,
				preparedByName: name,
				checkedBy: principal.userId,
				checkedAt: at,
				checkedByName: name,
				approvedBy: principal.userId,
				approvedAt: at,
				approvedByName: name,
				filedOutside: filed,
				arn: null,
				filedOn: null,
				nothingToSetOff: !!work.setOff && setOffPostsNothing(work.setOff),
				adjustments: [],
				setOffVoucherId: null,
				challanVoucherId: null,
				...this.keptRuns(existing),
				version: existing?.version ?? 0,
			};
			return (context) => this.save(draft, existing ? existing.version : null, context);
		});
	}

	/**
	 * Closes a return: checked against the books by `work`, then saved in the GSTIN's turn, so that a paper entered
	 * late meanwhile (`PaperMonths`) is either in its figures or told that this return no longer takes it.
	 */
	private async closed(
		gstRegistrationId: string,
		work: () => Promise<(context?: TransactionContext) => Promise<GstReturnDraft>>,
	): Promise<GstReturnDraft> {
		return this.turns ? this.turns.close(gstRegistrationId, work) : (await work())();
	}

	/** The tables, portal file and set-off of a return filed outside, from the figures that were filed. */
	private async outsideWork(
		registration: GstRegistration,
		month: string,
		filed: GstReturnFiledOutside['filed'],
	): Promise<Pick<GstReturnDraft, 'summary' | 'portal' | 'setOff' | 'credit' | 'waiting'>> {
		if (filed.returnType === 'GSTR-1') {
			const worked = await this.gstr1For(registration, month);
			const { summary, portal } = gstr1FiledOutside(
				{ summary: worked.summary, portal: worked.portal as unknown as Record<string, unknown> },
				filed,
			);
			return { summary, portal, setOff: null };
		}
		if (filed.returnType === 'CMP-08') {
			const ratePercent = await this.schemes.compositionRate(registration, month);
			const { summary, portal, tax } = cmp08FiledOutside({
				gstin: registration.gstin,
				quarterEnd: month,
				ratePercent,
				filed,
			});
			return { summary, portal, setOff: cashOnly(tax, filed.reverseCharge) };
		}
		const { quarterly, earlier, first, missing } = await this.carriedInto(registration, month);
		if (missing) throw refuse(`gst_earlier_figures_missing:${missing}`);
		if (first?.opening === 'unanswered') throw refuse('gst_opening_credit_first');
		if (first?.opening === 'filed_elsewhere') throw refuse(`gst_opening_covers_month:${month}`);
		const none = { igst: 0, cgst: 0, sgst: 0 };
		const worked = gstr3bFiledOutside({
			gstin: registration.gstin,
			month,
			filed,
			carriedIn: earlier ? heads(earlier.setOff.carried) : (first?.carriedIn ?? none),
			negativeIn: earlier?.setOff.negativeCarried ?? null,
		});
		if (worked.problem !== null)
			throw new BadRequestException(
				accountsRefusal(`gst_filed_${worked.problem}`, { used: worked.used, paid: worked.paid }),
			);
		const months = quarterly
			? await this.schemes.quarterMonths(registration.id, month)
			: [await this.inputs.collect(registration.id, month)];
		const fromBills = billCreditFiled(
			filed,
			months.map((one) => one.isdCredit ?? none),
		);
		if (fromBills.claimed && months.some((one) => !one.twoBImported)) throw refuse('gst_filed_2b_first');
		const { credit, waiting } = quarterCredit(months);
		const differs = creditNotAsFiled(fromBills.net, credit, filed.reversedForGood);
		return {
			credit,
			waiting: differs
				? [{ why: 'credit_not_as_filed', supplierName: '', number: '', billId: null, tax: differs }, ...waiting]
				: waiting,
			summary: worked.summary,
			portal: worked.portal,
			setOff: {
				...worked.setOff,
				reverseChargeCash: worked.reverseChargeCash,
				deposited: quarterly ? await this.schemes.quarterDeposits(registration.id, month) : null,
			},
		};
	}

	/** A draft as it stands: once its ARN is entered it reads filed, with the ARN and day. */
	async get(id: string): Promise<GstReturnDraft> {
		const draft = await this.drafts.get(id);
		if (!draft) throw new NotFoundException(accountsRefusal('gst_draft_not_found'));
		const filing = await this.filed(draft.gstRegistrationId, draft.returnType, draft.month);
		return filing ? { ...draft, status: 'filed', arn: filing.arn, filedOn: filing.filedOn } : draft;
	}

	/** The return's page: the draft, and whether it can be marked filed or its filing taken back now. */
	async view(id: string, now = new Date()): Promise<GstReturnView> {
		const draft = await this.get(id);
		const [registration, filings, profile] = await Promise.all([
			this.registration(draft.gstRegistrationId),
			this.filings.list(),
			this.company.getProfile(),
		]);
		const own = filings.filter((f) => f.gstRegistrationId === registration.id);
		if (draft.status === 'filed')
			return {
				...draft,
				filing: { waits: null, canTakeBack: !filingHeldBy(draft, own), canRecordOutside: false },
			};
		const today = istDay(now);
		const figuresNeeded = GST_FIGURES_NEEDED.some((type) => type === draft.returnType);
		return {
			...draft,
			filing: {
				waits:
					markFiledProblem({
						returnType: draft.returnType,
						month: draft.month,
						today,
						booksStartMonth: profile?.booksStartOn?.slice(0, 7) ?? null,
						terms: registration.terms,
						termsOn: (month) => termsOn(registration, `${month}-01`),
						filings: own,
					}) ?? (figuresNeeded && draft.status !== 'approved' ? 'gst_return_not_approved' : null),
				canTakeBack: false,
				canRecordOutside:
					figuresNeeded &&
					!(await this.notReady(registration, draft.returnType, draft.month, now)) &&
					(await this.replaceable(draft)),
			},
		};
	}

	/** G4: Accountant checked (from prepared), then Approve (CA), only with `gst_return.approve` and nothing to fix. */
	async step(id: string, write: GstReturnStep, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		const draft = await this.get(id);
		const by = principal?.userId ?? null;
		const at = now.toISOString();
		if (write.to === 'checked') {
			if (draft.status !== 'prepared') throw refuse('gst_return_wrong_step');
			// Round 4 G4a: nobody checks figures the books no longer give.
			if (await this.figuresMoved(draft)) throw refuse('gst_return_figures_changed');
			return this.save(
				{
					...draft,
					status: 'checked',
					checkedBy: by,
					checkedAt: at,
					checkedByName: await this.nameOf(principal),
				},
				write.version,
			);
		}
		if (draft.status !== 'checked') throw refuse('gst_return_wrong_step');
		// Owner, 23 Dec 2026 (audit A-14): approving a return is its own permission, apart from closing and locking months.
		if (!principal?.permissions.includes('gst_return.approve')) throw refuse('gst_return_approver_only');
		if (draft.problems.length) throw refuse('gst_return_has_problems');
		// An approved return's figures no longer change: one of a running period would miss the rest of it. And in period
		// order (audit 2 C-18), never while an earlier period of the return is neither approved nor marked filed.
		const problem = await this.notReady(
			await this.registration(draft.gstRegistrationId),
			draft.returnType,
			draft.month,
			now,
		);
		if (problem) throw refuse(problem);
		// Copy check 6 (owner, C1, 19 Dec 2026): the draft's figures are a copy of the books as they stood at Prepare;
		// they never follow a later change by themselves, so Approve works the return out again and refuses when they
		// no longer agree (prepare it again). Last, as it costs a whole Prepare.
		const approved: GstReturnDraft = {
			...draft,
			status: 'approved',
			approvedBy: by,
			approvedAt: at,
			approvedByName: await this.nameOf(principal),
		};
		return this.closed(draft.gstRegistrationId, async () => {
			if (await this.figuresMoved(draft)) throw refuse('gst_return_figures_changed');
			return (context) => this.save(approved, write.version, context);
		});
	}

	/**
	 * Whether the books moved since the draft was prepared: the return worked out again exactly as Prepare did it, with
	 * the accountant's own changes, the PMT-06 method it was prepared by (named in its portal file) and its stored GSTR-6A
	 * file, then compared with the draft's own figures.
	 */
	private async figuresMoved(draft: GstReturnDraft): Promise<boolean> {
		return !sameReturnFigures(draft, await this.workAgain(draft));
	}

	/** The return worked out from the books now, exactly as Prepare worked out this draft. */
	private async workAgain(draft: GstReturnDraft): Promise<SchemeWork> {
		const registration = await this.registration(draft.gstRegistrationId);
		const write: GstReturnPrepare = {
			gstRegistrationId: draft.gstRegistrationId,
			returnType: draft.returnType,
			month: draft.month,
			adjustments: draft.adjustments,
			pmt06Method: draft.portal['reason'] === 'FIXED_SUM' ? 'fixed_sum' : 'self_assessment',
		};
		return this.work(registration, write, draft);
	}

	/**
	 * Round 4 G4a (owner, 19 Dec 2026, "checked when the return opens and again when it is moved on"): whether a draft not
	 * yet approved still has the books' figures, and if not, each document of its period issued or cancelled after it was
	 * prepared. Other changes (GSTR-2B, the books' reversals) move the figures with no document to name. An approved or
	 * filed return keeps its figures, so it is never checked.
	 */
	async changes(id: string): Promise<GstReturnChanges> {
		const draft = await this.get(id);
		if (draft.status !== 'prepared' && draft.status !== 'checked') return { changed: false, documents: [] };
		const now = await this.workAgain(draft);
		if (sameReturnFigures(draft, now)) return { changed: false, documents: [] };
		return { changed: true, documents: await this.changedDocuments(draft, now.portal) };
	}

	/**
	 * The period's invoices, credit notes and debit notes issued or cancelled after the draft, oldest first, those of
	 * fixed assets sold among them. GSTR-1 names the tables each touches: where its number sits in the portal file (the
	 * draft's for a cancelled one, today's for an issued one), else table 7 (sales to consumers by State and rate), and
	 * always 12 (HSN) and 13 (documents issued).
	 */
	private async changedDocuments(
		draft: GstReturnDraft,
		portalNow: Record<string, unknown>,
	): Promise<GstReturnChange[]> {
		const registration = await this.registration(draft.gstRegistrationId);
		const quarterly =
			(draft.returnType === 'CMP-08' ||
				((draft.returnType === 'GSTR-1' || draft.returnType === 'GSTR-3B') &&
					termsOn(registration, `${draft.month}-01`)?.scheme === 'qrmp')) &&
			quarterOf(draft.month).months[2] === draft.month;
		const months = quarterly ? quarterOf(draft.month).months : [draft.month];
		const from = `${months[0]}-01`;
		const to = monthEnd(draft.month);
		const take = draft.returnType === 'GSTR-3B' || draft.returnType === 'CMP-08' ? 'taxIn' : 'reportedIn';
		const [invoices, credits, debits] = await Promise.all([
			this.invoices.listForGstin(draft.gstin, from, to, { take, months }),
			this.creditNotes.listForGstin(draft.gstin, from, to),
			this.debitNotes.listForGstin(draft.gstin, from, to),
		]);
		const tables = (portal: Record<string, unknown>, number: string): string[] => {
			if (draft.returnType !== 'GSTR-1') return [];
			const held = PORTAL_TABLES.find(([key]) =>
				String(JSON.stringify(portal[key])).includes(JSON.stringify(number)),
			);
			return [held?.[1] ?? '7', '12', '13'];
		};
		const after = (at: string | null | undefined): at is string => !!at && at > draft.preparedAt;
		const documents: GstReturnChange[] = [];
		const add = (kind: GstReturnChange['kind'], number: string, issuedAt: string, cancelledAt: string | null) => {
			if (after(cancelledAt))
				documents.push({
					number,
					kind,
					change: 'cancelled',
					at: cancelledAt,
					tables: tables(draft.portal, number),
				});
			else if (!cancelledAt && after(issuedAt))
				documents.push({ number, kind, change: 'issued', at: issuedAt, tables: tables(portalNow, number) });
		};
		for (const invoice of invoices)
			add('invoice', invoice.number, invoice.createdAt, invoice.cancellation?.at ?? null);
		// Only issued notes carry a number; a draft is no document yet.
		for (const note of credits.filter((row): row is typeof row & { number: string } => row.number !== null))
			add('creditNote', note.number, note.issuedAt ?? note.createdAt, note.cancellation?.at ?? null);
		for (const note of debits) add('debitNote', note.number, note.createdAt, null);
		const assets = await this.assetSales?.between(registration, from, to, await gstLaw(this.templates));
		for (const paper of assets?.documents ?? []) add(paper.kind, paper.number, paper.issuedAt, paper.cancelledAt);
		return documents.sort((a, b) => a.at.localeCompare(b.at));
	}

	private async save(draft: GstReturnDraft, expectedVersion: number | null, context?: TransactionContext) {
		try {
			return await this.drafts.save(draft, expectedVersion, context);
		} catch (error) {
			if (error instanceof Error && error.message === 'gst_draft_changed')
				throw new ConflictException(accountsRefusal('gst_draft_changed'));
			throw error;
		}
	}

	/** The GST rates a bill line can carry (RS-GST): those in force on a day, or every rate the set lists. */
	async rates(query: GstRatesQuery): Promise<GstRates> {
		return { rates: gstRatesOn(query.on ?? null, await gstLaw(this.templates)) };
	}

	/** Owner lock 12 Dec 2026: RS-HSN-RATES' entries in force on a bill's date, for the purchase forms' live check. */
	async hsnRates(query: GstHsnRatesQuery): Promise<GstHsnRates> {
		return { entries: await this.templates.ruleSetEntries(HSN_RATE_SET, query.on) };
	}

	/** G3: each month's returns and each year's annual return, with their due dates and where they stand. */
	async calendar(query: GstCalendarQuery, now = new Date()): Promise<GstCalendar> {
		const registration = await this.registration(query.gstRegistrationId);
		const today = istDay(now);
		const [drafts, filings, rules, law] = await Promise.all([
			this.drafts.listForRegistration(registration.id),
			this.filings.list(),
			this.templates.ruleSetEntries('RS-DUE', today),
			gstLaw(this.templates),
		]);
		if (!rules.length) throw refuse('gst_due_dates_not_installed');
		const thisMonth = today.slice(0, 7);
		const rows: GstCalendarRow[] = [];
		const years = new Map<string, { label: string; lastMonth: string }>();
		for (let back = CALENDAR_MONTHS; back >= 1; back--) {
			const month = monthPlus(thisMonth, -back);
			const terms = termsOn(registration, `${month}-01`);
			if (!terms) continue;
			for (const returnType of returnsFor(terms.kind, terms.scheme)) {
				const dueOn = dueFromRules(rules, returnType, month, terms.scheme, registration.stateCode);
				if (!dueOn) continue;
				const filing = filings.find(
					(f) => f.gstRegistrationId === registration.id && f.returnType === returnType && f.month === month,
				);
				const draft = drafts.find((d) => d.returnType === returnType && d.month === month);
				rows.push({
					returnType,
					period: month,
					dueOn,
					status: filing ? 'filed' : (draft?.status ?? 'not_started'),
					arn: filing?.arn ?? null,
					draftId: draft?.id ?? null,
				});
			}
			// The GST year's last month (RS-YEARS), when the year's return falls due.
			const year = financialYear(month, law);
			const yearEnd = year?.lastMonth === month;
			if (year && yearEnd && terms.annualReturn && terms.kind !== 'composition') years.set(year.label, year);
			// G2: a composition GSTIN's yearly GSTR-4, prepared for the year's last month.
			if (terms.kind === 'composition' && yearEnd) {
				const dueOn = dueFromRules(rules, 'GSTR-4', month, terms.scheme, registration.stateCode);
				const filing = filings.find(
					(f) => f.gstRegistrationId === registration.id && f.returnType === 'GSTR-4' && f.month === month,
				);
				const draft = drafts.find((d) => d.returnType === 'GSTR-4' && d.month === month);
				if (dueOn)
					rows.push({
						returnType: 'GSTR-4',
						period: month,
						dueOn,
						status: filing ? 'filed' : (draft?.status ?? 'not_started'),
						arn: filing?.arn ?? null,
						draftId: draft?.id ?? null,
					});
			}
		}
		for (const year of years.values()) {
			const dueOn = dueFromRules(rules, 'GSTR-9', year.lastMonth, 'monthly', registration.stateCode);
			if (!dueOn) continue;
			// Audit 2 C-07: a GSTR-9 is marked filed under its year's last month.
			const filing = filings.find(
				(f) =>
					f.gstRegistrationId === registration.id && f.returnType === 'GSTR-9' && f.month === year.lastMonth,
			);
			rows.push({
				returnType: 'GSTR-9',
				period: year.label,
				dueOn,
				status: filing ? 'filed' : 'not_started',
				arn: filing?.arn ?? null,
				draftId: null,
			});
		}
		rows.sort((a, b) => b.dueOn.localeCompare(a.dueOn) || a.returnType.localeCompare(b.returnType));
		const filedRows = rows.filter((r) => r.status === 'filed');
		const dueRows = rows.filter((r) => r.status !== 'filed');
		return {
			gstin: registration.gstin,
			rows: query.chip === 'all' ? rows : query.chip === 'filed' ? filedRows : dueRows,
			counts: { due: dueRows.length, filed: filedRows.length, all: rows.length },
			// SA-28: whichever returns are shown, one kept with an ARN the portal never gives is named, not left to be found.
			wrongArns: filings
				.filter((f) => f.gstRegistrationId === registration.id && !GstArn.safeParse(f.arn).success)
				.map(({ returnType, month, arn }) => ({ returnType, month, arn })),
		};
	}
}
