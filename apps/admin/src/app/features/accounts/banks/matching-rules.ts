import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { BANK_KEYS, BanksGateway } from '@core/accounts/banks.gateway';
import { refusalCode } from '@core/accounts/books-refusal';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';

import { GATEWAY_NAMES, TOP_UP_GATEWAYS } from './gateway-names';
import { statementProblem } from './statement-import';

import type { MatchRule, MatchRuleSave, MatchRuleWrite, MatchThen, PaymentGatewayId } from '@saha-textile/contracts';

/** What a rule of words can do (BA10 Add rule). */
export const WORD_THENS: readonly MatchThen[] = ['bank_charge', 'interest', 'leave'];

/** What a save of this rule sends: it names the copy the page shows. */
const writeOf = (rule: MatchRule): MatchRuleSave => ({
	id: rule.id,
	when: rule.when,
	words: rule.words,
	onlyIn: rule.onlyIn,
	then: rule.then,
	gstPercent: rule.gstPercent,
	gateway: rule.gateway,
	on: rule.on,
	expectedUpdatedAt: rule.updatedAt,
});

/**
 * Brief 26 revision 8 (E5): the "Then" choices of a words rule: one "Suggest money paid to …" per gateway, written
 * `gateway_topup:<gateway>` in the chooser.
 */
export const THEN_CHOICES: readonly string[] = [...WORD_THENS, ...TOP_UP_GATEWAYS.map((g) => `gateway_topup:${g}`)];

/**
 * Matching rules (accounts brief BA10): how statement lines are matched to the books or turned into entries, in the
 * order they are tried. The app's own rules can be switched off and their words changed; rules of words can be added.
 * Anything no rule finds is left for a person.
 */
@Component({
	selector: 'app-matching-rules',
	imports: [PageWrapper, TranslocoModule, FormsModule, HasPermissionDirective, Select2, Select2OptionDirective],
	templateUrl: './matching-rules.html',
})
export class MatchingRulesPage {
	private readonly gateway = inject(BanksGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);

	readonly thens = THEN_CHOICES;
	readonly rules = injectQuery(() => ({
		queryKey: BANK_KEYS.rules,
		queryFn: () => firstValueFrom(this.gateway.rules()),
	}));
	/** The GST rate the law gives a bank's charges today, as the API reads it; the app's own bank-charge rule carries it. */
	readonly lawRate = computed(
		() => this.rules.data()?.find((rule) => rule.then === 'bank_charge')?.lawGstPercent ?? null,
	);
	/** The rule in the form above the table, when one is being added or changed. */
	readonly editing = signal<MatchRuleSave | null>(null);
	readonly wordsText = signal('');
	readonly busy = signal(false);

	whenText(rule: MatchRule): string {
		if (rule.when !== 'words') return this.transloco.translate(`bank_rule_when_${rule.when}`);
		const words = rule.words.map((w) => `"${w}"`).join(', ');
		return this.transloco.translate(rule.onlyIn ? 'bank_rule_when_words_in' : 'bank_rule_when_words', { words });
	}

	thenText(rule: Pick<MatchRule, 'then' | 'gstPercent' | 'gateway'>): string {
		const gateway = GATEWAY_NAMES[rule.gateway ?? ''] ?? '';
		const rate = rule.gstPercent ?? this.lawRate() ?? 0;
		return this.transloco.translate(`bank_rule_then_${rule.then}`, { rate, gateway });
	}

	/** Revision 8 (E5): a rule's "Then" as the chooser writes it, and a choice in words. */
	thenValue(rule: MatchRuleWrite): string {
		return rule.then === 'gateway_topup' ? `gateway_topup:${rule.gateway}` : rule.then;
	}

	choiceText(choice: string, rule: MatchRuleWrite): string {
		const [then, gateway = null] = choice.split(':');
		return this.thenText({
			then: then as MatchThen,
			gstPercent: rule.gstPercent,
			gateway: gateway as PaymentGatewayId | null,
		});
	}

	/** A gateway top-up is always money going out (E5), so choosing one clears "Only on money coming in". */
	setThen(choice: string): void {
		const [then, gateway = null] = choice.split(':');
		this.editing.update((rule) =>
			rule
				? {
						...rule,
						then: then as MatchThen,
						gateway: gateway as PaymentGatewayId | null,
						onlyIn: gateway ? false : rule.onlyIn,
					}
				: rule,
		);
	}

	resultText(rule: MatchRule): string {
		if (rule.when === 'amount_party') return this.transloco.translate('bank_rule_result_party');
		if (rule.when !== 'words')
			return this.transloco.translate(
				rule.then === 'match' ? 'bank_rule_result_sure' : 'bank_rule_result_unsure',
			);
		return this.transloco.translate(rule.then === 'leave' ? 'bank_rule_result_none' : 'bank_rule_result_rule');
	}

	add(): void {
		this.editing.set({
			id: null,
			when: 'words',
			words: [],
			onlyIn: false,
			then: 'bank_charge',
			gstPercent: null,
			gateway: null,
			on: true,
			expectedUpdatedAt: null,
		});
		this.wordsText.set('');
	}

	edit(rule: MatchRule): void {
		this.editing.set(writeOf(rule));
		this.wordsText.set(rule.words.join(', '));
	}

	set<K extends keyof MatchRuleWrite>(field: K, value: MatchRuleWrite[K]): void {
		this.editing.update((rule) => (rule ? { ...rule, [field]: value } : rule));
	}

	cancel(): void {
		this.editing.set(null);
	}

	async save(): Promise<void> {
		const rule = this.editing();
		if (!rule) return;
		const words = this.wordsText()
			.split(',')
			.map((w) => w.trim())
			.filter(Boolean);
		if (await this.saveRule({ ...rule, words, gstPercent: rule.then === 'bank_charge' ? rule.gstPercent : null }))
			this.editing.set(null);
	}

	toggle(rule: MatchRule): Promise<boolean> {
		return this.saveRule({ ...writeOf(rule), on: !rule.on });
	}

	private async saveRule(write: MatchRuleSave): Promise<boolean> {
		this.busy.set(true);
		try {
			const saved = await firstValueFrom(this.gateway.saveRule(write));
			// A rule switched on or off in the table while its form is open: the form goes on from it.
			this.editing.update((rule) =>
				rule && rule.id === saved.id ? { ...rule, on: saved.on, expectedUpdatedAt: saved.updatedAt } : rule,
			);
			this.notifier.showSuccess(this.transloco.translate('bank_rule_saved'));
			await this.queries.invalidateQueries({ queryKey: BANK_KEYS.rules });
			return true;
		} catch (error) {
			const problem = statementProblem(refusalCode(error));
			this.notifier.showError(this.transloco.translate(problem.key, problem.params));
			return false;
		} finally {
			this.busy.set(false);
		}
	}
}
