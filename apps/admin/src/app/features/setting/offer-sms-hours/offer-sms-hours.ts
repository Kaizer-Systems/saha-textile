import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { countriesFor } from '@saha-textile/core-domain/countries';
import { injectMutation, injectQuery, injectQueryClient, keepPreviousData } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Option } from 'ng-select2-component';
import { lastValueFrom } from 'rxjs';

import { injectCountryList } from '@core/geo/geo.gateway';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { OFFER_SMS_HOURS_KEYS, OfferSmsHoursGateway } from '@core/offer-sms-hours/offer-sms-hours.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { PluralPipe } from '@shared/pipes/language.pipes';
import { flagOf } from '@shared/ui/postal-address-form/postal-address-form';

import { HoursPopup } from './hours-popup';
import {
	INDIA_OFFSET_MINUTES,
	acrossZonesWords,
	closedWords,
	countryName,
	dayWords,
	daysWords,
	groupName,
	holidaysReach,
	hoursSentence,
	inForce,
	momentWords,
	offsetWords,
	refusalKey,
	rowName,
	sendLines,
	stretchWords,
	widest,
	zoneId,
} from './hours-words';

import type { OfferSmsHoursRow, OfferSmsWhen, OfferSmsZoneWrite } from '@saha-textile/contracts';

/** The country the check starts on: the one with the most clocks among those with hours of their own. */
const FIRST_CHECKED = 'US';
/** India's row comes first, then the default, then the countries by name. */
const FIRST_ROW = 'IN';

/** One row as the table shows it. */
interface ShownRow {
	row: OfferSmsHoursRow;
	name: string;
	basis: string;
	/** What stands beside the basis: a zone, the hours on two clocks, a season's or the default's own words. */
	sub: string;
	allows: string;
	send: string[];
	days: string;
	from: string;
	to: string | null;
	source: string;
	sourceDate: string;
}

/**
 * Settings › Offer SMS hours (brief "SMS countries and offer hours", section 2, approved 24 Dec 2026).
 *
 * Built only from existing pieces (DEC-UI-REUSE): the Languages page's wrapper, Add button, theme table and row actions,
 * the rule set builder's box, the admin's select2 dropdown, the order pop-ups' dialog. The API works out every hour by
 * the rule the send itself uses; the page words it.
 */
@Component({
	selector: 'app-offer-sms-hours',
	templateUrl: './offer-sms-hours.html',
	imports: [AdminDatePipe, HasPermissionDirective, PageWrapper, PluralPipe, Select2, TranslocoModule],
})
export class OfferSmsHoursSettings {
	private readonly gateway = inject(OfferSmsHoursGateway);
	private readonly modals = inject(NgbModal);
	private readonly notifier = inject(NotificationService);
	private readonly queryClient = injectQueryClient();
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	/** Rebuilds the words when the admin's language has loaded. */
	private readonly loaded = toSignal(this.transloco.selectTranslation(), { initialValue: null });

	readonly pageQuery = injectQuery(() => ({
		queryKey: OFFER_SMS_HOURS_KEYS.page,
		queryFn: () => lastValueFrom(this.gateway.page()),
	}));
	private readonly countries = injectCountryList();

	readonly showEnded = signal(false);
	readonly checked = signal(FIRST_CHECKED);
	/** The day typed in the check; until one is, today. */
	private readonly typedDay = signal<string | null>(null);
	readonly day = computed(() => this.typedDay() ?? this.pageQuery.data()?.today ?? '');
	readonly whenQuery = injectQuery(() => ({
		queryKey: OFFER_SMS_HOURS_KEYS.when(this.checked(), this.day()),
		queryFn: () => lastValueFrom(this.gateway.when(this.checked(), this.day())),
		enabled: this.day() !== '',
		placeholderData: keepPreviousData,
	}));

	readonly historyTpl = viewChild<TemplateRef<unknown>>('historyDialog');
	readonly history = signal<{ name: string; country: string | null } | null>(null);

	private readonly zoneMutation = injectMutation(() => ({
		mutationFn: (write: OfferSmsZoneWrite) => lastValueFrom(this.gateway.setZone(write)),
		onSuccess: () => {
			void this.queryClient.invalidateQueries({ queryKey: ['offer-sms-hours'] });
			this.notifier.showSuccess(this.transloco.translate('saved'));
		},
		onError: (error: unknown) => this.notifier.showError(this.transloco.translate(refusalKey(error))),
	}));

