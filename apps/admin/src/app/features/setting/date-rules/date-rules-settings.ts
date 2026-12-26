import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { isDateValue } from '@saha-textile/core-domain/date-rules';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { refusalWords } from '@core/accounts/books-refusal';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { dateText, dayMonthText } from '@core/date-rules/date-text';
import { ShortDateTimePipe } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { FormFields } from '@shared/ui/form-fields/form-fields';

import type { DateLawRow, DateLawRowKey, DateRulesView, DateRulesWrite } from '@saha-textile/contracts';

const KEY = ['date-rules', 'settings'] as const;

/** The numbers of the page, in the picture's order. The first five say how late an entry may be keyed. */
const LATE = ['delivery', 'money', 'stock', 'supplierBills', 'journals'] as const;
type Late = (typeof LATE)[number];
type Own =
	'horizonMonths' | 'claimBackDays' | 'staffBackDays' | 'attendanceStaffBackDays' | 'attendanceManagerBackDays';
/** Left empty, or holding the law's own number, these two follow the law's dated data. */
type LawOrOwn = 'youngestAge' | 'countRollDays';
type BoxKey = Late | Own | LawOrOwn;

export interface DateRuleBox {
	key: BoxKey;
	/** The words after the number: "days after", "months ahead". */
	unit: string;
	/** The limits the API keeps (contracts), checked here first so the box says what is wrong. */
	min: number;
	max: number;
	mayBeEmpty?: boolean;
	help?: boolean;
	/** The values its label and its help name. */
	params?: Record<string, string | number>;
}

/** The values a locked row's sentence names. Without them it is said in general words. */
const NAMED: Partial<Record<DateLawRowKey, readonly string[]>> = {
	books_start: ['day', 'eve'],
	einvoice_window: ['days'],
	working_age: ['age'],
	records_kept: ['months', 'from'],
};

/** The word key and the values of a locked row's sentence, its days written as every date is. */
export function lawSentence({ key, values }: DateLawRow): { key: string; params: Record<string, string> } {
	const known = (NAMED[key] ?? []).every((name) => values[name] !== undefined);
	const params = Object.entries(values).map(([name, value]) => {
		const text = String(value);
		return [name, isDateValue(text, 'day') ? dateText(text) : text];
	});
	return { key: `date_law_${key}${known ? '' : '_plain'}`, params: Object.fromEntries(params) };
}

/**
 * Settings › Date rules (Part 9, Q11 and Q12): the company's own numbers, and under them, locked, what the law and the
 * books fix. The law's values come from its dated data with the day they are in force on; no number of the law is kept
 * or typed here.
 */
