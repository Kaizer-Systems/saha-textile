import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { DocumentUndo, GstDistributionPost, GstReturnDraft, GstSetOffPost } from '@saha-textile/contracts';
import {
	GST_INTEREST_LEDGER,
	defaultStockLocation,
	istDay,
	monthEnd,
	quarterOf,
	setOffPostings,
	type GstPostingRow,
	type BankRepository,
	type GstReturnDraftRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { taxPaidFacts } from '../date-rules/records-books';
import { BANK_REPOSITORY, GST_RETURN_DRAFT_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService, type PostingRequest } from '../ledger/ledger.service';
import { GstLocations } from './gst-locations';
import { GstReturnsService } from './gst-returns.service';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));

/**
 * NB-01: the key of one of a return's postings. A return never undone keeps the keys it always had; after each undo
 * the next posting's keys carry the run, so it is a new entry that still posts once.
 */
const postingKey = (type: string, draft: Pick<GstReturnDraft, 'id' | 'postingRun'>): string =>
	draft.postingRun ? `${type}:${draft.id}:${draft.postingRun}` : `${type}:${draft.id}`;

/**
 * Q7 Post the set-off (accounts brief): once the CA has approved a GSTR-3B, the set-off is posted as a journal (output
 * tax against the credit used) and the challan's payment from a bank account (the cash and the reverse-charge tax), in
 * one transaction, each once. The draft keeps both vouchers and the challan.
 */
@Injectable()
export class GstSetOffService {
	constructor(
		@Inject(GstReturnsService) private readonly returns: Pick<GstReturnsService, 'get'>,
		@Inject(GST_RETURN_DRAFT_REPOSITORY) private readonly drafts: Pick<GstReturnDraftRepository, 'save' | 'find'>,
		@Inject(BANK_REPOSITORY) private readonly banks: Pick<BankRepository, 'get'>,
		@Inject(GstLocations) private readonly places: Pick<GstLocations, 'under'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'post' | 'ensureRoleLedger' | 'undoHold' | 'undoByKeys'>,
		/** The date rules: GST is paid from its month on, up to today. */
		@Inject(DateRulesService) private readonly dates: DayChecks,
	) {}

	/** The ledgers the other taxpayers' payments post to, made in the books the first time they are needed. */
	private async ledgerFor(
		role: 'gst_cash_ledger' | 'composition_tax' | 'composition_tax_payable',
		by: string | null,
	) {
		const made = {
			gst_cash_ledger: ['GST electronic cash ledger', 'loans_and_advances'],
			composition_tax: ['Composition tax', 'indirect_expenses'],
			composition_tax_payable: ['Composition tax payable', 'duties_and_taxes'],
		}[role];
		return this.ledger.ensureRoleLedger(role, made[0] as string, made[1] as string, by);
	}

	/**
	 * The GSTIN's location the postings stand at: the stock location when it falls under this GSTIN, else the first
	 * active location that does. Which locations fall under a GSTIN is the one rule the returns use (`GstLocations`,
	 * audit V-02 and NB-16): a location's own link, else the home registration in its State; so a company whose one
	 * warehouse has no link of its own still posts its set-off.
	 */
	private async locationOf(gstRegistrationId: string): Promise<string> {
		const { all, here } = await this.places.under(gstRegistrationId);
		const stock = defaultStockLocation(all);
		const at = stock && here.has(stock) ? stock : all.find((l) => l.active && here.has(l.id))?.id;
		if (!at) throw refuse('books_need_a_location');
		return at;
	}

