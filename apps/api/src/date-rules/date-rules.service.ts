import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { DateBounds, DateBoundsQuery, DateBoundsView, DateFieldId, DateStamp } from '@saha-textile/contracts';
import {
	type AdminUserRepository,
	comparable,
	DATE_FIELDS,
	type DateField,
	type DateProblem,
	type DateRange,
	type DateRecordFacts,
	dateBounds,
	dateProblem,
	dateStamp,
	istDay,
	opensOn,
	placeIn,
	type PlaceReach,
	placeVerdict,
	rangeProblem,
} from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import { type AuthenticatedPrincipal, meets } from '../auth/session.guard';
import { adminNames } from '../common/admin-names';
import { ADMIN_USER_REPOSITORY } from '../infra/tokens';
import { placeRefused } from '../locations/location-reach.guard';
import { PlaceResolvers } from '../locations/place-resolvers';
import { DateFactsReader } from './date-facts';
import { ACCOUNTANT_RIGHT, datePersonOf, type DatePerson } from './date-person';
import { type DateAsked, type DateReader, DateRecords } from './date-records';
import { dateRefused } from './date-refusal';

/** What a write route says of a day it was sent. */
export interface DateCheck {
	/** `datePersonOf(principal)` of the request itself; null for a job or a webhook, which has nobody's rights. */
	person: DatePerson | null;
	/** The record's own days, from the same function its calendar reads (`records-<area>.ts`). */
	record?: DateRecordFacts;
	/** The day as saved: unchanged it always passes. Left out when a draft is posted, which is when its day is judged. */
	saved?: string | null;
	now?: Date;
	/** Where the day stands in the request; the field's own name when left out. */
	path?: string;
}

/** How many people are named as able to enter an older day, and how long a name may be there. */
const NAMED = 3;
const NAME_LENGTH = 36;

/**
 * The date rules at the API: the limits a calendar shows and the check a write makes, both from core's `dateBounds` with
 * facts read at that moment. Keeps nothing between requests.
 */
@Injectable()
export class DateRulesService {
	constructor(
		private readonly facts: DateFactsReader,
		private readonly records: DateRecords,
		private readonly places: PlaceResolvers,
		@Inject(AccessService) private readonly access: Pick<AccessService, 'holdersOf'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
	) {}

	/** What may be chosen for a field of a record right now: read when its calendar opens. */
	async bounds(
		query: DateBoundsQuery,
		principal: AuthenticatedPrincipal,
		reach: PlaceReach,
		now = new Date(),
	): Promise<DateBoundsView> {
		const { field: id, ...asked } = query;
		const reader = this.records.of(id);
		if (!meets([...reader.ask], principal.permissions)) throw new ForbiddenException('Insufficient permissions');
		await this.mayLook(reader, asked, reach);
		const record = await reader.read(asked);
		if (!record) throw new NotFoundException('That record does not exist');
		const field = DATE_FIELDS[id];
		const facts = await this.facts.read(field, datePersonOf(principal), now);
		const bounds = dateBounds(field, facts, record);
		const today = istDay(now);
		return {
			...bounds,
			field: id,
			asOf: facts.now,
			today,
			horizonMonths: facts.settings.horizonMonths,
			staffBackDays: facts.settings.staffBackDays,
			opensOn: opensOn(field, bounds, today, facts.yearStartMonth),
		};
	}

	/** The limits of a day that belongs to no record and that nobody's rights shorten: what the shop offers its buyers. */
	async limits(id: DateFieldId, now: Date): Promise<DateBounds> {
		const field: DateField = DATE_FIELDS[id];
		return dateBounds(field, await this.facts.read(field, null, now));
	}

	/**
	 * Refuses a day that may not be saved, in the words of its field; every write route that takes the day calls it.
	 * Answers the stamp of a day newly keyed, for the route's own audit row (`stamped`); null for an unchanged day and
	 * for a plan, a period or a fact.
	 */
	async check(id: DateFieldId, value: string, how: DateCheck): Promise<DateStamp | null> {
		const now = how.now ?? new Date();
		const problem = await this.problem(id, value, { ...how, now });
		if (problem) throw await this.refused(id, problem, now, how.path);
		const field: DateField = DATE_FIELDS[id];
		const same = !!how.saved && comparable(value, field.grain) === comparable(how.saved, field.grain);
		return same ? null : dateStamp(field, value, istDay(now));
	}

	/**
	 * What is wrong with a day, without refusing it: for news that is kept as it came, such as a courier's own message,
	 * and listed for a person to look at. A person's own entry goes through `check`.
	 */
	async problem(id: DateFieldId, value: string, how: DateCheck): Promise<DateProblem | null> {
		return dateProblem(value, await this.limits(id, how), how.saved);
	}

	/** The limits a check goes by, for a screen whose own calendar draws them (attendance): read them with the days. */
	async limits(id: DateFieldId, how: Pick<DateCheck, 'person' | 'record' | 'now'>): Promise<DateBounds> {
		const field: DateField = DATE_FIELDS[id];
		return dateBounds(field, await this.facts.read(field, how.person, how.now ?? new Date()), how.record);
	}

	/** Both ends of a from and until at once, and their order. An end left open is null. */
	async checkRange(
		ids: { from: DateFieldId; to: DateFieldId },
		range: DateRange,
		how: Omit<DateCheck, 'saved' | 'path'> & {
			saved?: Partial<DateRange>;
			maxMonths?: number;
			paths?: Partial<Record<keyof DateRange, string>>;
		},
	): Promise<void> {
		// Nothing of it is new: not even the order of two ends saved long ago is judged again.
		if ((['from', 'to'] as const).every((end) => range[end] === (how.saved?.[end] ?? null))) return;
		const now = how.now ?? new Date();
		const limits = (id: DateFieldId) => this.limits(id, { ...how, now });
		const found = rangeProblem(range, { from: await limits(ids.from), to: await limits(ids.to) }, how);
		if (found) throw await this.refused(ids[found.end], found.problem, now, how.paths?.[found.end]);
	}

	private async refused(id: DateFieldId, problem: DateProblem, now: Date, path?: string) {
		return dateRefused(id, problem, {
			path: path ?? id.slice(id.indexOf('.') + 1),
			today: istDay(now),
			ask: problem.why === 'past_role_limit' ? await this.whoMay(id) : undefined,
		});
	}

	/** Who may enter an older day: the people who hold this step's right and post by hand too. Undefined: nobody named. */
	private async whoMay(id: DateFieldId): Promise<string | undefined> {
		const posting = new Set((await this.access.holdersOf(ACCOUNTANT_RIGHT)).map(({ userId }) => userId));
		const both = (await this.access.holdersOf(this.records.of(id).enter)).filter(({ userId }) =>
			posting.has(userId),
		);
		const names = await adminNames(
			this.admins,
			both.map(({ userId }) => userId),
		);
		return (
			[...names.values()]
				.sort((a, b) => a.localeCompare(b))
				.slice(0, NAMED)
				.map((name) => name.slice(0, NAME_LENGTH))
				.join(', ') || undefined
		);
	}

	/** The place rule, as the guard applies it to a record's own route: elsewhere, the record doesn't exist. */
	private async mayLook(reader: DateReader, asked: DateAsked, reach: PlaceReach): Promise<void> {
		if (reach.see.every) return;
		if (asked.location && !placeIn(reach.see, asked.location)) throw placeRefused();
		if (!reader.place || !asked.record) return;
		const resolver = this.places.of(reader.place);
		const at = await resolver.locate(asked.record, {});
		if (!at || placeVerdict(reach, at, 'see') === 'none') throw new NotFoundException(resolver.missing());
	}
}
