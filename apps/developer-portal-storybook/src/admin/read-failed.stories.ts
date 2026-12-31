import type { Meta, StoryObj } from '@storybook/angular';

import { ReadFailed } from '../../../admin/src/app/shared/ui/read-failed/read-failed';

const meta = {
	title: 'Admin/Feedback/Read Failed',
	component: ReadFailed,
	tags: ['autodocs'],
	parameters: {
		application: 'admin',
	},
} satisfies Meta<ReadFailed>;

export default meta;
type Story = StoryObj<ReadFailed>;

export const TryAgain: Story = {};

export const OrderRoutingInItsOwnWords: Story = {
	args: {
		words: 'routing_read_failed',
	},
};