	/**
	 * What a payable return posts: GSTR-3B its set-off (PMT-06 deposits used first) and challan; PMT-06 the deposit
	 * into the GST cash ledger; CMP-08 the quarter's composition tax as an expense (dated the quarter's last day) and
	 * its payment with any reverse-charge tax.
	 */
	private async postings(
		draft: GstReturnDraft & { setOff: NonNullable<GstReturnDraft['setOff']> },
		by: string | null,
	) {
		const s = draft.setOff;
		const total = s.cash.igst + s.cash.cgst + s.cash.sgst;
		if (draft.returnType === 'PMT-06') {
			const cashLedger = await this.ledgerFor('gst_cash_ledger', by);
			return {
				expense: [] as GstPostingRow[],
				journal: [] as GstPostingRow[],
				challan: total ? [{ role: 'gst_cash_ledger', debitPaise: total }] : [],
				cashPaise: total,
				ids: { gst_cash_ledger: cashLedger } as Record<string, string>,
			};
		}
		if (draft.returnType === 'CMP-08') {
			const rcm = s.reverseChargeCash.igst + s.reverseChargeCash.cgst + s.reverseChargeCash.sgst;
			const tax = total - rcm;
			const ids = {
				composition_tax: await this.ledgerFor('composition_tax', by),
				composition_tax_payable: await this.ledgerFor('composition_tax_payable', by),
			};
			const expense = tax
				? [
						{ role: 'composition_tax', debitPaise: tax },
						{ role: 'composition_tax_payable', creditPaise: tax },
					]
				: [];
			const challan = [
				...(tax ? [{ role: 'composition_tax_payable', debitPaise: tax }] : []),
				...(rcm ? [{ role: 'rcm_payable', debitPaise: rcm }] : []),
			];
			return {
				expense,
				journal: [] as GstPostingRow[],
				challan,
				cashPaise: total,
				ids: ids as Record<string, string>,
			};
		}
		const posted = setOffPostings(s, s.reverseChargeCash, s.deposited ?? null);
		const ids: Record<string, string> = {};
		if (posted.journal.some((row) => row.role === 'gst_cash_ledger'))
			ids['gst_cash_ledger'] = await this.ledgerFor('gst_cash_ledger', by);
		// Audit V-04: table 5.1's interest, paid with the challan, to the GST interest ledger (made when first needed).
		if (posted.challan.some((row) => row.role === GST_INTEREST_LEDGER.role))
			ids[GST_INTEREST_LEDGER.role] = await this.ledger.ensureRoleLedger(
				GST_INTEREST_LEDGER.role,
				GST_INTEREST_LEDGER.name,
				GST_INTEREST_LEDGER.groupKey,
				by,
			);
		return { expense: [] as GstPostingRow[], ...posted, ids };
	}

