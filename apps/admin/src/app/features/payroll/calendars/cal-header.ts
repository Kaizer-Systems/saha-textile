import { Component, computed, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';
import { Select2, type Select2Data, type Select2UpdateEvent } from 'ng-select2-component';

import { PeriodPicker, type PeriodChoice } from '@shared/ui/period-picker/period-picker';
import { ToolChoice, ToolItemDirective, ToolRow, type ToolEntry } from '@shared/ui/tool-row/tool-row';

import type { Season } from './calendar-model';

/** The calendars' views (section 14). */
export const CAL_VIEWS = ['day', 'week', 'month', 'quarter', 'year', 'custom'] as const;
export type CalView = (typeof CAL_VIEWS)[number];

/** A person Find a person lists: their name, and their store and staff code muted beside it. */
export interface CalPerson {
	id: string;
	name: string;
	sub: string;
}

/**
 * The shared header of every calendar (section 14, K A; P01, P07): who (Locations as Insights chips, Team, Find a
 * person in the theme's select2), then the view (Day · Week · Month · Quarter · Year · Custom, Custom opening the
 * admin's period picker with two months), the dates (‹ Today ›) and the festival season. Both are tool rows (K2 A),
 * one line at every width: short of room, Team folds first, then the locations; the season, then the view becomes
 * one button showing the current choice.
 */
@Component({
	selector: 'app-cal-header',
	imports: [TranslocoModule, FormsModule, Select2, PeriodPicker, ToolRow, ToolItemDirective, ToolChoice],
	templateUrl: './cal-header.html',
})
export class CalHeader {
	readonly id = input('cal');
	readonly locations = input<readonly { id: string; name: string }[]>([]);
	/** The stores picked; none is all of them. */
	readonly picked = input<readonly string[]>([]);
	readonly teams = input<readonly string[]>([]);
	readonly team = input('');
	readonly people = input<readonly CalPerson[]>([]);
	readonly person = input('');
	readonly view = input<CalView>('month');
	readonly label = input('');
	/** On a phone `label` stands under the buttons; off where the calendar below names the days shown itself. */
	readonly labelBelow = input(true);
	readonly seasons = input<readonly Season[]>([]);
	/** The season picked: its id, or '' for every season. */
	readonly season = input('');
	readonly range = input<{ from: string; to: string } | null>(null);

	readonly pickedChange = output<string[]>();
	readonly teamChange = output<string>();
	readonly personChange = output<string>();
	readonly viewChange = output<CalView>();
	readonly move = output<-1 | 0 | 1>();
	readonly seasonChange = output<string>();
	readonly rangeChange = output<{ from: string; to: string }>();

	readonly views = CAL_VIEWS.filter((v) => v !== 'custom');
	/** A store manager with one store sees it alone, never "All". */
	readonly mayPick = computed(() => this.locations().length > 1);
	readonly isPicked = (id: string) => this.picked().includes(id);
	/** The person shows picked once they are in the list (select2 shows a value only among its choices). */
	readonly hasPerson = computed(() => this.people().some((p) => p.id === this.person()));
	readonly personData = computed<Select2Data>(() =>
		this.people().map((p) => ({ value: p.id, label: p.name, data: { sub: p.sub } })),
	);
	/** The Custom button keeps its name; the dates picked read beside the view. */
	readonly customWord = () => '';

	/** "All" clears the choice; a store is added or taken off; the last one taken off is all again. */
	pick(id: string): void {
		if (!id) return this.pickedChange.emit([]);
		const now = this.picked();
		this.pickedChange.emit(now.includes(id) ? now.filter((x) => x !== id) : [...now, id]);
	}

	pickPerson(event: Select2UpdateEvent): void {
		this.personChange.emit(event.value === null || event.value === undefined ? '' : String(event.value));
	}

	pickRange(choice: PeriodChoice): void {
		if (choice.from && choice.to) this.rangeChange.emit({ from: choice.from, to: choice.to });
		this.viewChange.emit('custom');
	}

	/* --------------------------------------------------- K2 A: what each part lists when it is folded into More */

	readonly placeEntries = computed<ToolEntry[]>(() => [
		...(this.mayPick()
			? [
					{
						id: `${this.id()}_more_all`,
						label: 'cal_all',
						active: !this.picked().length,
						run: () => this.pick(''),
					},
				]
			: []),
		...this.locations().map((l) => ({
			id: `${this.id()}_more_place_${l.id}`,
			text: l.name,
			active: this.isPicked(l.id) || !this.mayPick(),
			run: () => this.pick(l.id),
		})),
	]);
	readonly teamEntries = computed<ToolEntry[]>(() => [
		{
			id: `${this.id()}_more_team_all`,
			label: 'cal_everyone',
			active: !this.team(),
			run: () => this.teamChange.emit(''),
		},
		...this.teams().map((x) => ({
			id: `${this.id()}_more_team_${x}`,
			text: x,
			active: this.team() === x,
			run: () => this.teamChange.emit(x),
		})),
	]);
	readonly viewEntries = computed<ToolEntry[]>(() =>
		CAL_VIEWS.map((v) => ({
			id: `${this.id()}_more_view_${v}`,
			label: `cal_view_${v}`,
			active: this.view() === v,
			run: () => this.viewChange.emit(v),
		})),
	);
	readonly seasonEntries = computed<ToolEntry[]>(() => [
		{
			id: `${this.id()}_more_season_all`,
			label: 'cal_every_season',
			active: !this.season(),
			run: () => this.seasonChange.emit(''),
		},
		...this.seasons().map((s) => ({
			id: `${this.id()}_more_season_${s.id}`,
			text: s.name,
			active: this.season() === s.id,
			run: () => this.seasonChange.emit(s.id),
		})),
	]);
}
