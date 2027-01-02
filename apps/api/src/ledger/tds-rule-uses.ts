import type { RuleEntryRef, TdsDeduction } from '@saha-textile/contracts';
import {
	entriesInForce,
	kindEffects,
	ruleRef,
	type RuleUse,
	type RuleUseSource,
	type TdsRepository,
} from '@saha-textile/core-domain';

import type { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';

/** The TDS sections rule set. */
const TDS_SECTIONS_SET = 'RS-TDS';
/** The open end of a span that has none. */
const LAST_DAY = '9999-12-31';

/**
 * What a deduction's paper is called on the screens that list it. A payment of an expense bill or a self-invoice is its
 * payment voucher, whose id the deduction keeps; a partner's is the year close it was posted with; the other two are
 * named as the books name them.
 */
const DOCUMENT_TYPES: Readonly<Record<TdsDeduction['source']['type'], string>> = {
	expenseBillPayment: 'paymentVoucher',
	selfInvoicePayment: 'paymentVoucher',
	supplierPayment: 'supplierPayment',
	businessSetOff: 'businessSetOff',
	partnerShare: 'yearClose',
};

/**
 * Where a newer version of the TDS sections rule set (RS-TDS) finds the documents that read it: every deduction that
 * stands, with the entry it was deducted under (the reference it kept; for a deduction kept before references were,
 * the installed version's entry for its key, code and day), under the paper it was made with, which is what a person
 * opens. A deduction a challan has paid keeps its figures. The
 * API registers this with `RuleUseRegistry` and the release step reads the same documents through it.
 */
export function tdsRuleUseSource(
	store: Pick<TdsRepository, 'deductions'>,
	templates: Pick<AccountsTemplatesService, 'installedRuleSet' | 'kind'>,
): RuleUseSource {
	return {
		sets: [TDS_SECTIONS_SET],
		usesOf: async (setCode, span): Promise<RuleUse[]> => {
			if (setCode !== TDS_SECTIONS_SET) return [];
			const deductions = (await store.deductions(span.from, span.to ?? LAST_DAY)).filter(
				(deduction) => !deduction.reversed,
			);
			if (!deductions.length) return [];
			const set = await templates.installedRuleSet(setCode);
			const kind = await templates.kind();
			// The company's own entry of a section: one section has an entry for each deductor class.
			const scope = { kind, deductor: kindEffects(kind).tdsDeductorClass };
			return deductions.map((deduction) => {
				const entry = (set ? entriesInForce(set.entries, deduction.date, scope) : []).find(
					(each) => each.key === deduction.key && each.code === deduction.code,
				);
				// With no entry to name, the reference names none of the version's entries, so the deduction is
				// listed as one a newer version may change rather than passed as unchanged.
				const unnamed: RuleEntryRef = {
					setCode,
					version: set?.version ?? 1,
					entry: set?.entries.length ?? 0,
					key: deduction.key,
					code: deduction.code,
					from: deduction.date,
				};
				return {
					documentType: DOCUMENT_TYPES[deduction.source.type],
					documentId: deduction.source.id,
					number: deduction.source.number,
					date: deduction.date,
					ref: deduction.rule ?? (set && entry ? ruleRef(setCode, set.version, set.entries, entry) : unnamed),
					locked: !!deduction.challanId,
				};
			});
		},
	};
}
