import { Component, computed, inject, signal, viewChildren } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { addDays } from '@saha-textile/core-domain/days';
import { injectMutation, injectQuery, injectQueryClient, keepPreviousData } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Option } from 'ng-select2-component';
import { lastValueFrom } from 'rxjs';

import { OFFER_SMS_HOURS_KEYS, OfferSmsHoursGateway } from '@core/offer-sms-hours/offer-sms-hours.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { DateBox } from '@shared/ui/date-box/date-box';
import { translatedOptions } from '@shared/ui/select/translated-options';

import {
	clock,
	countryName,
	dayWords,
	holidaysReach,
	hoursSentence,
	minuteOf,
	refusalKey,
	rowName,
	sendLines,
	zonesWords,
} from './hours-words';

import type {
	OfferSmsHoursDraft,
	OfferSmsHoursPage,
	OfferSmsHoursRow,
	OfferSmsHoursWrite,
	SmsHoursBasis,
	SmsSendingWindow,
} from '@saha-textile/contracts';

/** What a country's hours can rest on; the default is always the shop's own decision. */
const BASES: readonly SmsHoursBasis[] = [
	'law',
	'law_industry_code',
	'law_carrier_rule',
	'regulation',
	'regulation_carrier_rule',
	'industry_code',
	'carrier_rule',
	'best_practice',
];
/** The select's value for the default, which has no country code. */
export const DEFAULT_ROW = 'default';
const WEEK = [1, 2, 3, 4, 5, 6, 7] as const;
/** The full weekday names' keys (`day_mon` … `day_sun`), Monday first. */
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const MIDNIGHT = 24 * 60;

/** One weekday as it is typed: its stretches as the time boxes hold them ("09:00"); two leave a break between them. */
export interface TypedDay {
	day: number;
	on: boolean;
	spans: { from: string; to: string }[];
}

/** A row's hours as the time boxes show them. A time box has no 24:00: the end of the day is its 00:00. */
export function typedDays(windows: readonly SmsSendingWindow[]): TypedDay[] {
	return WEEK.map((day) => {
		const spans = windows
			.filter((window) => window.days.includes(day))
			.sort((a, b) => a.startMinute - b.startMinute)
			.map((window) => ({ from: clock(window.startMinute), to: clock(window.endMinute % MIDNIGHT) }));
		return { day, on: spans.length > 0, spans: spans.length ? spans : [{ from: '', to: '' }] };
	});
}

/** The typed days as the API reads them, days with the same stretch together; null while a stretch is not whole. */
export function typedWindows(days: readonly TypedDay[]): SmsSendingWindow[] | null {
	const windows = new Map<string, SmsSendingWindow>();
	for (const { day, on, spans } of days) {
		if (!on) continue;
		let after = -1;
		for (const span of spans) {
			const startMinute = minuteOf(span.from);
			const endMinute = minuteOf(span.to) || (span.to ? MIDNIGHT : null);
			if (startMinute === null || endMinute === null || startMinute <= after || endMinute <= startMinute)
				return null;
			after = endMinute;
			const key = `${startMinute}-${endMinute}`;
			const window = windows.get(key) ?? { days: [], startMinute, endMinute };
			window.days.push(day);
			windows.set(key, window);
		}
	}
	return [...windows.values()];
}

/**
 * Add hours for a country, or change one from a date (brief "SMS countries and offer hours", picture 2). Either way it
 * is a new dated row: the row before it ends the day before. What we would send is worked out by the API as it is entered.
 */
