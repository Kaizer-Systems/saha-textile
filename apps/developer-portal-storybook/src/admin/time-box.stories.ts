import type { Meta, StoryObj } from '@storybook/angular';

import { TimeBox } from '../../../admin/src/app/shared/ui/time-box/time-box';

/** A time of day in India, picked from the theme's own dropdown and never typed. */
const meta = {
	title: 'Admin/Forms/Time Box',
	component: TimeBox,
	tags: ['autodocs'],
	parameters: { application: 'admin' },
	args: { boxId: 'opens_at', label: 'From', value: '10:00' },
} satisfies Meta<TimeBox>;

export default meta;
type Story = StoryObj<TimeBox>;

/** A plan, such as opening hours: one list in steps of 15 minutes. */
export const QuarterHours: Story = {};

/** The end of a day that starts at 10 am: the list begins a step later. */
export const After: Story = { args: { boxId: 'closes_at', label: 'To', value: '19:30', after: '10:00' } };

/** A time that is on no quarter, typed before the list was there, stays in it. */
export const SavedEarlier: Story = { args: { value: '10:07' } };

/** A real minute is recorded, as in attendance: the hour and the minute beside each other. */
export const ToTheMinute: Story = { args: { boxId: 'came_in', label: 'In', value: '09:42', exact: true } };

/** Locked: the time is shown and nothing opens. */
export const Locked: Story = { args: { disabled: true } };