	private readonly words = computed(() => {
		this.loaded();
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		return { t, lang: this.transloco.getActiveLang() };
	});

	/** India, the default, then every country by name; a country's own rows by date, a season after them. */
	private readonly sorted = computed<ShownRow[]>(() => {
		const { t, lang } = this.words();
		const place = ({ rule }: OfferSmsHoursRow) => (rule.country === FIRST_ROW ? 0 : rule.country === null ? 1 : 2);
		return (this.pageQuery.data()?.rows ?? [])
			.map((row): ShownRow => {
				const { rule } = row;
				return {
					row,
					name: rowName(rule, lang, t),
					basis: rule.country === null ? t('sms_hours_basis_owner') : this.basisWords(rule.basis),
					sub: this.subWords(row),
					allows: rule.allowed ? widest(rule.allowed) : '—',
					send: sendLines(row.sending, t),
					days: daysWords(row.sending, rule.noPublicHolidays, t),
					...inForce(row, t),
					source: rule.sourceTitle ?? rule.source,
					// Only a researched source is known to carry no date; one typed here is as it was typed.
					sourceDate: rule.sourceDate
						? dayWords(rule.sourceDate)
						: rule.sourceTitle
							? t('sms_hours_undated')
							: '',
				};
			})
			.sort(
				(a, b) =>
					place(a.row) - place(b.row) ||
					a.name.localeCompare(b.name, lang) ||
					a.row.rule.from.localeCompare(b.row.rule.from),
			);
	});
	readonly rows = computed(() => this.sorted().filter(({ row }) => row.state !== 'ended' || this.showEnded()));
	readonly ended = computed(() => this.sorted().filter(({ row }) => row.state === 'ended').length);
	readonly historyRows = computed(() => {
		const of = this.history();
		return of ? this.sorted().filter(({ row }) => row.rule.country === of.country) : [];
	});
	/** Countries with hours of their own today or later. */
	readonly own = computed(
		() => new Set(this.sorted().flatMap(({ row }) => (row.state === 'ended' ? [] : (row.rule.country ?? [])))).size,
	);
	readonly uncertain = computed(
		() => this.sorted().filter(({ row }) => row.rule.uncertain && row.state !== 'ended').length,
	);
	/** The default in force today: every country's hours are cut to it. */
	readonly defaultHours = computed(() => {
		const row = this.sorted().find((one) => one.row.rule.country === null && one.row.state === 'in_force');
		return row ? row.send.join(', ') : '';
	});
	/** Countries that skip public holidays and have no list for this or the next year. */
	readonly noHolidayList = computed(() => {
		const { lang } = this.words();
		const byYear = new Map<number, string[]>();
		for (const list of this.pageQuery.data()?.holidays ?? [])
			if (list.missingYear !== null)
				byYear.set(list.missingYear, [
					...(byYear.get(list.missingYear) ?? []),
					countryName(list.country, lang),
				]);
		return [...byYear]
			.sort(([a], [b]) => a - b)
			.map(([year, countries]) => ({ year, countries: countries.sort((a, b) => a.localeCompare(b)).join(', ') }));
	});

	/** Every country the shop offers, and the one being checked, by its name in the admin's language. */
	readonly countryOptions = computed<Select2Option[]>(() => {
		const { lang } = this.words();
		return countriesFor(this.countries(), [this.checked()])
			.map(({ code }) => ({ code, name: countryName(code, lang) }))
			.sort((a, b) => a.name.localeCompare(b.name, lang))
			.map(({ code, name }) => ({ value: code, label: `${flagOf(code)} ${name}` }));
	});
	/** Every zone of this browser's list, for a country the standard table has none for. */
	readonly zoneOptions: Select2Option[] = Intl.supportedValuesOf('timeZone').map((zone) => ({
		value: zone,
		label: zoneId(zone),
	}));
	readonly canEdit = computed(() => this.auth.permissions().includes('setting.edit'));
	/** The zone of a country that has none in the standard table, or '' while none is set; null: the table has it. */
	readonly zoneByHand = computed(() => {
		const zones = this.whenQuery.data()?.zones;
		return zones?.setByHand ? (zones.groups[0]?.zones[0] ?? '') : null;
	});

