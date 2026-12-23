import { computed, inject, type Signal } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { apiIssues } from '@core/purchasing/purchasing-format';

/**
 * The place guard's refusals, each with its words: a change at a location the person can only look at (403), and a
 * new record that names no location (400). Any screen's refusal reader asks this first, and the admin's one toast
 * for a failed call asks it too (`ErrorService`), so no screen shows the server's English sentence for them.
 */
const PLACE_REFUSAL_WORDS: Readonly<Record<string, string>> = {
	location_out_of_scope: 'location_problem_location_out_of_scope',
	location_needed: 'location_problem_location_needed',
};

/** A figure of the whole company, refused to someone without every location: the same code, marked `every`. */
const EVERY_LOCATION_WORDS = 'location_problem_every_location_needed';

/** The word key of a failed call the place guard refused, by the code of its first issue; null for anything else. */
export function placeRefusalKey(error: unknown): string | null {
	const issue = apiIssues(error)[0];
	if (issue?.code === 'location_out_of_scope' && issue.params?.['every']) return EVERY_LOCATION_WORDS;
	return PLACE_REFUSAL_WORDS[issue?.code ?? ''] ?? null;
}

/** A location as the header pill's answer names it. */
export interface ReachLocation {
	id: string;
	name: string;
	shortCode: string;
}

/** The location, or the locations, a record belongs to (a split order or a transfer has several). */
export type RecordLocations = string | null | undefined | readonly (string | null | undefined)[];

/**
 * An order's own locations, for `appRecordAt` and `lookOnly`: where it ships from, and each line's own when the
 * order is split between locations. The same list the server's place guard judges an order by (core `placesOf`,
 * which no browser entry of core carries); the server decides, this only keeps a refusal from being offered.
 */
export function orderLocations(
	order:
		| { shipsFromLocationId?: string | null; lines: readonly { fromLocationId?: string | null }[] }
		| null
		| undefined,
): string[] {
	if (!order) return [];
	const places = order.shipsFromLocationId ? [order.shipsFromLocationId] : [];
	for (const line of order.lines)
		if (line.fromLocationId && !places.includes(line.fromLocationId)) places.push(line.fromLocationId);
	return places;
}

/** `act`: Works here at one of the record's locations. `actEvery`: at every one of them (cancelling a whole order). */
export type ReachNeed = 'act' | 'actEvery';

/**
 * Where the signed-in person works and where they can only look (Users and Roles round 3), for a screen to grey
 * what the server would refuse with `location_out_of_scope` and to ask for a location where the server would
 * answer `location_needed`.
 *
 * It keeps no rule of its own. The lists are the server's answer for the header pill (`GET /admin/me/location`,
 * open to every signed-in person and already read by the header): `choices` are the locations the person works at
 * (every active one for an Administrator or "works at every location"), `lookOnly` the ones they can only look at.
 * The pill's own choice never decides what may be done: a record is judged by its own locations.
 */
export interface SignedInReach {
	/** False until the pill's answer has come back. Nothing is greyed before it is known; the server still decides. */
	ready: Signal<boolean>;
	/** The locations the person works at: where a new record may be made. */
	worksAt: Signal<readonly ReachLocation[]>;
	/** The locations the person can only look at. */
	looksAt: Signal<readonly ReachLocation[]>;
	/** The pill's location; null on "All my locations". */
	current: Signal<ReachLocation | null>;
	/**
	 * The location a new record is made at when its form has not been asked yet: the pill's, when the person works
	 * there, else their only Works here location. Null when one must be picked (the pill on "All my locations" or on
	 * a look-only location, with two or more to choose from).
	 */
	startAt: Signal<string | null>;
	/** A form that makes a record at a location must ask which: the person works at two or more. */
	mustPick: Signal<boolean>;
	/**
	 * True when the person may look at the record and may not make this change: none of its locations (for
	 * `actEvery`, not every one) is a Works here location. A record with no location yet is changed by anyone who
	 * works somewhere, and an Administrator or someone who works at every location is never look-only, as the
	 * server's rule has it.
	 */
	lookOnly(at: RecordLocations, need?: ReachNeed): boolean;
	/** The name of a location of the person's, for words; an empty text when it is not one of theirs. */
	nameOf(id: string | null | undefined): string;
	/**
	 * True when the person may look at every location the company has open (they work or can look at each one, or
	 * hold "every location"): what a page of whole-company figures needs. True until the answer is known, so
	 * nothing is hidden before it; the server still decides.
	 */
	seesEvery: Signal<boolean>;
	/**
	 * Every location the company has open, for a record that belongs to all of them (a stock count of every
	 * location): with `lookOnly(…, 'actEvery')` it is greyed for anyone who does not work at each one.
	 */
	everyOpen: Signal<readonly string[]>;
}

export function injectLocationReach(): SignedInReach {
	const gateway = inject(LocationsGateway);
	const chip = injectQuery(() => ({
		queryKey: LOCATION_KEYS.chip,
		queryFn: () => firstValueFrom(gateway.chip()),
	}));
	const worksAt = computed<readonly ReachLocation[]>(() => chip.data()?.choices ?? []);
	const looksAt = computed<readonly ReachLocation[]>(() => chip.data()?.lookOnly ?? []);
	const works = computed(() => new Set(worksAt().map((l) => l.id)));
	const current = computed(() => chip.data()?.current ?? null);
	const startAt = computed(() => {
		const at = current();
		if (at && works().has(at.id)) return at.id;
		const only = worksAt();
		return only.length === 1 ? (only[0]?.id ?? null) : null;
	});
	const ready = computed(() => !!chip.data());
	return {
		ready,
		worksAt,
		looksAt,
		current,
		startAt,
		mustPick: computed(() => ready() && worksAt().length > 1),
		everyOpen: computed(() => {
			const data = chip.data();
			return data ? [...data.choices, ...(data.lookOnly ?? []), ...(data.elsewhere ?? [])].map((l) => l.id) : [];
		}),
		// `elsewhere` lists the open locations the person has no access to: none left means they see every one.
		seesEvery: computed(() => {
			const data = chip.data();
			return !data || data.maySeeAll === true || (data.elsewhere ?? []).length === 0;
		}),
		lookOnly(at, need = 'act') {
			if (!ready()) return false;
			const list = (Array.isArray(at) ? at : [at]) as readonly (string | null | undefined)[];
			const places = list.length ? list : [null];
			// An Administrator, or someone who works at every location, acts everywhere: also in a shop with no
			// location yet and on a record of a switched-off location, neither of which is among the pill's choices.
			const everywhere = chip.data()?.maySeeAll === true;
			const acts = (id: string | null | undefined) => everywhere || (id ? works().has(id) : works().size > 0);
			return need === 'actEvery' ? !places.every(acts) : !places.some(acts);
		},
		nameOf(id) {
			if (!id) return '';
			return [...worksAt(), ...looksAt()].find((l) => l.id === id)?.name ?? '';
		},
	};
}
