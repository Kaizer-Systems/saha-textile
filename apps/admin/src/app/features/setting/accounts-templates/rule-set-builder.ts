import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { ACCOUNTS_TEMPLATE_KEYS, AccountsTemplatesGateway } from '@core/accounts/accounts-templates.gateway';
import { apiIssues, rupees, shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { DateBox } from '@shared/ui/date-box/date-box';
import { revealOpened } from '@shared/utils/reveal-opened';

import { templateWords } from './accounts-templates-page';
import { newKey } from './template-builder';

import type { BusinessKind, TaxRuleEntry, TaxRuleList, TaxRuleSetContent } from '@saha-textile/contracts';

const ROLE = /^[a-z][a-z0-9_]{1,59}$/;

/**
 * Settings › Accounts templates › a tax rule set (accounts templates plan AT5): its entries as the drawn table
 * (service, SAC, rate, expense role, the kinds it applies to, from, source with the CA review tag), the selected entry's
 * details as in the chart builder, Compare with vN, Save draft and Publish vN. Publishing checks that keys are unique,
 * dates make sense, kinds stay within the set's own and every expense role has a ledger in each kind's chart.
 */
@Component({
	selector: 'app-rule-set-builder',
	imports: [DateBox, PageWrapper, TranslocoModule, FormsModule, RouterLink],
	templateUrl: './rule-set-builder.html',
})
export class RuleSetBuilderPage {
	private readonly gateway = inject(AccountsTemplatesGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly code = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('code') ?? '')), {
		initialValue: '',
	});
	readonly canEdit = computed(() => this.auth.permissions().includes('accounts_template.edit'));
	/** A row's dates in words, "1 Apr 2025 – 31 Mar 2026" (browser check, 2 Dec). */
	readonly day = shortDate;
	readonly kinds: readonly BusinessKind[] = [
		'proprietorship',
		'partnership',
		'llp',
		'private_limited_opc',
		'private_limited',
	];

	readonly template = injectQuery(() => ({
		queryKey: ACCOUNTS_TEMPLATE_KEYS.one(this.code()),
		queryFn: () => firstValueFrom(this.gateway.get(this.code())),
		enabled: !!this.code(),
	}));
	readonly changes = injectQuery(() => ({
		queryKey: ACCOUNTS_TEMPLATE_KEYS.changes(this.code()),
		queryFn: () => firstValueFrom(this.gateway.changes(this.code())),
		enabled: !!this.code(),
	}));

	readonly content = signal<TaxRuleSetContent | null>(null);
	readonly validFrom = signal(todayInIndia());
	readonly source = signal('');
	readonly notes = signal('');
	/**
	 * The open entry, by its place in the list. Never by its key: a key may repeat with other dates (F-01: a rule's law
	 * dates each have an entry of their own), and a change to one period must leave the others as they are.
	 */
	readonly selected = signal<number | null>(null);
	readonly comparing = signal(false);
	readonly dirty = signal(false);
	readonly busy = signal(false);
	readonly problems = signal<string[]>([]);

	/** The newest version (Compare with it) and the one Publish makes. */
	readonly latest = computed(() => this.template.data()?.versions.length ?? 0);
	readonly nextVersion = computed(() => this.latest() + 1);
	readonly entry = computed(() => this.content()?.entries.find((_, at) => at === this.selected()));
	/** What the set lists (AT5-D1): the reverse-charge list as drawn, TDS sections (AT5b) or limits (AT5c). */
	readonly list = computed<TaxRuleList>(() => this.content()?.list ?? 'reverseCharge');
	/** The first column's and the code column's names for the list. */
	readonly nameKey = computed(
		() => ({ reverseCharge: 'rs_service', tds: 'rs_payment', limits: 'rs_what', dueDates: 'rs_what' })[this.list()],
	);
	readonly codeKey = computed(() => (this.list() === 'tds' ? 'rs_section' : 'rs_sac'));
	readonly pers: readonly NonNullable<TaxRuleEntry['limitPer']>[] = ['payment', 'month', 'year'];
	/** The keys of the newest version's entries, one for each entry: a key with two periods is there twice. */
	private readonly published = computed(() => {
		const versions = this.template.data()?.versions ?? [];
		const latest = versions[versions.length - 1]?.content;
		return latest?.kind === 'taxRules' ? latest.entries.map((row) => row.key) : [];
	});
	/**
	 * Whether the open entry is one the newest version does not have. A published entry keeps its key and is never removed
	 * (self-invoices keep the rule by key). New entries stand after the published ones, so of the entries with this key
	 * the first ones are the published ones, as many as the newest version has.
	 */
	readonly isNew = computed(() => {
		const key = this.entry()?.key;
		const above = (this.content()?.entries ?? []).slice(0, this.selected() ?? 0);
		const same = above.filter((row) => row.key === key).length;
		return same >= this.published().filter((each) => each === key).length;
	});

	constructor() {
		effect(() => {
			const template = this.template.data();
			if (!template) return;
			untracked(() => {
				const versions = template.versions;
				const start = template.draft?.content ?? versions[versions.length - 1]?.content ?? null;
				const open = this.place();
				this.content.set(start?.kind === 'taxRules' ? start : null);
				// A save made elsewhere may have moved the rows: the form stays open only on the entry it was on.
				if (this.place() !== open) this.selected.set(null);
				this.validFrom.set(template.draft?.validFrom ?? todayInIndia());
				this.source.set(template.draft?.source ?? '');
				this.notes.set(template.draft?.notes ?? '');
				this.dirty.set(false);
			});
		});
	}

	/** The open entry's key and first day: what tells it from the other periods of its key. */
	private place(): string {
		const entry = this.entry();
		return entry ? `${entry.key} ${entry.from}` : '';
	}

	/** "All" or the kinds an entry is for. */
	appliesTo(entry: TaxRuleEntry): string {
		if (entry.kinds === null) return this.transloco.translate('rs_all');
		return entry.kinds.map((kind) => this.transloco.translate(`co_kind_${kind}`)).join(', ');
	}

	private edit(change: (entries: TaxRuleEntry[]) => TaxRuleEntry[]): void {
		this.content.update((content) => (content ? { ...content, entries: change(content.entries) } : content));
		this.dirty.set(true);
	}

	/**
	 * A due-date rule in words: "day 20, 1 month after" or "30 days after the period ends", the States it covers, and the
	 * month an extension is for.
	 */
	dueText(entry: TaxRuleEntry): string {
		const due = entry.due as NonNullable<TaxRuleEntry['due']>;
		if (due.daysAfter != null)
			return this.transloco.translate(due.period ? 'rs_due_extension_days' : 'rs_due_rule_days', {
				days: due.daysAfter,
				period: due.period ?? '',
			});
		return this.transloco.translate(due.period ? 'rs_due_extension' : 'rs_due_rule', {
			day: due.day,
			months: due.monthsAfter,
			states: due.states.join(', ') || this.transloco.translate('rs_due_all_states'),
			period: due.period ?? '',
		});
	}

	addEntry(): void {
		const name = this.transloco.translate('rs_new_entry');
		const rows = this.content()?.entries ?? [];
		const key = newKey(name, new Set(rows.map((row) => row.key)));
		this.edit((entries) => [
			...entries,
			{
				key,
				name,
				code: '',
				ratePercent: 0,
				expenseRole: null,
				kinds: null,
				from: this.validFrom(),
				to: null,
				source: '',
				caReview: 'pending',
				limitINR: null,
				limitPer: null,
				// A due-date rule starts as monthly GSTR-1 for every State; the rest are picked in the form.
				due:
					this.content()?.list === 'dueDates'
						? { returnType: 'GSTR-1', scheme: 'monthly', day: 11, monthsAfter: 1, states: [], period: null }
						: null,
			},
		]);
		this.choose(rows.length);
	}

	/** A row picked or added: its editor opens below the whole table, in view with the cursor in it (ib-off). */
	choose(at: number): void {
		this.selected.set(at);
		revealOpened(document, 'rs_name');
	}

	/** One field of the open due-date rule changed. */
	patchDue(change: Partial<NonNullable<TaxRuleEntry['due']>>): void {
		this.patch({ due: { ...(this.entry()?.due as NonNullable<TaxRuleEntry['due']>), ...change } });
	}

	/** "19, 27 ,x" → the two-digit State codes in it. */
	statesOf(text: string): string[] {
		return text
			.split(',')
			.map((part) => part.trim())
			.filter((part) => /^\d{2}$/.test(part));
	}

	/** The open entry changed: that one alone, whatever other entries have its key. */
	patch(change: Partial<TaxRuleEntry>): void {
		this.edit((entries) => entries.map((row, at) => (at === this.selected() ? { ...row, ...change } : row)));
	}

	/** "₹30,000 a payment", "₹25,00,000", or a dash when the limit isn't set. */
	limitText(entry: TaxRuleEntry): string {
		if (entry.limitINR === null) return '—';
		const amount = rupees(entry.limitINR);
		return entry.limitPer ? `${amount} ${this.transloco.translate(`rs_per_${entry.limitPer}`)}` : amount;
	}

	/** A limit typed in rupees; an empty box clears it. */
	limit(value: number | string | null): void {
		this.patch({ limitINR: value === '' || value === null ? null : Math.max(0, Number(value)) });
	}

	/** An entry's expense roles as they are typed: the one it posts to, then the others that are asked about. */
	rolesText(entry: TaxRuleEntry): string {
		return [entry.expenseRole, ...(entry.alsoRoles ?? [])].filter(Boolean).join(', ');
	}

	/**
	 * The expense roles typed as keys ("freight_inward, courier_charges"): the first is the one a self-invoice posts to, and
	 * a bill's line on any of them is asked about. What isn't a key is left out; none clears them.
	 */
	role(text: string): void {
		const roles = [...new Set(text.split(',').map((part) => part.trim()))].filter((role) => ROLE.test(role));
		const [expenseRole = null, ...alsoRoles] = roles;
		this.patch({ expenseRole, alsoRoles: alsoRoles.length ? alsoRoles : undefined });
	}

	/** "All kinds", or each kind ticked on its own (starting from every kind when "All" is unticked). */
	allKinds(all: boolean): void {
		this.patch({ kinds: all ? null : [...this.kinds] });
	}

	toggleKind(kind: BusinessKind, on: boolean): void {
		const kinds = (this.entry()?.kinds ?? []).filter((each) => each !== kind);
		this.patch({
			kinds: on ? this.kinds.filter((each) => each === kind || kinds.includes(each)) : kinds,
		});
	}

	/** The open entry taken out: that one alone, whatever other entries have its key. */
	remove(): void {
		this.edit((entries) => entries.filter((_, at) => at !== this.selected()));
		this.selected.set(null);
	}

	private async refresh(): Promise<void> {
		await this.queryClient.invalidateQueries({ queryKey: ['accounts-templates'] });
	}

	private say(error: unknown): string[] {
		const t = (key: string) => this.transloco.translate(key);
		const codes = apiIssues(error).map((issue) => issue.message);
		return codes.length ? codes.map((code) => templateWords(code, t)) : [t('at_action_failed')];
	}

	async saveDraft(): Promise<void> {
		const template = this.template.data();
		const content = this.content();
		if (!template || !content) return;
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.gateway.saveDraft(template.code, {
					content,
					validFrom: this.validFrom(),
					source: this.source(),
					notes: this.notes(),
					expectedUpdatedAt: template.updatedAt,
				}),
			);
			this.problems.set([]);
			this.dirty.set(false);
			await this.refresh();
			this.notifier.showSuccess(this.transloco.translate('tb_saved'));
		} catch (error) {
			this.problems.set(this.say(error));
		} finally {
			this.busy.set(false);
		}
	}

	async publish(): Promise<void> {
		const template = this.template.data();
		if (!template || this.dirty()) return;
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.publish(template.code, template.updatedAt));
			this.problems.set([]);
			await this.refresh();
			this.notifier.showSuccess(
				this.transloco.translate('tb_published', { version: String(this.nextVersion()) }),
			);
		} catch (error) {
			this.problems.set(this.say(error));
		} finally {
			this.busy.set(false);
		}
	}
}
