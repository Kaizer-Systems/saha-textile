import { inject, provideAppInitializer } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { of, throwError } from 'rxjs';

import adminWords from '../../../admin/public/assets/i18n/en.json';
import { DateRulesGateway } from '../../../admin/src/app/core/date-rules/date-rules.gateway';
import { DateBox } from '../../../admin/src/app/shared/ui/date-box/date-box';
import { provideSearchThreshold } from '../../../admin/src/app/shared/ui/select/search-threshold';
import type { DateBoundsQuery, DateBoundsView } from '@saha-textile/contracts';

/** Friday 8 May 2026, 10:25 am in India: what the API answers, by its own clock. */
const now = {
	asOf: '2026-05-08T04:55:00.000Z',
	today: '2026-05-08',
	horizonMonths: 12,
	staffBackDays: 7,
	shut: [],
	posts: [],
};
/** An order of Monday 4 May: a parcel left on that day or later, and not after today. */
const shippedOn: DateBoundsView = {
	...now,
	field: 'order.shippedOn',
	meaning: 'event',
	grain: 'day',
	first: { on: '2026-05-04', why: 'before_event', event: 'order' },
	last: { on: '2026-05-08', why: 'after_today' },
	opensOn: '2026-05-08',
};
/** A sale starts from now on, within the planning horizon. */
const startsAt: DateBoundsView = {
	...now,
	field: 'saleEvent.startsAt',
	meaning: 'plan',
	grain: 'moment',
	first: { on: now.asOf, why: 'before_now', stillFrom: '2026-05-08T03:55:00.000Z' },
	last: { on: '2027-05-08T18:29:59.999Z', why: 'beyond_horizon' },
	opensOn: now.asOf,
};
/** The books began on 1 April 2025 and that year is closed since: an order is dated after it. */
const orderedOn: DateBoundsView = {
	...now,
	field: 'order.orderedOn',
	meaning: 'event',
	grain: 'day',
	first: { on: '2025-04-01', why: 'before_books' },
	last: { on: '2026-05-08', why: 'after_today' },
	shut: [{ from: '2025-04-01', to: '2026-03-31', why: 'year_closed' }],
	opensOn: '2026-05-08',
};
const views = new Map<string, DateBoundsView>([shippedOn, startsAt, orderedOn].map((view) => [view.field, view]));
/** This month is locked already, and staff may not go back further: no day is left for a voucher. */
const nothing: DateBoundsView = {
	...orderedOn,
	field: 'voucher.date',
	meaning: 'ourdoc',
	first: { on: '2026-05-01', why: 'past_role_limit' },
	shut: [{ from: '2026-05-01', to: '2026-05-31', why: 'month_locked' }],
};

const words = provideAppInitializer(() => {
	const transloco = inject(TranslocoService);
	transloco.setTranslation(adminWords, 'en', { merge: true });
});
const answering = (bounds: (query: DateBoundsQuery) => unknown) =>
	applicationConfig({
		providers: [{ provide: DateRulesGateway, useValue: { bounds } }, provideSearchThreshold(), words],
	});

/**
 * One date in a form: a day, a day and time, a month or a financial year.
 *
 * Nothing is typed. The field shows the day; a pick in the calendar sets it. Which days work comes from the API when the
 * calendar opens: the others are grey and say why when they are pointed at, tapped or read out.
 */
const meta = {
	title: 'Admin/Forms/Date Box',
	component: DateBox,
	tags: ['autodocs'],
	parameters: { application: 'admin' },
	decorators: [answering(({ field }) => of(views.get(field)))],
	args: { field: 'order.shippedOn', boxId: 'shipped_on', label: 'Shipped on' },
} satisfies Meta<DateBox>;

export default meta;
type Story = StoryObj<DateBox>;

/** A new entry's box: it starts on today by the API's clock. */
export const Day: Story = { args: { filled: true, required: true } };

/** A plan's start, in quarter hours of India time. The times are the theme's own dropdown. */
export const DayAndTime: Story = {
	args: { field: 'saleEvent.startsAt', boxId: 'starts_at', label: 'Start', filled: true },
};

/** Days in a closed year can't be chosen, and say so; the line of limits starts after them. */
export const ClosedYear: Story = {
	args: { field: 'order.orderedOn', boxId: 'ordered_on', label: 'Order date', filled: true },
};

/** A day the form holds that can't be used: refused under the box, and the form can't be sent. */
export const Refused: Story = { args: { value: '2026-05-02' } };

/** A saved day outside today's limits stays as long as nobody changes it. */
export const SavedEarlier: Story = { args: { value: '2026-04-02', saved: '2026-04-02' }, play: open };

/** No day works: the calendar says why and offers nothing. */
export const NothingWorks: Story = {
	args: { field: 'voucher.date', boxId: 'voucher_date', label: 'Date' },
	decorators: [answering(() => of(nothing))],
	play: open,
};

/** The limits could not be read: the box still works, and the day is checked when it is saved. */
export const LimitsNotRead: Story = {
	decorators: [answering(() => throwError(() => new Error('offline')))],
	play: open,
};

/** Locked: the day is shown and nothing opens. */
export const Disabled: Story = { args: { value: '2026-05-05', saved: '2026-05-05', disabled: true } };

/** The last box of a page: the calendar opens upwards where there is no room below. */
export const NearTheBottom: Story = {
	args: { value: '2026-05-05', saved: '2026-05-05' },
	parameters: { layout: 'fullscreen' },
	render: (args) => ({
		props: args,
		template: `<div class="d-flex align-items-end p-3" style="min-height: 100vh"><app-date-box class="w-100"
			[field]="field" [boxId]="boxId" [label]="label" [value]="value" [saved]="saved" /></div>`,
	}),
	play: open,
};

function open({ canvasElement }: { canvasElement: HTMLElement }): void {
	canvasElement.querySelector<HTMLElement>('[title="Open the calendar"]')?.click();
}
