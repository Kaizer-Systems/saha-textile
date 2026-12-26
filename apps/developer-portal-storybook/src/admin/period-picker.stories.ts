import { inject, provideAppInitializer } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';

import adminWords from '../../../admin/public/assets/i18n/en.json';
import { PeriodPicker } from '../../../admin/src/app/shared/ui/period-picker/period-picker';
import type { DateBoundsView } from '@saha-textile/contracts';

const words = applicationConfig({
	providers: [
		provideAppInitializer(() => {
			inject(TranslocoService).setTranslation(adminWords, 'en', { merge: true });
		}),
	],
});
/** Friday 8 May 2026: a rule or an offer starts today or later, up to a year ahead. */
const ahead: DateBoundsView = {
	field: 'saleEvent.startsAt',
	meaning: 'plan',
	grain: 'day',
	first: { on: '2026-05-08', why: 'before_now' },
	last: { on: '2027-05-08', why: 'beyond_horizon' },
	shut: [],
	posts: [],
	opensOn: '2026-05-08',
	asOf: '2026-05-08T04:55:00.000Z',
	today: '2026-05-08',
	horizonMonths: 12,
	staffBackDays: 7,
};

/**
 * The period choice on the admin home page's Revenue and Orders tiles.
 *
 * A small link under the figure opens the preset list. Custom keeps the menu open for a start
 * and an end day, and the tile hears nothing until both are picked.
 */
const meta = {
	title: 'Admin/Forms/Period Picker',
	component: PeriodPicker,
	tags: ['autodocs'],
	parameters: {
		application: 'admin',
	},
} satisfies Meta<PeriodPicker>;

export default meta;
type Story = StoryObj<PeriodPicker>;

/** How a tile first shows it, on the last 12 months. */
export const Default: Story = {};

/** A field as the pages draw it: a form box with its arrow at the end. */
const box = 'form-control d-flex align-items-center justify-content-between gap-2 text-nowrap';
const field = { choices: [], start: 'custom', anchorClass: box, future: true, limits: ahead } as const;
const open: Story['play'] = ({ canvasElement }) => canvasElement.querySelector<HTMLElement>('a')?.click();

/** In a form, for something that may run on: a rule, an offer, a banner. "No end" waits for the first day. */
export const MayHaveNoEnd: Story = { args: { ...field, noEnd: true }, decorators: [words], play: open };

/** The same, saved with no end: the closed field says it in words. */
export const NoEnd: Story = {
	args: { ...field, noEnd: true, range: { from: '2027-01-01', to: '' } },
	decorators: [words],
	play: open,
};
