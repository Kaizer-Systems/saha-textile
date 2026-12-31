import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import type {
	TdsFiledReturn,
	TdsFiling,
	TdsFilingQuery,
	TdsFilingState,
	TdsFilingWrite,
	TdsQuarter,
} from '@saha-textile/contracts';
import {
	challansOfReturn,
	changedAfterFiling,
	istDay,
	standingReturn,
	TDS_DUE_RULE_SET,
	tdsCorrectionUntil,
	tdsReturnOn,
	type TdsQuarterPapers,
	type TdsRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { stamped } from '../date-rules/date-stamp';
import { tdsFiledFacts } from '../date-rules/records-books';
import { TDS_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { accountsRefusal } from './accounts-refusal';
import { EditLogService } from './edit-log';
import { LedgerService } from './ledger.service';
import { TdsService } from './tds.service';

/** The rule set income tax's year and the correction limit are read from. */
const LAW_YEARS_SET = 'RS-YEARS';

/**
 * A quarter's TDS return marked as filed, and its corrections (approved "TDS return filed", 26 December 2026). Filing
 * happens on the income-tax portal; this records it. The quarter stays open: a payment found late is entered on its own
 * day, and a deduction or a challan can still be undone. What was filed is kept, and what came after it is listed until
 * a correction is marked filed.
 */
@Injectable()
export class TdsFilingService {
	constructor(
		@Inject(TDS_REPOSITORY)
		private readonly store: Pick<
			TdsRepository,
			'deductions' | 'challans' | 'filings' | 'insertFiling' | 'addCorrection'
		>,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		@Inject(TdsService) private readonly tds: Pick<TdsService, 'quarterNamed' | 'quarters'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'nameOf'>,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		/** The date rules: a return is filed after its quarter and never after today; a correction, after what it corrects. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	/** The quarter's return as filed, or null: a quarter is marked once, and its corrections stand with it. */
	private async filingOf(quarter: string): Promise<TdsFiling | null> {
		return (await this.store.filings()).find((one) => one.quarter === quarter) ?? null;
	}

	/** The papers a quarter's return is made of: its deductions, undone ones too, and the challans of their sections. */
	private async papersOf(days: { from: string; to: string }): Promise<TdsQuarterPapers> {
		const [deductions, challans] = await Promise.all([
			this.store.deductions(days.from, days.to),
			this.store.challans(),
		]);
		return { deductions, challans: challansOfReturn(deductions, challans, days) };
	}

	/** The last day a correction of the quarter is taken, from the rule sets in force for it. */
	private async correctUntil(quarterEnd: string): Promise<string | null> {
		const [lawYears, dueRules] = await Promise.all([
			this.templates.ruleSetEntries(LAW_YEARS_SET),
			this.templates.ruleSetEntries(TDS_DUE_RULE_SET),
		]);
		return tdsCorrectionUntil(lawYears, dueRules, quarterEnd);
	}

	/**
	 * Where a quarter's return stands: what one filed on the day asked for (today, when none is) holds, and once one is
	 * filed, what stands on the portal and every change since. Read from the papers each time, so nothing can be missed.
	 */
	async state({ quarter, on }: TdsFilingQuery, now = new Date()): Promise<TdsFilingState> {
		const today = istDay(now);
		const filing = await this.filingOf(quarter);
		const days = filing ?? (await this.tds.quarterNamed(quarter));
		const papers = await this.papersOf(days);
		const { count, amountINR } = tdsReturnOn(papers, on ?? today);
		const answer = {
			mayFile: days.to < today && papers.deductions.some((d) => !d.reversed),
			count,
			amountINR,
			filed: filing?.returns.length ?? 0,
		};
		if (!filing) return { ...answer, filing: null };
		const stands = standingReturn(filing);
		const after = [];
		for (const change of changedAfterFiling(papers, stands))
			after.push({ ...change, by: change.by ? await this.ledger.nameOf(change.by) : '' });
		return {
			...answer,
			filing: {
				filedOn: stands.filedOn,
				receipt: stands.receipt,
				count: stands.count,
				amountINR: stands.amountINR,
				by: stands.byName,
				correctUntil: await this.correctUntil(filing.to),
				after,
			},
		};
	}

	/**
	 * Refuses a quarter while an earlier one the page offers has deductions and no return: returns are filed in order,
	 * as GST's are. The oldest is named.
	 */
	private async refuseBeforeEarlier(from: string, now: Date): Promise<void> {
		const filed = new Set((await this.store.filings()).map((one) => one.quarter));
		const waiting = (await this.tds.quarters(now))
			.filter((one) => one.to < from && !filed.has(one.quarter))
			.sort((a, b) => a.from.localeCompare(b.from));
		if (!waiting.length) return;
		const standing = (await this.store.deductions((waiting[0] as TdsQuarter).from, from)).filter(
			(d) => !d.reversed,
		);
		const first = waiting.find((one) => standing.some((d) => d.date >= one.from && d.date <= one.to));
		if (first)
			throw new ConflictException(accountsRefusal('tds_earlier_quarter_unfiled', { quarter: first.quarter }));
	}

	/**
	 * Marks a quarter's return as filed, or its next correction once it is. Once only: the quarter is the filing's own
	 * key and a correction is added only to the returns the caller read, so of two presses at once the second answers
	 * with what stands. What the return held is worked out for the day it was filed and has to be what the window
	 * showed: a payment entered meanwhile is looked at first.
	 */
	async mark(
		write: TdsFilingWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<TdsFilingState> {
		const { quarter } = write;
		const filing = await this.filingOf(quarter);
		const returns = filing?.returns ?? [];
		const there = returns[write.filed];
		if (there && there.receipt === write.receipt && there.filedOn === write.filedOn)
			return this.state({ quarter }, now);
		if (returns.length !== write.filed) throw new ConflictException(accountsRefusal('tds_quarter_filed'));
		const { from, to } = filing ?? (await this.tds.quarterNamed(quarter));
		const last = filing ? standingReturn(filing) : null;
		const stamp = await checkDay(this.dates, 'tdsFiling.filedOn', write.filedOn, principal, {
			record: tdsFiledFacts(to, last?.filedOn ?? null),
			now,
		});
		const holds = tdsReturnOn(await this.papersOf({ from, to }), write.filedOn);
		if (!last && !holds.count) throw new BadRequestException(accountsRefusal('tds_quarter_empty'));
		if (holds.count !== write.count || holds.amountINR !== write.amountINR)
			throw new ConflictException(accountsRefusal('tds_quarter_changed'));
		if (!last) await this.refuseBeforeEarlier(from, now);
		const by = principal?.userId ?? null;
		const made: TdsFiledReturn = {
			...holds,
			receipt: write.receipt,
			filedOn: write.filedOn,
			acknowledgement: write.acknowledgement,
			by,
			byName: by ? await this.ledger.nameOf(by) : '',
			at: now.toISOString(),
		};
		const receipt = [{ field: 'receipt', before: last?.receipt ?? null, after: write.receipt }];
		const said = stamped({ filedOn: write.filedOn, count: holds.count, amountINR: holds.amountINR }, stamp);
		const kept = await this.transactions.withTransaction(async (context) => {
			const saved = last
				? await this.store.addCorrection(quarter, returns.length, made, context)
				: await this.store.insertFiling({ quarter, from, to, returns: [made] }, context);
			const action = last ? 'tds.return.corrected' : 'tds.return.filed';
			if (saved) await this.log.append(by, action, 'tdsReturn', quarter, receipt, said, context);
			return saved;
		});
		// Someone marked it at the same moment: read again, this answers with theirs or says that it differs.
		return kept ? this.state({ quarter }, now) : this.mark(write, principal, now);
	}
}
