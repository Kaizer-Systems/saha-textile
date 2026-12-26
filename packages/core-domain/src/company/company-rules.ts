import type {
	BusinessKind,
	CompanyProfile,
	DeductorClass,
	FeatureKey,
	GstRegistration,
	GstRegistrationTerms,
} from '@saha-textile/contracts';

import { roundMoney } from '../pricing/money';

/**
 * Company setup rules (accounts brief J, CT1–CT7 and G1–G2; owner-approved 2026-11-23).
 * Pure functions: the API checks a save with them, the admin shows the same problems inline.
 */

export type CompanyProblem =
	| 'proprietor_needed'
	| 'partners_two_or_more'
	| 'partner_shares_total_100'
	| 'llp_two_designated_partners'
	| 'opc_one_shareholder'
	| 'opc_nominee_needed'
	| 'company_two_directors'
	| 'company_one_director'
	| 'cin_needed'
	| 'llpin_needed'
	| 'paid_up_over_authorised'
	| 'deed_dates_out_of_order';

/** The kinds of business offered (public limited is not), in the order the picker shows them; same as contracts' BUSINESS_KINDS. */
export const BUSINESS_KIND_LIST: readonly BusinessKind[] = [
	'proprietorship',
	'partnership',
	'llp',
	'private_limited_opc',
	'private_limited',
];

/** To two places, half away from zero (owner's money rule, 19 Dec 2026); a loss rounds like a profit. */
const twoDecimals = (value: number): number => roundMoney(value);

/** What a save must have for its kind of business (CT2–CT5). */
export function companyProblems(profile: CompanyProfile): CompanyProblem[] {
	const problems: CompanyProblem[] = [];
	const shares = twoDecimals(profile.partners.reduce((sum, partner) => sum + partner.profitSharePercent, 0));
	switch (profile.kind) {
		case 'proprietorship':
			if (!profile.proprietor) problems.push('proprietor_needed');
			break;
		case 'partnership':
			if (profile.partners.length < 2) problems.push('partners_two_or_more');
			if (profile.partners.length && shares !== 100) problems.push('partner_shares_total_100');
			break;
		case 'llp':
			if (profile.partners.length < 2) problems.push('partners_two_or_more');
			if (profile.partners.filter((partner) => partner.designated).length < 2)
				problems.push('llp_two_designated_partners');
			if (profile.partners.length && shares !== 100) problems.push('partner_shares_total_100');
			if (!profile.llpin) problems.push('llpin_needed');
			break;
		case 'private_limited_opc':
			if (profile.shareholders.length !== 1) problems.push('opc_one_shareholder');
			if (!profile.nomineeName) problems.push('opc_nominee_needed');
			if (profile.directors.length < 1) problems.push('company_one_director');
			if (!profile.cin) problems.push('cin_needed');
			break;
		case 'private_limited':
			if (profile.directors.length < 2) problems.push('company_two_directors');
			if (!profile.cin) problems.push('cin_needed');
			break;
	}
	if (
		(profile.kind === 'private_limited' || profile.kind === 'private_limited_opc') &&
		profile.paidUpCapitalINR > profile.authorisedCapitalINR
	)
		problems.push('paid_up_over_authorised');
	if ((profile.kind === 'partnership' || profile.kind === 'llp') && !deedsInOrder(profile))
		problems.push('deed_dates_out_of_order');
	return problems;
}

/**
 * YC2: earlier deeds run oldest first, each starting before it ends and after the one before ended, and today's deed
 * starts after the last of them (a deed with earlier ones always has its own start).
 */
export function deedsInOrder(profile: Pick<CompanyProfile, 'deedFrom' | 'earlierDeeds'>): boolean {
	let lastEnd = '';
	for (const deed of profile.earlierDeeds) {
		if ((deed.from ?? '') > deed.to || (lastEnd && (deed.from ?? '') <= lastEnd)) return false;
		lastEnd = deed.to;
	}
	return !lastEnd || (profile.deedFrom !== null && profile.deedFrom > lastEnd);
}

/**
 * What changes with the kind of business (CT6), as the screens and the books read it. The one place kind differences
 * live (owner lock 12 Dec 2026): a service reads an effect, never `kind === …`; the law's figures stay in rule data.
 */
