import type { AuditFieldDiff, BankLine, DraftLine, MatchRule, PaymentGatewayId } from '@saha-textile/contracts';

import type { LedgerRef, MoneyRow } from '../ledger/money-postings';

/**
 * Reconciling a bank account (accounts brief BA7, BA10). Pure: a statement line, the entries of the books on the
 * account not matched yet, and the matching rules give a suggestion; nothing is final until a person accepts it.
 */

/** An entry of the books on the bank account, with what can identify it on a statement. */
export interface Candidate {
	voucherId: string;
	date: string;
	inPaise: number;
	outPaise: number;
	/** Its narration and number: party names are read from it. */
	text: string;
	/** References the books hold for it: a gateway payout's, a UPI or bank reference, a cheque number. */
	references: readonly { kind: 'payout' | 'upi' | 'other'; value: string }[];
	/**
	 * Brief 26 B13: a counter UPI payment still in UPI and card clearing, not an entry on the account. Only its UPI
	 * reference finds it, and accepting moves the money from the clearing to the bank.
	 */
	clearing?: boolean;
}

export type Suggestion =
	| { kind: 'entries'; voucherIds: string[]; why: string; sure: boolean; ruleId: string }
	| {
			kind: 'new';
			entry: 'bank_charge' | 'interest' | 'upi_settlement' | 'gateway_topup';
			gstPercent: number | null;
			why: string;
			ruleId: string;
			/** Brief 26 revision 8 (E5): the gateway a top-up pays. */
			gateway?: PaymentGatewayId;
			/** A UPI settlement: the counter payment it clears. */
			settles?: string;
			/**
			 * Refunds brief D4: entries the line also pays, so the entry made takes only the rest (`amountPaise`): a ₹105
			 * line = a ₹100 refund + a ₹5 bank-charges draft.
			 */
			alsoPays?: string[];
			/** The entry's own amount when the line also pays other entries; the line's whole amount otherwise. */
			amountPaise?: number;
	  };

type Rule = Omit<MatchRule, 'updatedAt'>;

/**
 * Financial and related services (SAC heading 9971): what a bank's charge is rated by in RS-HSN-RATES (owner lock
 * 12 Dec 2026, no rate in code). A code, not a rate.
 */
export const BANK_CHARGE_SAC = '9971';

/** The app's own rules (BA10), tried first and in this order; each can be turned off, not removed. */
export const BUILT_IN_RULES: readonly Rule[] = [
	{
		id: 'rule_gateway_ref',
		order: 0,
		builtIn: true,
		when: 'gateway_ref',
		words: [],
		onlyIn: true,
		then: 'match',
		gstPercent: null,
		gateway: null,
		on: true,
	},
	{
		id: 'rule_upi_ref',
		order: 1,
		builtIn: true,
		when: 'upi_ref',
		words: [],
		onlyIn: false,
		then: 'match',
		gstPercent: null,
		gateway: null,
		on: true,
	},
	{
		id: 'rule_amount_party',
		order: 2,
		builtIn: true,
		when: 'amount_party',
		words: [],
		onlyIn: false,
		then: 'suggest',
		gstPercent: null,
		gateway: null,
		on: true,
	},
	{
		id: 'rule_bank_charges',
		order: 3,
		builtIn: true,
		when: 'words',
		words: ['SMS ALERT', 'CHG'],
		onlyIn: false,
		then: 'bank_charge',
		// No rate of its own: each line takes the one RS-HSN-RATES gives BANK_CHARGE_SAC on its day (a person may set one).
		gstPercent: null,
		gateway: null,
		on: true,
	},
	{
		id: 'rule_interest',
		order: 4,
		builtIn: true,
		when: 'words',
		words: ['INT CR'],
		onlyIn: true,
		then: 'interest',
		gstPercent: null,
		gateway: null,
		on: true,
	},
];

/** Upper case, words and digits only: how a line and a reference are compared. */
export function normalText(text: string): string {
	return text
		.toUpperCase()
		.replace(/[^A-Z0-9]+/g, ' ')
		.trim();
}

