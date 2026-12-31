import type { Meta, StoryObj } from '@storybook/angular';

import { RecordMissing } from '../../../admin/src/app/shared/ui/record-missing/record-missing';

const meta = {
	title: 'Admin/Feedback/Record Missing',
	component: RecordMissing,
	tags: ['autodocs'],
	parameters: {
		application: 'admin',
	},
} satisfies Meta<RecordMissing>;

export default meta;
type Story = StoryObj<RecordMissing>;

export const NobodyHasIt: Story = {};

export const ARoleInItsOwnWords: Story = {
	args: {
		words: 'ur_role_missing',
	},
};
