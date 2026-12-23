import type { Meta, StoryObj } from '@storybook/angular';

import { SeasonPicker } from '../../../admin/src/app/shared/ui/season-picker/season-picker';

/**
 * "First in the shop" on a gift card occasion (Products › Gift card › Add an occasion).
 *
 * The link opens the range calendar: pick the first and the last day, then Every year keeps the same dates each year;
 * off, only that year's. Clear removes the window, so the occasion shows all year; Done keeps a whole window.
 */
const meta = {
	title: 'Admin/Forms/Season Picker',
	component: SeasonPicker,
	tags: ['autodocs'],
	parameters: {
		application: 'admin',
	},
} satisfies Meta<SeasonPicker>;

export default meta;
type Story = StoryObj<SeasonPicker>;

/** No window yet: the link asks for the dates. */
export const Empty: Story = {};

/** Durga Puja's window, every year. */
export const EveryYear: Story = {
	args: { value: { from: '2026-09-15', to: '2026-10-25', everyYear: true } },
};
