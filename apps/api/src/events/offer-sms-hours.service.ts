import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	Optional,
} from '@nestjs/common';
import type {
	AuditFieldDiff,
	AuditLog,
	CountryHoliday,
	CountryTimeZones,
	OfferSmsHolidayList,
	OfferSmsHoursDraft,
	OfferSmsHoursPage,
	OfferSmsHoursPreview,
	OfferSmsHoursRow,
	OfferSmsHoursWrite,
	OfferSmsWhen,
	OfferSmsZoneWrite,
	OfferSmsZones,
	PromotionalSmsHoursRule,
	SmsSendingWindow,
} from '@saha-textile/contracts';
import {
	type AdminUserRepository,
	type AuditLogRepository,
	type CountryHolidaysRepository,
	type CountryTimeZonesRepository,
	type PromotionalSmsHoursRepository,
	type SmsHoursPlan,
	StaleRevisionError,
	type StoredSmsHours,
	type TransactionContext,
	type TransactionManagerPort,
	type TypedSmsHours,
	ZoneClocks,
	istDay,
	planSmsHours,
	promotionalHoursOn,
	sendingWindowsOn,
	smsDay,
	smsDaylightSaving,
	smsHolidayList,
	smsHoursLocked,
	smsHoursStart,
	smsNextStretch,
	smsZoneGroups,
} from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import { adminNames } from '../common/admin-names';
import { codedRefusal } from '../common/coded-refusal';
import { DateRulesService } from '../date-rules/date-rules.service';
import {
	ADMIN_USER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	COUNTRY_HOLIDAYS_REPOSITORY,
	COUNTRY_TIME_ZONES_REPOSITORY,
	PROMOTIONAL_SMS_HOURS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';

/** Why hours could not be saved, in words for a log or another client; the admin says it in its own. */
const WORDS: Record<SmsHoursPlan['problems'][number], string> = {
	administrator_only: 'Only the Administrator role changes a country whose hours are set by law',
	same_start: 'This country already has hours that start on that day',
	starts_in_past: 'A change starts today or later: past days stay as they were',
	ended_already: 'These hours have already ended',
	ends_before_start: 'The last day is before the first',
	season_overlap: 'Other hours with a last day already cover some of these days',
	default_no_end: 'The default has no last day: it ends when the next one starts',
	no_hours_left: 'Nothing is left of these hours inside the default',
	row_gone: 'Someone else changed these hours first',
};

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const clock = (minute: number) =>
	`${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** Hours as the Audit trail says them: "Mon Tue Wed Thu Fri 09:00-19:00, Sat 09:00-15:00". */
const hoursText = (windows: readonly SmsSendingWindow[]) =>
	windows
		.map(
			({ days, startMinute, endMinute }) =>
				`${days.map((day) => DAYS[day - 1]).join(' ')} ${clock(startMinute)}-${clock(endMinute)}`,
		)
		.join(', ');

/**
 * Settings › Offer SMS hours (brief "SMS countries and offer hours", approved 24 Dec 2026): the dated rows that decide
 * when an offer SMS may go to each country, the zones and the holidays they are read with, and new hours as a new row.
 * It reads and writes the same collections the send reads (`promotionalSmsHours`, `countryTimeZones`,
 * `countryHolidays`), so a change applies from the next batch in every copy. Every change goes to the Audit trail, in the
 * same transaction.
 */
@Injectable()
export class OfferSmsHoursService {
	constructor(
		@Inject(PROMOTIONAL_SMS_HOURS_REPOSITORY) private readonly hours: PromotionalSmsHoursRepository,
		@Inject(COUNTRY_TIME_ZONES_REPOSITORY) private readonly zones: CountryTimeZonesRepository,
		@Inject(COUNTRY_HOLIDAYS_REPOSITORY) private readonly holidays: CountryHolidaysRepository,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'limits'>,
		@Optional()
		@Inject(ADMIN_USER_REPOSITORY)
		private readonly admins: Pick<AdminUserRepository, 'findById'> | null = null,
		// Without it, as in a unit test built by hand, nobody is an Administrator.
		@Optional()
		@Inject(AccessService)
		private readonly access: Pick<AccessService, 'isAdministrator'> | null = null,
	) {}

	/** Every row, the ended ones too, and the holiday list of each country whose hours skip them. */
	async page(actor: string, now: Date = new Date()): Promise<OfferSmsHoursPage> {
		const today = istDay(now);
		const [stored, administrator] = await Promise.all([this.hours.stored(), this.isAdministrator(actor)]);
		const rules = stored.map((one) => one.rule);
		const countries = [...new Set(rules.flatMap((rule) => rule.country ?? []))];
		const skipping = [...new Set(rules.flatMap((rule) => (rule.noPublicHolidays && rule.country) || []))];
		const [zones, holidays, names] = await Promise.all([
			this.zones.zonesOf(countries),
			this.holidays.holidaysIn(skipping),
			adminNames(
				this.admins,
				stored.map((one) => one.addedBy),
			),
		]);
		const read = { today, rules, holidays, clocks: new ZoneClocks(), administrator, names };
		const zonesOf = new Map(zones.map((row) => [row.country, row.zones]));
		return {
			today,
			rows: stored.map((one) => this.row(one, zonesOf.get(one.rule.country ?? '') ?? [], read)),
			holidays: skipping.map((country) => this.holidayList(country, holidays, today)),
		};
	}

	private row(
		{ rule, addedAt, addedBy }: StoredSmsHours,
		timeZones: string[],
		read: {
			today: string;
			rules: PromotionalSmsHoursRule[];
			holidays: CountryHoliday[];
			clocks: ZoneClocks;
			administrator: boolean;
			names: Map<string, string>;
		},
	): OfferSmsHoursRow {
		const { today, rules, holidays, clocks } = read;
		const ended = rule.to !== null && rule.to < today;
		const state = ended ? 'ended' : rule.from > today ? 'later' : 'in_force';
		// What it sends on its first day from today; an ended row, on its last.
		const day = ended ? (rule.to as string) : rule.from > today ? rule.from : today;
		const groups = smsZoneGroups(timeZones, today, clocks);
		const [group] = groups;
		const place = { country: rule.country, timeZones };
		const free = new Set(holidays.flatMap((one) => (one.country === rule.country ? one.date : [])));
		const across =
			state === 'in_force' && groups.length > 1 ? smsNextStretch(place, today, rules, free, clocks) : null;
		return {
			rule,
			sending: sendingWindowsOn(rule, day, rules),
			state,
			canChange: read.administrator || !smsHoursLocked(rule.country, rules),
			acrossZones: across && {
				from: across.from.toISOString(),
				to: across.to.toISOString(),
				zones: groups.flatMap((one) => one.zones.slice(0, 1)),
			},
			zone:
				group && groups.length === 1
					? { name: group.zones[0] as string, offsetMinutes: group.offsetMinutes }
					: null,
			addedAt,
			addedByName: addedBy ? (read.names.get(addedBy) ?? null) : null,
		};
	}

	/** "When offer SMS go to a country": one country, one of its days, by the rule the send uses. */
	async when(country: string, day: string, now: Date = new Date()): Promise<OfferSmsWhen> {
		const [rules, holidays, zones] = await Promise.all([
			this.hours.list(),
			this.holidays.holidaysOf(country),
			this.zones.zonesOf([country]),
		]);
		const clocks = new ZoneClocks();
		const answer = smsDay({ country, timeZones: zones[0]?.zones ?? [] }, day, rules, holidays, clocks);
		return {
			country,
			day,
			...answer,
			zones: this.zonesFor(zones[0], day, clocks),
			holidays: answer.noPublicHolidays ? this.holidayList(country, holidays, istDay(now), day) : null,
		};
	}

	/** What hours would do as they are typed: what we would send, and why they could not be saved. Nothing is saved. */
	async preview(draft: OfferSmsHoursDraft, actor: string, now: Date = new Date()): Promise<OfferSmsHoursPreview> {
		const today = istDay(now);
		const [rules, administrator] = await Promise.all([this.hours.list(), this.isAdministrator(actor)]);
		const plan = await this.plan(draft, rules, administrator, now);
		const { country } = draft;
		const ends = plan.ends.find((one) => one.to !== null);
		const shown: OfferSmsHoursPreview = {
			sending: plan.rule.windows,
			problems: plan.problems,
			zones: null,
			holidays: null,
			dailyLimit: plan.rule.dailyLimit,
			ends: ends ? { key: ends.key, on: ends.to as string } : null,
			replaces: plan.removes !== null,
		};
		if (country === null) return shown;
		const [zones, holidays] = await Promise.all([this.zones.zonesOf([country]), this.holidays.holidaysOf(country)]);
		return {
			...shown,
			zones: this.zonesFor(zones[0], today, new ZoneClocks()),
			holidays: this.holidayList(country, holidays, today),
		};
	}

	/** What the hours do to the rows, their days judged by the date rules: whose request it is limits neither day. */
	private async plan(
		typed: TypedSmsHours,
		rules: PromotionalSmsHoursRule[],
		administrator: boolean,
		now: Date,
	): Promise<SmsHoursPlan> {
		const today = istDay(now);
		const from = { person: null, now, record: smsHoursStart(typed, rules, today) };
		return planSmsHours(typed, rules, today, administrator, {
			from: await this.dates.limits('smsHours.from', from),
			to: await this.dates.limits('smsHours.to', { person: null, now }),
		});
	}

	/** Saves new hours as a new dated row; the row before it ends the day before. */
	async add(write: OfferSmsHoursWrite, actor: string, now: Date = new Date()): Promise<OfferSmsHoursPage> {
		const administrator = await this.isAdministrator(actor);
		try {
			await this.transactions.withTransaction(async (context) => {
				const rules = await this.hours.list();
				const plan = await this.plan(write, rules, administrator, now);
				const [problem] = plan.problems;
				if (problem) throw this.refusal(problem);
				await this.hours.save(plan, actor, now.toISOString(), context);
				const before = promotionalHoursOn(write.country, plan.rule.from, rules);
				const { rule } = plan;
				const diffs: AuditFieldDiff[] = [
					{ field: 'country', after: write.country ?? 'default' },
					{
						field: 'hours',
						before: before && hoursText(sendingWindowsOn(before, rule.from, rules)),
						after: hoursText(rule.windows),
					},
					{ field: 'from', after: rule.from },
					{ field: 'to', after: rule.to },
					{
						field: 'noPublicHolidays',
						before: before && before.noPublicHolidays,
						after: rule.noPublicHolidays,
					},
				];
				await this.record(actor, 'offer_sms_hours.added', rule.key, now, context, diffs, {
					allowed: rule.allowed,
					ends: plan.ends,
					replaced: plan.removes,
					source: write.source,
				});
			});
		} catch (error) {
			if (error instanceof StaleRevisionError) throw this.refusal('row_gone');
			throw error;
		}
		return this.page(actor, now);
	}

	/** Sets the time zone of a country the standard table has none for (Kosovo). */
	async setZone({ country, zone }: OfferSmsZoneWrite, actor: string, now: Date = new Date()): Promise<OfferSmsZones> {
		const clocks = new ZoneClocks();
		if (!clocks.read(now, zone))
			throw new BadRequestException(codedRefusal('zone_unknown', 'No such time zone', 'zone'));
		await this.transactions.withTransaction(async (context) => {
			const [before] = await this.zones.zonesOf([country]);
			const row = { country, zones: [zone], source: 'Set on Settings › Offer SMS hours' };
			if (!(await this.zones.setAdded(row, now.toISOString(), context)))
				throw new ConflictException(
					codedRefusal('zone_from_table', 'This country’s zones come from the standard table', 'country'),
				);
			const diffs: AuditFieldDiff[] = [
				{ field: 'country', after: country },
				{ field: 'timeZone', before: before ? before.zones.join(', ') : null, after: zone },
			];
			await this.record(actor, 'offer_sms_hours.zone_set', country, now, context, diffs);
		});
		const [row] = await this.zones.zonesOf([country]);
		return this.zonesFor(row, istDay(now), clocks);
	}

	private async isAdministrator(actor: string): Promise<boolean> {
		return this.access ? this.access.isAdministrator(actor) : false;
	}

	private holidayList(
		country: string,
		holidays: CountryHoliday[],
		today: string,
		asked = today,
	): OfferSmsHolidayList {
		return smsHolidayList(
			country,
			holidays.filter((one) => one.country === country),
			today,
			asked,
		);
	}

	private zonesFor(row: CountryTimeZones | undefined, day: string, clocks: ZoneClocks): OfferSmsZones {
		const names = row?.zones ?? [];
		return {
			groups: smsZoneGroups(names, day, clocks),
			daylightSaving: smsDaylightSaving(names, day, clocks),
			setByHand: row?.origin !== 'tz',
		};
	}

	private refusal(problem: SmsHoursPlan['problems'][number]): Error {
		const body = codedRefusal(problem, WORDS[problem], 'hours');
		if (problem === 'administrator_only') return new ForbiddenException(body);
		return problem === 'row_gone' ? new ConflictException(body) : new BadRequestException(body);
	}

	private async record(
		actorUserId: string,
		action: string,
		entityId: string,
		now: Date,
		context: TransactionContext,
		diffs: AuditFieldDiff[],
		metadata: Record<string, unknown> = {},
	): Promise<void> {
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'offer_sms_hours',
			entityId,
			severity: 'info',
			retentionTier: 'financial_security',
			diffs,
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: now.toISOString(),
		};
		await this.audit.append(entry, context);
	}
}