export interface KindEffects {
	ownersAccounts: 'capital_and_drawings' | 'partner_capital_and_current' | 'share_capital_and_reserves';
	statements: 'non_corporate' | 'llp' | 'schedule_iii';
	depreciationBooks: readonly ('companies_act' | 'income_tax')[];
	incomeTaxReturn: 'ITR-3' | 'ITR-5' | 'ITR-6';
	companiesActAuditTrail: boolean;
	ownersPaidAs: 'drawings' | 'interest_and_remuneration' | 'salary_or_fees';
	/**
	 * MC-01: the Income-tax Act's deductor class the RS-TDS entries are read for: a proprietor deducts as an individual,
	 * a partnership or LLP as a firm, a private limited or one person company as a company.
	 */
	tdsDeductorClass: DeductorClass;
	/** A-27, CARO 2020: whether CARO can apply at all (a company); whether it does comes from RS-CARO (`caroApplies`). */
	caroMayApply: boolean;
	/**
	 * Whether the law fixes the books year (a company: Companies Act s.2(41)); the month it starts in is RS-YEARS'
	 * `company_books_year_start`, never a constant. Other kinds choose their own books year.
	 */
	booksYearFixedByLaw: boolean;
	/**
	 * Government corrections (E7, 19 Dec 2026): whether income tax is the owner's own (a proprietor's tax, its interest and
	 * penalty, paid from the business, are drawings) rather than the business's (a firm, an LLP or a company).
	 */
	incomeTaxIsOwners: boolean;
}

export function kindEffects(kind: BusinessKind): KindEffects {
	switch (kind) {
		case 'proprietorship':
			return {
				ownersAccounts: 'capital_and_drawings',
				statements: 'non_corporate',
				depreciationBooks: ['income_tax'],
				incomeTaxReturn: 'ITR-3',
				companiesActAuditTrail: false,
				ownersPaidAs: 'drawings',
				tdsDeductorClass: 'individual_huf',
				caroMayApply: false,
				booksYearFixedByLaw: false,
				incomeTaxIsOwners: true,
			};
		case 'partnership':
			return {
				ownersAccounts: 'partner_capital_and_current',
				statements: 'non_corporate',
				depreciationBooks: ['income_tax'],
				incomeTaxReturn: 'ITR-5',
				companiesActAuditTrail: false,
				ownersPaidAs: 'interest_and_remuneration',
				tdsDeductorClass: 'firm',
				caroMayApply: false,
				booksYearFixedByLaw: false,
				incomeTaxIsOwners: false,
			};
		case 'llp':
			return {
				ownersAccounts: 'partner_capital_and_current',
				statements: 'llp',
				depreciationBooks: ['income_tax'],
				incomeTaxReturn: 'ITR-5',
				companiesActAuditTrail: false,
				ownersPaidAs: 'interest_and_remuneration',
				tdsDeductorClass: 'firm',
				caroMayApply: false,
				booksYearFixedByLaw: false,
				incomeTaxIsOwners: false,
			};
		case 'private_limited_opc':
		case 'private_limited':
			return {
				ownersAccounts: 'share_capital_and_reserves',
				statements: 'schedule_iii',
				depreciationBooks: ['companies_act', 'income_tax'],
				incomeTaxReturn: 'ITR-6',
				companiesActAuditTrail: true,
				ownersPaidAs: 'salary_or_fees',
				tdsDeductorClass: 'company',
				caroMayApply: true,
				booksYearFixedByLaw: true,
				incomeTaxIsOwners: false,
			};
	}
}

/**
 * What the income-tax law allows a firm for its partners in a year (s.40(b)): the most interest on their capital, and
 * the scale of working partners' remuneration on book profit. The figures are dated rule data (RS-PARTNERS), read for
 * the year they apply to by `partnerPayOn`; none is written here.
 */
export interface PartnerPayRules {
	/** Interest on capital allowed up to this rate a year, simple. */
	interestCapPercent: number;
	/** Remuneration allowed at least, in a loss too. */
	leastINR: number;
	/** Of book profit up to `firstPartINR`, this share; of the rest, `restPercent`. */
	firstPartINR: number;
	firstPercent: number;
	restPercent: number;
}

/**
 * The most a firm may deduct as working partners' remuneration on a year's book profit, by the scale in force for that
 * year: of the first part the higher of the least amount and its share, and a share of the rest. Book profit is taken
 * after interest to partners. Totals all working partners.
 */
export function partnerRemunerationLimitINR(bookProfitINR: number, rules: PartnerPayRules): number {
	if (bookProfitINR <= 0) return rules.leastINR;
	const first = Math.min(bookProfitINR, rules.firstPartINR);
	const rest = Math.max(0, bookProfitINR - rules.firstPartINR);
	return Math.round(Math.max(rules.leastINR, (first * rules.firstPercent) / 100) + (rest * rules.restPercent) / 100);
}