/** Words that say what an entry is, not who it is with. */
const NOT_NAMES = new Set([
	'AGAINST',
	'BANK',
	'BILL',
	'CASH',
	'CREDIT',
	'DEBIT',
	'ENTRY',
	'FROM',
	'IMPS',
	'INVOICE',
	'NEFT',
	'NOTE',
	'ORDER',
	'PAYMENT',
	'PURCHASE',
	'RECEIPT',
	'RECEIVED',
	'REFUND',
	'REVERSAL',
	'RTGS',
	'TRANSFER',
	'VOUCHER',
]);

/** The names in an entry's narration: words of four letters or more that aren't about the money itself. */
export function partyWords(text: string): string[] {
	return normalText(text)
		.split(' ')
		.filter((word) => word.length >= 4 && !/\d/.test(word) && !NOT_NAMES.has(word));
}

/** The words a month's pay goes by: the books say "Salaries paid for 2027-02", the bank's line SALARY or WAGES. */
const PAY_WORDS = ['SALARIES', 'SALARY', 'WAGES'];

/** Whether a line's text has a word of an entry's narration; a word for pay is found under any of its names. */
const sharesWord = (text: string, narration: string) =>
	partyWords(narration)
		.flatMap((word) => (PAY_WORDS.includes(word) ? PAY_WORDS : [word]))
		.some((word) => text.includes(word));

const dayGap = (a: string, b: string) =>
	Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

/**
 * BA7's suggestion for a line: the first rule (in order, switched on, not turned down for this line) that finds
 * something. Entries must move the same money the same way; `taken` are entries other lines already hold. Before the
 * first rule on words, a line of money out larger than an entry a reference or party rule finds is split (D4).
 */
export function suggestMatch(
	line: Pick<BankLine, 'date' | 'description' | 'reference' | 'inPaise' | 'outPaise' | 'rejectedKeys'>,
	candidates: readonly Candidate[],
	rules: readonly Rule[],
	taken: ReadonlySet<string> = new Set(),
): Suggestion | null {
	const isIn = line.inPaise > 0;
	const text = normalText(`${line.description} ${line.reference}`);
	const rejected = new Set(line.rejectedKeys);
	const free = candidates.filter((c) => !taken.has(c.voucherId) && !rejected.has(c.voucherId));
	const open = free.filter((c) =>
		isIn ? c.inPaise === line.inPaise : c.outPaise === line.outPaise && c.outPaise > 0,
	);
	const ordered = [...rules]
		.filter((rule) => rule.on && !rejected.has(rule.id) && (isIn || !rule.onlyIn))
		.sort((a, b) => a.order - b.order);
	let splitTried = isIn;
	for (const rule of ordered) {
		if (rule.when === 'words' && !splitTried) {
			splitTried = true;
			const split = trySplit(line, text, free, ordered);
			if (split !== undefined) return split;
		}
		const found = tryRule(rule, line.date, text, isIn, open);
		if (found !== undefined) return found;
	}
	return splitTried ? null : (trySplit(line, text, free, ordered) ?? null);
}

/**
 * Refunds brief D4: a line of money out larger than one entry a reference or party rule finds (the rest smaller than
 * the entry). The rest becomes a bank-charges draft only when the line's first words to match a rule are a bank-charge
 * rule's; otherwise the line is left for a person to split (null). Undefined when no such entry is found.
 */
function trySplit(
	line: Pick<BankLine, 'date' | 'outPaise'>,
	text: string,
	free: readonly Candidate[],
	ordered: readonly Rule[],
): Suggestion | null | undefined {
	const smaller = free.filter((c) => !c.clearing && c.outPaise < line.outPaise && c.outPaise * 2 > line.outPaise);
	for (const rule of ordered) {
		if (rule.when === 'words') continue;
		const [hit] = finds(rule, line.date, text, smaller).sort(
			(a, b) => dayGap(a.date, line.date) - dayGap(b.date, line.date) || b.outPaise - a.outPaise,
		);
		if (!hit) continue;
		const words = ordered.find((r) => r.when === 'words' && r.words.some((w) => text.includes(normalText(w))));
		if (words?.then !== 'bank_charge') return null;
		const word = words.words.find((w) => text.includes(normalText(w))) as string;
		return {
			kind: 'new',
			entry: 'bank_charge',
			gstPercent: words.gstPercent,
			why: `split:${rule.when}:${word}`,
			ruleId: words.id,
			alsoPays: [hit.voucherId],
			amountPaise: line.outPaise - hit.outPaise,
		};
	}
	return undefined;
}