	/** The check's answer in words: the sentence above the zones, a line for each clock, India's, and the note below. */
	readonly answer = computed(() => {
		const when = this.whenQuery.data();
		if (!when) return null;
		const { t, lang } = this.words();
		const span = (offset: number) =>
			when.stretches.map((one) => stretchWords(one, offset, when.day, t)).join(', ') || t('sms_hours_none');
		return {
			lead: this.leadWords(when),
			zones: when.zones.groups.map((group) => ({
				name: groupName(group, lang),
				offset: offsetWords(group.offsetMinutes),
				hours: span(group.offsetMinutes),
			})),
			india: { offset: offsetWords(INDIA_OFFSET_MINUTES), hours: span(INDIA_OFFSET_MINUTES) },
			note: this.noteWords(when),
		};
	});

	setDay(event: Event): void {
		const { value } = event.target as HTMLInputElement;
		this.typedDay.set(/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) ? value : null);
	}

	setZone(zone: string): void {
		if (zone && zone !== this.zoneByHand()) this.zoneMutation.mutate({ country: this.checked(), zone });
	}

	/** New hours: for a country picked in the dialog, or a change of one row from a date. */
	openHours(row: OfferSmsHoursRow | null): void {
		const page = this.pageQuery.data();
		if (!page) return;
		const ref = this.modals.open(HoursPopup, { centered: true, size: 'lg', windowClass: 'theme-modal' });
		(ref.componentInstance as HoursPopup).start(page, this.countryOptions(), row);
	}

	openHistory(shown: ShownRow): void {
		const { country } = shown.row.rule;
		const { lang } = this.words();
		this.history.set({ country, name: country === null ? shown.name : countryName(country, lang) });
		this.modals.open(this.historyTpl(), { centered: true, size: 'lg', windowClass: 'theme-modal' });
	}

	private basisWords(basis: string | null): string {
		return basis ? this.words().t(`sms_hours_basis_${basis}`) : '';
	}

	private subWords(row: OfferSmsHoursRow): string {
		const { t, lang } = this.words();
		const { rule, zone } = row;
		const parts: string[] = [];
		if (rule.country === null) parts.push(t('sms_hours_default_sub'));
		// The country set by law is the shop's own: its one clock stands beside it.
		if (rule.locked && zone) parts.push(`${zoneId(zone.name)} · ${offsetWords(zone.offsetMinutes)}`);
		if (rule.season !== null) parts.push(t('sms_hours_season_sub'));
		if (row.acrossZones) parts.push(acrossZonesWords(row, lang, t));
		if (rule.dailyLimit !== null) parts.push(t('sms_hours_limit', { limit: rule.dailyLimit }));
		return parts.join(' · ');
	}

	private leadWords(when: OfferSmsWhen): string {
		const { t, lang } = this.words();
		const country = countryName(when.country, lang);
		const names = when.zones.groups.flatMap((group) => group.zones);
		if (!names.length) return t('sms_hours_lead_no_zone', { country });
		const hours = `${hoursSentence(when.sending, t)}${when.noPublicHolidays ? `, ${t('sms_hours_not_on_holidays')}` : ''}`;
		const sentences = [
			!when.sending.length
				? t('sms_hours_lead_no_hours', { country })
				: when.zones.groups.length > 1
					? t('sms_hours_lead_many', {
							country,
							hours,
							zones: names.length,
							clocks: when.zones.groups.length,
						})
					: t('sms_hours_lead_one', { country, hours }),
		];
		if (when.sending.length && !when.ownHours) sentences.push(t('sms_hours_lead_default'));
		if (when.dailyLimit !== null) sentences.push(t('sms_hours_limit_sentence', { limit: when.dailyLimit }));
		return sentences.join(' ');
	}

	private noteWords(when: OfferSmsWhen): string {
		const { t } = this.words();
		const sentences: string[] = [];
		if (when.closed) sentences.push(closedWords(when.closed, t));
		if (when.nextOpening)
			sentences.push(t('sms_hours_next_opening', { when: momentWords(when.nextOpening, INDIA_OFFSET_MINUTES) }));
		if (when.nextClosed) sentences.push(closedWords(when.nextClosed, t));
		if (when.zones.daylightSaving) sentences.push(t('sms_hours_note_saving'));
		if (when.holidays)
			sentences.push(
				when.holidays.years.length
					? t('sms_hours_note_holidays', { reach: holidaysReach(when.holidays, t) })
					: t('sms_hours_note_holidays_none'),
			);
		return sentences.join(' ');
	}
}