/** The partnership's year-end appropriation (CT7): interest, remuneration as agreed, then the rest in the ratio. */
export interface Appropriation {
	partners: { id: string; interestINR: number; remunerationINR: number; shareINR: number; toCurrentINR: number }[];
	remunerationLimitINR: number;
	remunerationDisallowedINR: number;
	interestDisallowedINR: number;
}

export function appropriate(
	profile: Pick<CompanyProfile, 'partners'>,
	profitBeforePartnersINR: number,
	rules: PartnerPayRules,
): Appropriation {
	const partners = profile.partners;
	const interest = partners.map((partner) =>
		twoDecimals((partner.capitalINR * partner.interestOnCapitalPercent) / 100),
	);
	const interestTotal = interest.reduce((sum, value) => sum + value, 0);
	const allowedInterest = partners.reduce(
		(sum, partner) =>
			sum + (partner.capitalINR * Math.min(partner.interestOnCapitalPercent, rules.interestCapPercent)) / 100,
		0,
	);
	const remuneration = partners.map((partner) => (partner.working ? partner.monthlyRemunerationINR * 12 : 0));
	const remunerationTotal = remuneration.reduce((sum, value) => sum + value, 0);
	const limit = partnerRemunerationLimitINR(profitBeforePartnersINR - allowedInterest, rules);
	const rest = twoDecimals(profitBeforePartnersINR - interestTotal - remunerationTotal);
	return {
		partners: partners.map((partner, index) => {
			const share = twoDecimals((rest * partner.profitSharePercent) / 100);
			// Both lists are `partners` mapped one for one.
			const interestINR = interest[index] as number;
			const remunerationINR = remuneration[index] as number;
			return {
				id: partner.id,
				interestINR,
				remunerationINR,
				shareINR: share,
				toCurrentINR: twoDecimals(interestINR + remunerationINR + share),
			};
		}),
		remunerationLimitINR: limit,
		remunerationDisallowedINR: Math.max(0, remunerationTotal - limit),
		interestDisallowedINR: twoDecimals(interestTotal - allowedInterest),
	};
}

/** The terms in force on a day: the newest version starting on or before it. */
export function termsOn(registration: Pick<GstRegistration, 'terms'>, day: string): GstRegistrationTerms | null {
	return (
		[...registration.terms].sort((a, b) => (a.from < b.from ? 1 : -1)).find((terms) => terms.from <= day) ?? null
	);
}

/** Switches that need another on first (J3). */
export const FEATURE_NEEDS: Readonly<Partial<Record<FeatureKey, readonly FeatureKey[]>>> = {
	stores: ['locations'],
	pf: ['payroll'],
	esi: ['payroll'],
	bonus: ['payroll'],
	gratuity: ['payroll'],
	lwf: ['payroll'],
	// Wallet brief W24: PayPal set-off needs PayPal, and business accounts to owe on invoices.
	paypal_set_off: ['paypal', 'business_accounts'],
	// What a business owes us needs its account with us.
	business_set_off: ['business_accounts'],
};

export type SwitchRefusal =
	{ key: FeatureKey; reason: 'in_use'; count: number } | { key: FeatureKey; reason: 'needs'; needs: FeatureKey };

/** Why a change to the switches is refused: off while records use it, or on without what it needs. */
export function switchRefusals(
	next: Partial<Record<FeatureKey, boolean>>,
	current: Partial<Record<FeatureKey, boolean>>,
	inUse: Partial<Record<FeatureKey, number>>,
): SwitchRefusal[] {
	const refusals: SwitchRefusal[] = [];
	for (const [key, on] of Object.entries(next) as [FeatureKey, boolean][]) {
		const count = inUse[key] ?? 0;
		if (!on && current[key] && count > 0) refusals.push({ key, reason: 'in_use', count });
		if (on)
			for (const need of FEATURE_NEEDS[key] ?? [])
				if (!(next[need] ?? current[need])) refusals.push({ key, reason: 'needs', needs: need });
	}
	return refusals;
}

/**
 * G2: a composition seller can't supply outside its own State (s.10(2)(c)), abroad included. True when a sale to this
 * place of supply (a State code, or `96` abroad) is one it can't make on that day.
 */
export function compositionRefuses(
	registration: Pick<GstRegistration, 'terms' | 'stateCode'>,
	day: string,
	placeOfSupply: string,
): boolean {
	return termsOn(registration, day)?.kind === 'composition' && placeOfSupply !== registration.stateCode;
}