	async post(
		id: string,
		write: GstSetOffPost,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<GstReturnDraft> {
		const draft = await this.returns.get(id);
		const payable = ['GSTR-3B', 'PMT-06', 'CMP-08'];
		if (!payable.includes(draft.returnType) || !draft.setOff) throw refuse('gst_set_off_not_3b');
		if (draft.status !== 'approved' && draft.status !== 'filed') throw refuse('gst_set_off_not_approved');
		if (draft.setOffVoucherId || draft.challanVoucherId) throw refuse('gst_set_off_posted');
		if (draft.version !== write.version) throw new ConflictException(accountsRefusal('gst_draft_changed'));
		const stamp = await checkDay(this.dates, 'gstSetOff.paidOn', write.paidOn, principal, {
			record: taxPaidFacts(draft.month),
			now,
		});
		const bank = await this.banks.get(write.bankAccountId);
		if (!bank) throw new NotFoundException(accountsRefusal('bank_account_unknown'));
		const by = principal?.userId ?? null;
		const { expense, journal, challan, cashPaise, ids } = await this.postings(
			{ ...draft, setOff: draft.setOff },
			by,
		);
		if (!journal.length && !cashPaise) throw refuse('gst_set_off_nothing');
		const locationId = await this.locationOf(draft.gstRegistrationId);
		const what = `${draft.returnType} ${draft.month} · ${draft.gstin}`;
		const lines = (rows: readonly GstPostingRow[]) =>
			rows.map(({ role, ...amounts }) => ({
				ledger: ids[role] ? { id: ids[role] as string } : { role },
				locationId,
				...amounts,
			}));
		const posted = await this.transactions.withTransaction(async (context) => {
			// A shut month: the first entry goes on the very day the person accepted, the return's others move with it.
			let first = true;
			const late = (): Pick<PostingRequest, 'late'> => {
				if (!write.bookOn) return {};
				const how = first ? { bookOn: write.bookOn } : ('automatic' as const);
				first = false;
				return { late: how };
			};
			const booked = expense.length
				? await this.ledger.post(
						{
							kind: 'journal',
							date: monthEnd(quarterOf(draft.month).last),
							narration: `Composition tax on the quarter's turnover, ${what}`,
							source: { type: 'compositionTax', id: draft.id, number: null },
							idempotencyKey: postingKey('compositionTax', draft),
							mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
							...late(),
							lines: lines(expense),
						},
						context,
						by,
					)
				: null;
			const setOff = journal.length
				? await this.ledger.post(
						{
							kind: 'journal',
							date: write.paidOn,
							narration: `GST set-off, ${what} (s.49, rule 88A)`,
							source: { type: 'gstSetOff', id: draft.id, number: null },
							idempotencyKey: postingKey('gstSetOff', draft),
							// One day was typed for both: the challan's line says it, or this one's when no cash is paid.
							stamp: cashPaise ? null : stamp,
							mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
							...late(),
							lines: lines(journal),
						},
						context,
						by,
					)
				: null;
			const paid = cashPaise
				? await this.ledger.post(
						{
							kind: 'payment',
							date: write.paidOn,
							narration: `GST challan ${write.challan} (PMT-06), ${what}`,
							source: { type: 'gstChallan', id: draft.id, number: write.challan },
							idempotencyKey: postingKey('gstChallan', draft),
							stamp,
							mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
							...late(),
							lines: [
								...lines(challan),
								{ ledger: { id: bank.ledgerId }, locationId, creditPaise: cashPaise },
							],
						},
						context,
						by,
					)
				: null;
			return { setOff, paid, booked };
		});
		try {
			return await this.drafts.save(
				{
					...draft,
					// The draft is stored as approved; filed is read from the filing.
					status: draft.status === 'filed' ? 'approved' : draft.status,
					arn: null,
					filedOn: null,
					setOffVoucherId: posted.setOff?.id ?? null,
					challanVoucherId: posted.paid?.id ?? null,
					expenseVoucherId: posted.booked?.id ?? null,
					challan: {
						number: write.challan,
						paidOn: write.paidOn,
						bankAccountId: bank.id,
						amountPaise: cashPaise,
						setOffNumber: posted.setOff?.number ?? null,
						challanNumber: posted.paid?.number ?? null,
					},
				},
				write.version,
			);
		} catch (error) {
			if (error instanceof Error && error.message === 'gst_draft_changed')
				throw new ConflictException(accountsRefusal('gst_draft_changed'));
			throw error;
		}
	}

	/**
	 * NB-01 (owner, 23 Dec 2026): a return's postings are undone here, never on their vouchers' pages: the set-off
	 * journal, the challan's payment and a CMP-08's composition tax together, or a GSTR-6's distribution.
	 *
	 * Never once the return is marked filed (`gst_postings_filed`): a filed return is corrected in the next return.
	 * Never while a later return used what this one paid in: a PMT-06 deposit the quarter's GSTR-3B has set off
	 * (`gst_deposit_used`). Never while an accepted bank line is matched to the challan's payment
	 * (`undo_bank_matched`), nor dated after today.
	 *
	 * In one transaction every standing entry is turned round (`reverseByKey`, keyed, so a second run posts nothing);
	 * the draft is then saved with its vouchers and challan cleared and its run moved on, over the version read, so
	 * the return can be posted again under new keys. A failure between the two is put right by pressing again: the
	 * entries already turned round are not turned round twice.
	 */
	async undo(
		id: string,
		write: DocumentUndo & { version: number },
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<GstReturnDraft> {
		const draft = await this.returns.get(id);
		const posted =
			draft.setOffVoucherId || draft.challanVoucherId || draft.expenseVoucherId || draft.distributionVoucherId;
		if (!posted) throw refuse('gst_postings_none');
		if (draft.status === 'filed') throw refuse('gst_postings_filed');
		if (draft.version !== write.version) throw new ConflictException(accountsRefusal('gst_draft_changed'));
		if (draft.returnType === 'PMT-06') {
			const quarter = await this.drafts.find(draft.gstRegistrationId, 'GSTR-3B', quarterOf(draft.month).last);
			if (quarter?.setOffVoucherId || quarter?.challanVoucherId) throw refuse('gst_deposit_used');
		}
		const keys = ['compositionTax', 'gstSetOff', 'gstChallan', 'isdDistribution'].map((type) =>
			postingKey(type, draft),
		);
		const on = write.on ?? istDay(now);
		const hold = await this.ledger.undoHold(keys, on, istDay(now));
		if (hold) throw refuse(hold);
		const by = principal?.userId ?? null;
		const reversal = await this.transactions.withTransaction((context) =>
			this.ledger.undoByKeys(
				keys,
				{ on, reason: write.reason },
				context,
				by,
				!!principal?.permissions.includes('accounts.lock'),
			),
		);
		try {
			return await this.drafts.save(
				{
					...draft,
					setOffVoucherId: null,
					challanVoucherId: null,
					expenseVoucherId: null,
					distributionVoucherId: null,
					challan: null,
					postingRun: (draft.postingRun ?? 0) + 1,
					postingsUndone: [
						...(draft.postingsUndone ?? []),
						{ on, reason: write.reason, at: now.toISOString(), by, voucherId: reversal?.id ?? null },
					],
				},
				write.version,
			);
		} catch (error) {
			if (error instanceof Error && error.message === 'gst_draft_changed')
				throw new ConflictException(accountsRefusal('gst_draft_changed'));
			throw error;
		}
	}

	/**
	 * GSTR-6 Post the distribution: one journal moving the approved credit from the ISD's input tax to each recipient
	 * GSTIN's (IGST to another State), dated the month's last day, once. The recipients' GSTR-3B take it in 4A(4).
	 */
	async distribute(
		id: string,
		write: GstDistributionPost,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<GstReturnDraft> {
		const draft = await this.returns.get(id);
		if (draft.returnType !== 'GSTR-6' || !draft.isdShares?.length) throw refuse('gst_distribution_not_isd');
		if (draft.status !== 'approved' && draft.status !== 'filed') throw refuse('gst_set_off_not_approved');
		if (draft.distributionVoucherId) throw refuse('gst_set_off_posted');
		if (draft.version !== write.version) throw new ConflictException(accountsRefusal('gst_draft_changed'));
		const by = principal?.userId ?? null;
		const isd = await this.locationOf(draft.gstRegistrationId);
		const heads = [
			['igst', 'input_igst'],
			['cgst', 'input_cgst'],
			['sgst', 'input_sgst'],
		] as const;
		const lines: { ledger: { role: string }; locationId: string; debitPaise?: number; creditPaise?: number }[] = [];
		for (const share of draft.isdShares) {
			const at = await this.locationOf(share.registrationId);
			for (const [head, role] of heads) {
				if (share.credit[head])
					lines.push({ ledger: { role }, locationId: at, debitPaise: share.credit[head] });
				if (share.from[head]) lines.push({ ledger: { role }, locationId: isd, creditPaise: share.from[head] });
			}
		}
		if (!lines.length) throw refuse('gst_set_off_nothing');
		const voucher = await this.transactions.withTransaction((context) =>
			this.ledger.post(
				{
					kind: 'journal',
					date: monthEnd(draft.month),
					narration: `ISD distribution, GSTR-6 ${draft.month} · ${draft.gstin} (rule 39)`,
					source: { type: 'isdDistribution', id: draft.id, number: null },
					idempotencyKey: postingKey('isdDistribution', draft),
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
					lines,
				},
				context,
				by,
			),
		);
		try {
			return await this.drafts.save(
				{
					...draft,
					status: draft.status === 'filed' ? 'approved' : draft.status,
					arn: null,
					filedOn: null,
					distributionVoucherId: voucher.id,
				},
				write.version,
			);
		} catch (error) {
			if (error instanceof Error && error.message === 'gst_draft_changed')
				throw new ConflictException(accountsRefusal('gst_draft_changed'));
			throw error;
		}
	}
}