/** The entries a reference or party rule picks out among some, whatever their amount. */
function finds(rule: Rule, date: string, text: string, among: readonly Candidate[]): Candidate[] {
	if (rule.when === 'amount_party') return among.filter((c) => dayGap(c.date, date) <= 3 && sharesWord(text, c.text));
	const kind = rule.when === 'gateway_ref' ? 'payout' : 'upi';
	return among.filter((c) =>
		c.references.some((r) => r.kind === kind && r.value.length >= 6 && text.includes(normalText(r.value))),
	);
}

/** One rule on one line: a suggestion, null for "leave it for a person", or undefined to try the next rule. */
function tryRule(
	rule: Rule,
	date: string,
	text: string,
	isIn: boolean,
	open: readonly Candidate[],
): Suggestion | null | undefined {
	const entries = (hits: readonly Candidate[], why: string): Extract<Suggestion, { kind: 'entries' }> => ({
		kind: 'entries',
		voucherIds: [(hits[0] as Candidate).voucherId],
		why,
		sure: hits.length === 1 && rule.then === 'match',
		ruleId: rule.id,
	});
	if (rule.when === 'gateway_ref' || rule.when === 'upi_ref') {
		const hits = finds(rule, date, text, open);
		const onAccount = hits.filter((c) => !c.clearing);
		if (onAccount.length) return entries(onAccount, rule.when);
		// Otherwise a counter payment waiting in UPI and card clearing (money in, so only a line of money in reaches it).
		const [counter] = hits;
		return counter
			? {
					kind: 'new',
					entry: 'upi_settlement',
					gstPercent: null,
					why: rule.when,
					ruleId: rule.id,
					settles: counter.voucherId,
				}
			: undefined;
	}
	if (rule.when === 'amount_party') {
		const hits = finds(
			rule,
			date,
			text,
			open.filter((c) => !c.clearing),
		).sort((a, b) => dayGap(a.date, date) - dayGap(b.date, date));
		if (!hits.length) return undefined;
		// A party with one entry of that amount is sure; several leave the nearest as a guess.
		return { ...entries(hits, rule.when), sure: hits.length === 1 };
	}
	const word = rule.words.find((w) => text.includes(normalText(w)));
	if (!word) return undefined;
	if (rule.then === 'leave') return null;
	if ((rule.then === 'bank_charge' && !isIn) || (rule.then === 'interest' && isIn))
		return { kind: 'new', entry: rule.then, gstPercent: rule.gstPercent, why: `rule:${word}`, ruleId: rule.id };
	// Brief 26 revision 8 (E5): money going out to a gateway, to cover its balance below zero.
	if (rule.then === 'gateway_topup' && !isIn && rule.gateway)
		return {
			kind: 'new',
			entry: 'gateway_topup',
			gstPercent: null,
			why: `rule:${word}`,
			ruleId: rule.id,
			gateway: rule.gateway,
		};
	return undefined;
}

/**
 * The entry a rule makes on Accept (BA7 "New: bank charges ₹50 + GST ₹9"), less the bank's own side: bank charges with
 * their GST taken out of the amount (input tax, CGST and SGST), or interest received.
 */
