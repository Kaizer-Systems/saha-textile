import { inject, provideAppInitializer } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { of } from 'rxjs';

import adminWords from '../../../admin/public/assets/i18n/en.json';
import { DateRulesGateway } from '../../../admin/src/app/core/date-rules/date-rules.gateway';
import { RangeBox } from '../../../admin/src/app/shared/ui/range-box/range-box';
import type { DateBoundsQuery, DateBoundsView } from '@saha-textile/contracts';

/** Friday 8 May 2026, 10:25 in India: a plan starts now or later, up to a year ahead. */
const ahead = ({ field }: DateBoundsQuery): DateBoundsView => {
	const isMoment = field.startsWith('coupon');
	return {
		field,
		meaning: 'plan',
		grain: isMoment ? 'moment' : 'day',
		first: { on: isMoment ? '2026-05-08T04:55:00.000Z' : '2026-05-08', why: 'before_now' },
		last: { on: isMoment ? '2027-05-08T18:29:59.999Z' : '2027-05-08', why: 'beyond_horizon' },
		shut: [],
		posts: [],
		opensOn: isMoment ? '2026-05-08T04:55:00.000Z' : '2026-05-08',
		asOf: '2026-05-08T04:55:00.000Z',
		today: '2026-05-08',
		horizonMonths: 12,
		staffBackDays: 7,
	};
};

/**
 * One box for a from and an until that belong together: the first click is the first day, the second the last. The days
 * outside each end's own limits are grey and say why.
 */
const meta = {
	title: 'Admin/Forms/Range Box',
	component: RangeBox,
	tags: ['autodocs'],
	parameters: { application: 'admin' },
	decorators: [
		applicationConfig({
			providers: [
				{ provide: DateRulesGateway, useValue: { bounds: (query: DateBoundsQuery) => of(ahead(query)) } },
				provideAppInitializer(() => {
					inject(TranslocoService).setTranslation(adminWords, 'en', { merge: true });
				}),
			],
		}),
	],
	args: { fromField: 'bundle.sellsFrom', toField: 'bundle.sellsUntil', boxId: 'window', label: 'Sells', noEnd: true },
} satisfies Meta<RangeBox>;

export default meta;
type Story = StoryObj<RangeBox>;

const open: Story['play'] = ({ canvasElement }) => canvasElement.querySelector<HTMLElement>('a')?.click();

/** Nothing picked yet: "No end" waits for the first day. */
export const Empty: Story = { play: open };

/** Days, with the cross that empties the box. */
export const Days: Story = { args: { from: '2027-01-08', to: '2027-01-14' } };

/** It runs until somebody ends it. */
export const NoEnd: Story = { args: { from: '2027-01-01' } };

/** Days with times: the time lists stand beside the box, or under it where it is narrow. */
export const WithTimes: Story = {
	args: {
		fromField: 'coupon.validFrom',
		toField: 'coupon.validUntil',
		boxId: 'valid',
		label: 'Valid',
		from: '2027-01-08T10:00',
		to: '2027-01-14T21:00',
	},
};

/** An end saved without a beginning shows and stays. */
export const OnlyAnEnd: Story = { args: { to: '2027-01-31', savedTo: '2027-01-31' } };

/** Days that can't be used say why under the box. */
export const Refused: Story = { args: { from: '2026-04-01', to: '2027-01-14' } };

/** Locked: the days are shown and nothing opens. */
export const Locked: Story = { args: { from: '2027-01-08', to: '2027-01-14', disabled: true } };
