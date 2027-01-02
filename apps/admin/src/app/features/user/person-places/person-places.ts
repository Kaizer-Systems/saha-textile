import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { everyPlaceOf, placeIn } from '@saha-textile/core-domain/access';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { unreadOf } from '@core/state/opened-record';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { MadeFrom } from '@shared/util/made-from';

import type { SignedInGiver } from '@core/admin-users/giver';
import type { AdminUserLocationsUpdate, AdminUserLocationsWrite } from '@saha-textile/contracts';

/** How one location is marked on a person. Anything that is not one of the first two is no access. */
export type PlaceMark = 'work' | 'look' | 'none';
/** How far a person reaches: only the locations chosen, or every location to look at, or every location to work at. */
export type EveryPlaceAnswer = 'none' | 'look' | 'work';

/** What the page's Save sends of a person's locations, and how it tells the card that they were saved. */
export interface PlacesToSave {
	change: AdminUserLocationsUpdate;
	/** `updatedAt` is the copy the server made of them. */
	saved: (updatedAt: string | null) => Promise<void>;
}

/** A person's locations as this card holds them and as the server takes them. */
export interface PlacesDraft {
	worksAt: string[];
	looksAt: string[];
	homeLocationId: string | null;
	everyPlace: EveryPlaceAnswer;
}

const EMPTY: PlacesDraft = { worksAt: [], looksAt: [], homeLocationId: null, everyPlace: 'none' };
const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
	a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

/**
 * A person's locations (Users and Roles round 3, as decided 23 Dec 2026). Each location is "Works here" or "Can only
 * look"; anything else is no access. One choice says how far the person reaches: only the locations chosen, looks at
 * every location, or works at every location (an Administrator alone gives the last). Home is one of the Works here
 * locations. There is no "May switch" switch: what the server allows comes from these marks alone, and the header's
 * pill only chooses what the person is looking at.
 *
 * Setting locations is a grant. The card offers only what the giver may give, by the same rule the server applies
 * (core `placesRefusal`): Works here where the giver works, Can only look where the giver can look, and whatever the
 * person already has stays theirs. A location the giver cannot see is kept as it is and sent back untouched.
 *
 * With a `userId` the card reads that person's locations and hands the changed ones to the page (`toSave`), whose one
 * Save sends them with the rest of the person (Edit user). Without one it holds a draft for an invitation (Add user),
 * read through `draft()`.
 */
