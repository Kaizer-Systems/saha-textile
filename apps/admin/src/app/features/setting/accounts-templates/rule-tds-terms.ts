import { Component, computed, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { ACCOUNTS_TEMPLATE_KEYS, AccountsTemplatesGateway } from '@core/accounts/accounts-templates.gateway';

import { PLAIN_TERMS, RULE_TEST_DAYS } from './rule-columns';

import type { DeductorClass, RuleTestDate, TaxRuleEntry, TdsTerms } from '@saha-textile/contracts';

/** The rule set the turnover limits stand in, as the TDS duty reads them. */
const LIMITS_SET = 'RS-LIMITS';
/** The rule set that says what each statement is called, by the law in force. */
const FORMS_SET = 'RS-TDS-FORMS';

/**
 * The terms of the open TDS entry (SA-05): who deducts and when, the turnover limits or the sections that decide it, the
 * statement, the TAN, when it is deducted, the rate without a PAN, and the day the law tests it on. Every choice is the
 * entry's own data; the builder keeps it with the draft.
 */
@Component({
	selector: 'app-rule-tds-terms',
	templateUrl: './rule-tds-terms.html',
	imports: [FormsModule, TranslocoModule],
})
export class RuleTdsTerms {
	private readonly gateway = inject(AccountsTemplatesGateway);
	private readonly transloco = inject(TranslocoService);

	readonly entry = input.required<TaxRuleEntry>();
	/** The set's entries: what "not liable under" can name. */
	readonly entries = input.required<readonly TaxRuleEntry[]>();
	readonly disabled = input(false);
	readonly changed = output<Partial<TaxRuleEntry>>();

	readonly terms = computed(() => this.entry().tds ?? PLAIN_TERMS);
	readonly classes: readonly DeductorClass[] = ['individual_huf', 'firm', 'company'];
	readonly tests: readonly TdsTerms['test']['test'][] = ['always', 'prev_year_turnover_above', 'not_liable_under'];
	readonly forms: readonly TdsTerms['form'][] = ['24Q', '26Q', '26QB', '26QC', '26QD', '27EQ'];
	readonly times: readonly TdsTerms['deductAt'][] = ['payment_or_credit', 'year_or_tenancy_end'];
	readonly days: readonly RuleTestDate[] = RULE_TEST_DAYS;
	private readonly limits = injectQuery(() => ({
		queryKey: ACCOUNTS_TEMPLATE_KEYS.one(LIMITS_SET),
		queryFn: () => firstValueFrom(this.gateway.get(LIMITS_SET)),
	}));
	private readonly formNames = injectQuery(() => ({
		queryKey: ACCOUNTS_TEMPLATE_KEYS.one(FORMS_SET),
		queryFn: () => firstValueFrom(this.gateway.get(FORMS_SET)),
	}));
	/** The newest version's limits that measure a turnover, each once: business, profession. */
	private readonly turnovers = computed(() => {
		const content = this.limits.data()?.versions.at(-1)?.content;
		const rows = content?.kind === 'taxRules' ? content.entries.filter((row) => row.code) : [];
		return new Map(rows.map((row) => [row.key, row]));
	});
	/** What the turnover box offers: every limit together, each alone, and the entry's own choice when it is another. */
	readonly limitChoices = computed(() => {
		const all = [...this.turnovers().keys()];
		const own = this.limitKeys();
		return [...new Set([own, all.join(','), ...all].filter(Boolean))].map((value) => ({
			value,
			words: value
				.split(',')
				.map((key) => this.limitName(key))
				.join(' · '),
		}));
	});
	readonly limitKeys = computed(() => {
		const { test } = this.terms();
		return test.test === 'prev_year_turnover_above' ? test.limits.join(',') : '';
	});
	/** The other sections of the set, each key once, for "not liable under". */
	readonly sections = computed(() => {
		const others = this.entries().filter(
			({ key, tds }) => key !== this.entry().key && (tds?.effect ?? 'deduct') === 'deduct',
		);
		return [...new Map(others.map((row) => [row.key, row])).values()];
	});
	readonly named = computed(() => {
		const { test } = this.terms();
		return test.test === 'not_liable_under' ? test.keys : [];
	});

	/**
	 * What the statement box calls a statement: its name by the law the entry stands under (the entry's last day, or its
	 * first while it is open), "140 · Payments other than salary"; the id itself where the rules name none.
	 */
	formName(form: TdsTerms['form']): string {
		const content = this.formNames.data()?.versions.at(-1)?.content;
		const { from, to } = this.entry();
		const day = to ?? from;
		const named =
			content?.kind === 'taxRules'
				? content.entries.find(
						(row) =>
							row.key === `form_${form.toLowerCase()}` && row.from <= day && (!row.to || row.to >= day),
					)
				: undefined;
		return named ? `${named.code} · ${named.name}` : form;
	}

	private limitName(key: string): string {
		const code = this.turnovers().get(key)?.code;
		return code ? this.transloco.translate(`rs_turnover_${code}`) : key;
	}

	set(change: Partial<TdsTerms>): void {
		this.changed.emit({ tds: { ...this.terms(), ...change } });
	}

	deducts(each: DeductorClass): boolean {
		return this.terms().deductors?.includes(each) ?? true;
	}

	/** The only class ticked stays ticked: an entry nobody deducts under is no entry. */
	last(each: DeductorClass): boolean {
		const { deductors } = this.terms();
		return deductors?.length === 1 && deductors[0] === each;
	}

	toggleClass(each: DeductorClass, on: boolean): void {
		const kept = this.classes.filter((one) => (one === each ? on : this.deducts(one)));
		// Every class ticked is kept as "every class", as the shipped entries are.
		this.set({ deductors: kept.length === this.classes.length ? null : kept });
	}

	/** When they deduct: a test that names limits or sections starts with every limit, or the first section, named. */
	setTest(test: TdsTerms['test']['test']): void {
		if (test === 'always') return this.set({ test: { test } });
		if (test === 'prev_year_turnover_above') {
			const limits = [...this.turnovers().keys()];
			return limits.length ? this.set({ test: { test, limits } }) : undefined;
		}
		const [first] = this.sections();
		if (first) this.set({ test: { test, keys: [first.key] } });
	}

	/** What the test box offers: one that could name nothing yet is left out, unless it is the entry's own. */
	offers(test: TdsTerms['test']['test']): boolean {
		if (test === 'always' || test === this.terms().test.test) return true;
		return test === 'not_liable_under' ? this.sections().length > 0 : this.turnovers().size > 0;
	}

	setLimits(value: string): void {
		this.set({ test: { test: 'prev_year_turnover_above', limits: value.split(',') } });
	}

	toggleSection(key: string, on: boolean): void {
		const keys = this.named().filter((each) => each !== key);
		this.set({ test: { test: 'not_liable_under', keys: on ? [...keys, key] : keys } });
	}

	/** The rate without a PAN; an empty box leaves it to the general no-PAN entry. */
	setNoPan(value: number | string | null): void {
		const typed = value === '' || value === null ? null : Math.min(100, Math.max(0, Number(value)));
		this.set({ noPanRatePercent: typed });
	}
}