export function ruleEntryRows(
	entry: 'bank_charge' | 'interest' | 'upi_settlement' | 'gateway_topup',
	amountPaise: number,
	gstPercent: number | null,
	/** Brief 26 revision 8 (E5): where the gateway's money waits, which a top-up fills. */
	gatewayClearing: LedgerRef = { role: 'gateway_clearing' },
): MoneyRow[] {
	if (entry === 'gateway_topup') return [{ ledger: gatewayClearing, debitPaise: amountPaise }];
	if (entry === 'interest') return [{ ledger: { role: 'interest_received' }, creditPaise: amountPaise }];
	if (entry === 'upi_settlement') return [{ ledger: { role: 'upi_card_clearing' }, creditPaise: amountPaise }];
	const { taxable, tax } = taxIncluded(amountPaise, gstPercent ?? 0);
	const { cgst, sgst } = taxHalves(tax);
	return [
		{ ledger: { role: 'bank_charges' }, debitPaise: taxable },
		{ ledger: { role: 'input_cgst' }, debitPaise: cgst },
		{ ledger: { role: 'input_sgst' }, debitPaise: sgst },
	].filter((row) => row.debitPaise > 0);
}

/** A bank's charge with its GST in it (what the bank took), as the charge before tax and the tax (paise). */
export function taxIncluded(amountPaise: number, ratePercent: number): { taxable: number; tax: number } {
	const taxable = Math.round((amountPaise * 100) / (100 + ratePercent));
	return { taxable, tax: amountPaise - taxable };
}

/** A bank charge's GST within the State in two halves: CGST the lower half, SGST the rest (the odd paisa). */
export function taxHalves(taxPaise: number): { cgst: number; sgst: number } {
	const cgst = Math.floor(taxPaise / 2);
	return { cgst, sgst: taxPaise - cgst };
}

/** A rule as a person may write it (BA10 Add rule): words need words; references and amounts match or suggest. */
export function ruleProblem(
	rule: Pick<MatchRule, 'when' | 'then' | 'words' | 'gstPercent'> & { gateway?: PaymentGatewayId | null },
): string | null {
	if (rule.when === 'words') {
		if (!rule.words.length) return 'match_rule_needs_words';
		if (!['bank_charge', 'interest', 'leave', 'gateway_topup'].includes(rule.then)) return 'match_rule_then_wrong';
		// Brief 26 revision 8 (E5): money paid to a gateway names the gateway.
		return rule.then === 'gateway_topup' && !rule.gateway ? 'match_rule_needs_gateway' : null;
	}
	return ['match', 'suggest'].includes(rule.then) ? null : 'match_rule_then_wrong';
}

/** A draft line as the edit log names it: its ledger and location by name, and its money. */
const lineWords = (line: DraftLine) => ({
	ledger: line.ledgerName,
	location: line.locationName,
	debitPaise: line.debitPaise,
	creditPaise: line.creditPaise,
});

/**
 * Refunds brief D1 note: what "Edit before confirming" changed in a draft, field by field, for the entry's history.
 * Lines are numbered from 1; a line added has no `before`, a line taken out no `after`.
 */
export function draftDiffs(
	drafted: readonly DraftLine[],
	confirmed: readonly DraftLine[],
	narration: { before: string; after: string },
): AuditFieldDiff[] {
	const diffs: AuditFieldDiff[] = [];
	for (let i = 0; i < Math.max(drafted.length, confirmed.length); i += 1) {
		const before = drafted[i];
		const after = confirmed[i];
		const field = `lines[${i + 1}]`;
		if (!before || !after) {
			diffs.push({
				field,
				before: before ? lineWords(before) : null,
				after: after ? lineWords(after) : null,
			});
			continue;
		}
		if (before.ledgerId !== after.ledgerId)
			diffs.push({ field: `${field}.ledger`, before: before.ledgerName, after: after.ledgerName });
		if (before.locationId !== after.locationId)
			diffs.push({ field: `${field}.location`, before: before.locationName, after: after.locationName });
		if (before.debitPaise !== after.debitPaise)
			diffs.push({ field: `${field}.debit`, before: before.debitPaise, after: after.debitPaise });
		if (before.creditPaise !== after.creditPaise)
			diffs.push({ field: `${field}.credit`, before: before.creditPaise, after: after.creditPaise });
	}
	if (narration.before !== narration.after)
		diffs.push({ field: 'narration', before: narration.before, after: narration.after });
	return diffs;
}