@Component({
	selector: 'app-offer-sms-hours-popup',
	templateUrl: './hours-popup.html',
	imports: [DateBox, Select2, TranslocoModule],
})
export class HoursPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(OfferSmsHoursGateway);
	private readonly queryClient = injectQueryClient();
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly t = (key: string, params?: Record<string, unknown>): string =>
		this.transloco.translate(key, params);

	/** Every row of the page, for the default in force on the day picked. */
	private readonly rows = signal<readonly OfferSmsHoursRow[]>([]);
	/** The shop's date, from the page. */
	private readonly today = signal('');
	/** The row being changed; null when hours are added for a country picked here. */
	readonly row = signal<OfferSmsHoursRow | null>(null);
	/** The country picked, or DEFAULT_ROW; '' until one is. */
	readonly country = signal('');
	readonly countryOptions = signal<Select2Option[]>([]);
	readonly basis = signal<SmsHoursBasis>('law');
	readonly from = signal('');
	readonly to = signal('');
	readonly days = signal<TypedDay[]>(typedDays([]));
	readonly noPublicHolidays = signal(false);
	readonly source = signal('');
	readonly link = signal('');
	readonly error = signal<string | null>(null);

	readonly weekday = WEEKDAYS;
	readonly forDefault = computed(() => this.country() === DEFAULT_ROW);
	readonly basisOptions = translatedOptions(() =>
		(this.forDefault() ? (['owner'] as const) : BASES).map((basis) => ({
			value: basis,
			key: `sms_hours_basis_${basis}`,
		})),
	);
	readonly name = computed(() => {
		const country = this.country();
		return this.forDefault()
			? this.t('sms_hours_default_row')
			: country && countryName(country, this.transloco.getActiveLang());
	});
	readonly title = computed(() => {
		const row = this.row();
		return row
			? this.t('sms_hours_change_title', {
					country: rowName(row.rule, this.transloco.getActiveLang(), this.t),
				})
			: this.t('sms_hours_add');
	});

	/**
	 * A country with hours of its own changes them from today on: what was in force stays as it was. The first hours of a
	 * country may be older than the shop. The API's own rule (`planSmsHours`), so the calendar offers what it takes.
	 */
	readonly fromLimits = computed(() => {
		const country = this.forDefault() ? null : this.country();
		const replaced = this.row()?.rule;
		const today = this.today();
		const own = this.rows().some(
			({ rule }) => rule.country === country && !(rule.key === replaced?.key && rule.from > today),
		);
		return own ? { first: [{ on: today, why: 'before_now' as const }] } : {};
	});
	private readonly dayBoxes = viewChildren(DateBox);

	/** The hours as entered, once they are whole and their days can be used. */
	readonly draft = computed<OfferSmsHoursDraft | null>(() => {
		const windows = typedWindows(this.days());
		if (!this.country() || !this.from() || !windows?.length || this.dayBoxes().some((box) => box.invalid()))
			return null;
		return {
			country: this.forDefault() ? null : this.country(),
			from: this.from(),
			to: this.to() || null,
			windows,
			noPublicHolidays: this.noPublicHolidays(),
			changes: this.row()?.rule.key ?? null,
		};
	});
	readonly timesWrong = computed(() => typedWindows(this.days()) === null);
	readonly linkWrong = computed(() => this.link().trim() !== '' && !/^https?:\/\/\S+$/.test(this.link().trim()));

	readonly previewQuery = injectQuery(() => ({
		queryKey: OFFER_SMS_HOURS_KEYS.preview(this.draft()),
		queryFn: () => lastValueFrom(this.gateway.preview(this.draft() as OfferSmsHoursDraft)),
		enabled: this.draft() !== null,
		placeholderData: keepPreviousData,
		retry: false,
	}));
	/** What the typed hours would do; nothing while they are not whole. */
	readonly preview = computed(() => (this.draft() ? (this.previewQuery.data() ?? null) : null));

	/** "Mon–Fri 09:00–19:00, Sat 09:00–15:00, not on public holidays", as the alert says it. */
	readonly sends = computed(() => {
		const sending = this.preview()?.sending ?? [];
		if (!sending.length) return '';
		const holidays = this.noPublicHolidays() ? `, ${this.t('sms_hours_not_on_holidays')}` : '';
		return `${hoursSentence(sending, this.t)}${holidays}`;
	});
	/**
	 * Every other row's hours are cut to the default in force on the first day they are used: the day picked, or today for
	 * a rule that took effect earlier (the API's own rule, `planSmsHours`). Nothing when no default is in force that day.
	 */
	private readonly insideNote = computed(() => {
		const day = this.from() > this.today() ? this.from() : this.today();
		const row = this.rows().find(
			({ rule }) => rule.country === null && rule.from <= day && (rule.to === null || rule.to >= day),
		);
		return row ? this.t('sms_hours_note_inside', { hours: sendLines(row.sending, this.t).join(', ') }) : '';
	});
	/** Why these are the hours, and what they do to the row before them. */
	readonly note = computed(() => {
		const preview = this.preview();
		if (!preview) return '';
		const sentences = [
			this.forDefault()
				? this.t('sms_hours_note_default')
				: this.row()?.rule.locked
					? this.t('sms_hours_note_locked')
					: this.insideNote(),
		];
		if (preview.dailyLimit !== null)
			sentences.push(this.t('sms_hours_limit_sentence', { limit: preview.dailyLimit }));
		if (preview.replaces) sentences.push(this.t('sms_hours_note_replaces'));
		if (preview.ends) sentences.push(this.t('sms_hours_note_ends', { date: dayWords(preview.ends.on) }));
		return sentences.filter(Boolean).join(' ');
	});
	readonly problems = computed(() => (this.preview()?.problems ?? []).map((one) => `sms_hours_problem_${one}`));
	readonly zones = computed(() => {
		const zones = this.preview()?.zones;
		return zones ? zonesWords(zones, this.t) : '';
	});
	readonly holidays = computed(() => {
		const list = this.preview()?.holidays;
		const country = this.name();
		if (!list) return this.t('sms_hours_holidays_box_plain', { country });
		return list.years.length
			? this.t('sms_hours_holidays_box', { country, reach: holidaysReach(list, this.t) })
			: this.t('sms_hours_holidays_box_none', { country });
	});

	private readonly saving = injectMutation(() => ({
		mutationFn: (write: OfferSmsHoursWrite) => lastValueFrom(this.gateway.add(write)),
		onSuccess: (page: OfferSmsHoursPage) => {
			this.queryClient.setQueryData(OFFER_SMS_HOURS_KEYS.page, page);
			void this.queryClient.invalidateQueries({ queryKey: ['offer-sms-hours', 'when'] });
			// Closed with its answer first: a success message dismisses every open pop-up.
			this.modal.close();
			this.notifier.showSuccess(this.t('saved'));
		},
		onError: (error: unknown) => this.error.set(refusalKey(error)),
	}));
	readonly busy = computed(() => this.saving.isPending());
	readonly ready = computed(
		() =>
			!this.busy() &&
			!this.linkWrong() &&
			this.source().trim() !== '' &&
			this.preview() !== null &&
			!this.previewQuery.isPlaceholderData() &&
			!this.problems().length,
	);

	/** Opens for a new country, or for a change of one row: its hours to start from, from tomorrow on. */
	start(page: OfferSmsHoursPage, countries: Select2Option[], row: OfferSmsHoursRow | null): void {
		this.rows.set(page.rows);
		this.today.set(page.today);
		this.row.set(row);
		if (!row) {
			this.countryOptions.set(countries);
			this.from.set(page.today);
			return;
		}
		const { rule } = row;
		const country = rule.country ?? DEFAULT_ROW;
		this.country.set(country);
		this.countryOptions.set([{ value: country, label: this.name() }]);
		this.basis.set(rule.basis ?? 'law');
		const tomorrow = addDays(page.today, 1);
		this.from.set(rule.from > tomorrow ? rule.from : tomorrow);
		// Only a season has a last day of its own; a year-round row ends when the next one starts.
		this.to.set((rule.season !== null && rule.to) || '');
		this.days.set(typedDays(rule.allowed ?? rule.windows));
		this.noPublicHolidays.set(rule.noPublicHolidays);
		this.source.set(rule.sourceTitle ?? rule.source);
		this.link.set(rule.sourceLink ?? '');
	}

	/** What one weekday sends, for its cell; '' for none. */
	sendOn(day: number): string {
		return (this.preview()?.sending ?? [])
			.filter((window) => window.days.includes(day))
			.map((window) => `${clock(window.startMinute)}–${clock(window.endMinute)}`)
			.join(', ');
	}

	toggle(day: number): void {
		this.setDay(day, (one) => ({ ...one, on: !one.on }));
	}

	setTime(day: number, index: number, side: 'from' | 'to', event: Event): void {
		const { value } = event.target as HTMLInputElement;
		this.setDay(day, (one) => ({
			...one,
			spans: one.spans.map((span, at) => (at === index ? { ...span, [side]: value } : span)),
		}));
	}

	/** A second stretch on a day leaves a break between the two; pressed again, the break is gone. */
	toggleBreak(day: number): void {
		this.setDay(day, (one) => ({
			...one,
			spans: one.spans.length > 1 ? one.spans.slice(0, 1) : [...one.spans, { from: '', to: '' }],
		}));
	}

	text(event: Event): string {
		return (event.target as HTMLInputElement).value;
	}

	save(): void {
		const draft = this.draft();
		if (!draft || !this.ready()) return;
		this.error.set(null);
		this.saving.mutate({
			...draft,
			basis: this.forDefault() ? 'owner' : this.basis(),
			source: this.source().trim(),
			link: this.link().trim() || null,
		});
	}

	private setDay(day: number, change: (one: TypedDay) => TypedDay): void {
		this.days.update((days) => days.map((one) => (one.day === day ? change(one) : one)));
	}
}