@Component({
	selector: 'app-person-places',
	imports: [ReadFailed, TranslocoModule],
	templateUrl: './person-places.html',
})
export class PersonPlaces {
	private readonly gateway = inject(LocationsGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	/** The person whose locations these are; empty for an invitation not sent yet. */
	readonly userId = input<string>('');
	readonly giver = input.required<SignedInGiver>();
	/** The person's first name for the note, when known. */
	readonly name = input<string>('');
	/** Why the page's Save was refused for the locations, in the reader's words; empty when it wasn't. */
	readonly refused = input<string>('');
	/** Told whenever the draft changes, so the page's summary follows. */
	readonly changed = output<PlacesDraft>();

	/** Locations can be read with "See Settings pages" and set with "Add locations and set where people work". */
	readonly canRead = computed(() => this.auth.permissions().includes('setting.index'));
	readonly canEdit = computed(() => this.canRead() && this.auth.permissions().includes('location.edit'));

	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.gateway.list()),
		enabled: this.canRead(),
	}));
	readonly saved = injectQuery(() => ({
		queryKey: LOCATION_KEYS.user(this.userId()),
		queryFn: () => firstValueFrom(this.gateway.adminUserLocations(this.userId())),
		enabled: this.canRead() && !!this.userId(),
	}));
	/** The locations, or the person's own marks, that couldn't be read. */
	readonly unread = computed(() => unreadOf(this.locations, this.saved));
	/** A person's marks are saved as a whole: none are put down before the ones they have are read. */
	readonly mayChange = computed(() => this.canEdit() && (!this.userId() || !!this.saved.data()));

	readonly worksAt = signal<string[]>([]);
	readonly looksAt = signal<string[]>([]);
	readonly homeLocationId = signal<string | null>(null);
	readonly everyPlace = signal<EveryPlaceAnswer>('none');
	/** The person's locations the marks were filled from: the save names that copy. */
	private readonly madeFrom = new MadeFrom<PlacesDraft>();

	/** The active locations the giver's list holds, in its order. */
	readonly active = computed(() => (this.locations.data() ?? []).filter((l) => l.active));
	/** What the person has on the server now (nothing, for an invitation). */
	readonly before = computed<PlacesDraft>(() => {
		const s = this.userId() ? this.saved.data() : null;
		if (!s) return EMPTY;
		return {
			worksAt: s.worksAt,
			looksAt: s.looksAt ?? [],
			homeLocationId: s.homeLocationId,
			everyPlace: everyPlaceOf(s),
		};
	});
	readonly draft = computed<PlacesDraft>(() => ({
		worksAt: this.worksAt(),
		// With "looks at every location" the look-only marks say nothing more, so none are kept.
		looksAt: this.everyPlace() === 'none' ? this.looksAt() : [],
		homeLocationId: this.homeLocationId(),
		everyPlace: this.everyPlace(),
	}));
	readonly dirty = computed(() => {
		const a = this.before();
		const b = this.draft();
		return (
			!sameIds(a.worksAt, b.worksAt) ||
			!sameIds(a.looksAt, b.looksAt) ||
			(a.homeLocationId ?? a.worksAt[0] ?? null) !== (b.homeLocationId ?? b.worksAt[0] ?? null) ||
			a.everyPlace !== b.everyPlace
		);
	});

	/** What this person will see and where they will work, in words. */
	readonly sees = computed(() => {
		const nameOf = (id: string) => this.active().find((l) => l.id === id)?.name ?? null;
		const works = this.worksAt()
			.map(nameOf)
			.filter((n): n is string => !!n)
			.join(', ');
		const looks = this.looksAt()
			.map(nameOf)
			.filter((n): n is string => !!n)
			.join(', ');
		const t = (key: string, params?: Record<string, string>) => this.transloco.translate(key, params);
		if (this.everyPlace() === 'work') return t('ur_loc_sees_work_every');
		if (this.everyPlace() === 'look')
			return works ? t('ur_loc_sees_look_every_works', { works }) : t('ur_loc_sees_look_every');
		if (!works && !looks) return t('ur_loc_sees_none');
		if (works && looks) return t('ur_loc_sees_works_and_looks', { works, looks });
		return works ? t('ur_loc_sees_works', { works }) : t('ur_loc_sees_looks', { looks });
	});

	constructor() {
		effect(() => {
			const b = this.before();
			const values = { ...b, homeLocationId: b.homeLocationId ?? b.worksAt[0] ?? null };
			const record = { id: this.userId(), updatedAt: this.saved.data()?.updatedAt };
			untracked(() => {
				// Read again with something marked and not saved: the marks stay, and the save names the copy they came from.
				if (!this.madeFrom.fillsWith(record, values, this.shown())) return;
				this.worksAt.set([...values.worksAt]);
				this.looksAt.set([...values.looksAt]);
				this.homeLocationId.set(values.homeLocationId);
				this.everyPlace.set(values.everyPlace);
			});
		});
		effect(() => this.changed.emit(this.draft()));
	}

	/** The marks as they stand, a look-only mark covered by "looks at every location" included. */
	private shown(): PlacesDraft {
		return {
			worksAt: this.worksAt(),
			looksAt: this.looksAt(),
			homeLocationId: this.homeLocationId(),
			everyPlace: this.everyPlace(),
		};
	}

	markOf(id: string): PlaceMark {
		if (this.worksAt().includes(id)) return 'work';
		return this.looksAt().includes(id) ? 'look' : 'none';
	}

	/** Looked at and never worked at: marked so, or covered by "looks at every location". */
	looksOnly(id: string): boolean {
		const mark = this.markOf(id);
		return mark === 'look' || (mark === 'none' && this.everyPlace() === 'look');
	}

	/**
	 * Whether the giver may give this mark at this location. What the person already has may always stay; a mark
	 * that takes access away is never held back (the server checks only what is added).
	 */
	mayMark(id: string, mark: PlaceMark): boolean {
		if (mark === 'none' || this.markOf(id) === mark) return true;
		const giver = this.giver();
		if (giver.administrator) return true;
		const b = this.before();
		if (mark === 'work') return b.worksAt.includes(id) || (!!giver.reach && placeIn(giver.reach.act, id));
		return b.worksAt.includes(id) || b.looksAt.includes(id) || (!!giver.reach && placeIn(giver.reach.see, id));
	}

	/** "Works at every location" is an Administrator's to give; "looks at every" needs seeing every location. */
	mayAnswer(answer: EveryPlaceAnswer): boolean {
		if (answer === 'none' || this.everyPlace() === answer) return true;
		const giver = this.giver();
		if (giver.administrator) return true;
		const had = this.before().everyPlace;
		if (answer === 'work') return had === 'work';
		return had !== 'none' || giver.reach?.see.every === true;
	}

	mark(id: string, mark: PlaceMark): void {
		if (!this.mayChange() || !this.mayMark(id, mark)) return;
		this.worksAt.update((list) => (mark === 'work' ? [...new Set([...list, id])] : list.filter((x) => x !== id)));
		this.looksAt.update((list) => (mark === 'look' ? [...new Set([...list, id])] : list.filter((x) => x !== id)));
		// Home is always a Works here location: it moves to the first one when its own stops being one.
		if (!this.worksAt().includes(this.homeLocationId() ?? '')) this.homeLocationId.set(this.worksAt()[0] ?? null);
	}

	answer(answer: EveryPlaceAnswer): void {
		if (this.mayChange() && this.mayAnswer(answer)) this.everyPlace.set(answer);
	}

	home(id: string): void {
		if (this.mayChange() && this.worksAt().includes(id)) this.homeLocationId.set(id);
	}

	/** The body the server takes. Never sends "may switch" or "may see all": the marks alone decide. */
	write(): AdminUserLocationsWrite {
		const d = this.draft();
		return {
			worksAt: d.worksAt,
			looksAt: d.looksAt,
			homeLocationId: d.homeLocationId,
			everyPlace: d.everyPlace,
		};
	}

	/** What the page's Save sends of an existing person's locations; null when nothing of them was changed. */
	toSave(): PlacesToSave | null {
		const id = this.userId();
		if (!this.canEdit() || !id || !this.dirty()) return null;
		const sent = this.shown();
		return {
			change: { ...this.write(), expectedUpdatedAt: this.madeFrom.expectedUpdatedAt },
			saved: async (updatedAt) => {
				this.madeFrom.saved({ id, updatedAt }, sent);
				await this.queryClient.invalidateQueries({ queryKey: ['locations'] });
			},
		};
	}
}