@Component({
	selector: 'app-date-rules-settings',
	templateUrl: './date-rules-settings.html',
	imports: [
		FormFields,
		FormsModule,
		HasPermissionDirective,
		NumberDirective,
		PageWrapper,
		ShortDateTimePipe,
		TranslocoModule,
	],
})
export class DateRulesSettingsPage {
	private readonly gateway = inject(DateRulesGateway);
	private readonly auth = inject(AuthStore);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);

	readonly query = injectQuery(() => ({
		queryKey: KEY,
		queryFn: () => firstValueFrom(this.gateway.settings()),
	}));
	readonly canEdit = computed(() => this.auth.permissions().includes('setting.edit'));

	/** What stands in each box; filled from the server once, and again after each save. */
	readonly typed = signal<Record<BoxKey, string> | null>(null);
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);

	readonly boxes = computed<DateRuleBox[]>(() => {
		const view = this.query.data();
		if (!view) return [];
		const { law, yearEnd } = view;
		const late = LATE.map((key): DateRuleBox => ({ key, unit: 'date_set_days_after', min: 0, max: 365 }));
		return [
			...late,
			{ key: 'horizonMonths', unit: 'date_set_months_ahead', min: 1, max: 60, help: true },
			{ key: 'claimBackDays', unit: 'date_set_days_back', min: 1, max: 730, help: true },
			{ key: 'staffBackDays', unit: 'days_word', min: 0, max: 365, help: true },
			{ key: 'attendanceStaffBackDays', unit: 'days_word', min: 0, max: 365, help: true },
			{ key: 'attendanceManagerBackDays', unit: 'days_word', min: 0, max: 365 },
			{
				key: 'youngestAge',
				unit: 'date_set_years',
				min: law.youngestAge ?? 1,
				max: 99,
				mayBeEmpty: true,
				help: law.youngestAge !== null && law.adultAge !== null,
				params: { age: law.youngestAge ?? '', adult: law.adultAge ?? '' },
			},
			{
				key: 'countRollDays',
				unit: 'days_word',
				min: 0,
				max: 120,
				mayBeEmpty: true,
				help: !!law.countWindow,
				params: {
					yearEnd: dayMonthText(yearEnd),
					from: law.countWindow ? dayMonthText(law.countWindow.from) : '',
					to: law.countWindow ? dayMonthText(law.countWindow.to) : '',
				},
			},
		];
	});

	/** The boxes whose number is missing or out of its limits. */
	readonly invalid = computed(() => {
		const typed = this.typed();
		const boxes = this.boxes();
		if (!typed) return [];
		return boxes
			.filter(({ key, min, max, mayBeEmpty }) => {
				const text = typed[key];
				if (!text) return !mayBeEmpty;
				return Number(text) < min || Number(text) > max;
			})
			.map(({ key }) => key);
	});

	readonly rows = computed(() =>
		(this.query.data()?.rows ?? []).map((row) => ({
			...row,
			sentence: lawSentence(row),
			from: `date_law_from_${row.key}`,
			inForce: row.inForceOn && dateText(row.inForceOn),
		})),
	);

	constructor() {
		effect(() => {
			const view = this.query.data();
			if (view && !untracked(this.typed)) this.fill(view);
		});
	}

	type(key: BoxKey, text: string): void {
		this.typed.update((typed) => typed && { ...typed, [key]: text });
	}

	async save(): Promise<void> {
		const [typed, view] = [this.typed(), this.query.data()];
		if (!typed || !view || this.busy() || this.invalid().length) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			const next = await firstValueFrom(this.gateway.saveSettings(this.body(typed, view)));
			this.queryClient.setQueryData(KEY, next);
			this.fill(next);
			this.notifier.showSuccess(this.transloco.translate('settings_saved'));
		} catch (error) {
			const say = (key: string, params?: Record<string, string>): string => this.transloco.translate(key, params);
			const { key, params } = refusalWords(error, 'date_refused_', say, { failed: 'purchasing_action_failed' });
			this.error.set(say(key, params));
		} finally {
			this.busy.set(false);
		}
	}

	private body(typed: Record<BoxKey, string>, { settings, law }: DateRulesView): DateRulesWrite {
		/** Empty, or the law's own number: nothing of the company's is kept, so a change of the law is followed. */
		const own = (key: LawOrOwn) => (!typed[key] || Number(typed[key]) === law[key] ? null : Number(typed[key]));
		return {
			lateAfterDays: {
				delivery: Number(typed.delivery),
				money: Number(typed.money),
				stock: Number(typed.stock),
				supplierBills: Number(typed.supplierBills),
				journals: Number(typed.journals),
			},
			horizonMonths: Number(typed.horizonMonths),
			claimBackDays: Number(typed.claimBackDays),
			staffBackDays: Number(typed.staffBackDays),
			attendanceStaffBackDays: Number(typed.attendanceStaffBackDays),
			attendanceManagerBackDays: Number(typed.attendanceManagerBackDays),
			youngestAge: own('youngestAge'),
			countRollDays: own('countRollDays'),
			revision: settings.revision,
		};
	}

	private fill({ settings, countRollDays, law }: DateRulesView): void {
		const { lateAfterDays: late } = settings;
		this.typed.set({
			delivery: String(late.delivery),
			money: String(late.money),
			stock: String(late.stock),
			supplierBills: String(late.supplierBills),
			journals: String(late.journals),
			horizonMonths: String(settings.horizonMonths),
			claimBackDays: String(settings.claimBackDays),
			staffBackDays: String(settings.staffBackDays),
			attendanceStaffBackDays: String(settings.attendanceStaffBackDays),
			attendanceManagerBackDays: String(settings.attendanceManagerBackDays),
			youngestAge: String(settings.youngestAge ?? law.youngestAge ?? ''),
			countRollDays: String(countRollDays ?? law.countRollDays ?? ''),
		});
	}
}
