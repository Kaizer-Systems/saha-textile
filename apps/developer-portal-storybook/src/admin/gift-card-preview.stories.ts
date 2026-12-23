import type { Meta, StoryObj } from '@storybook/angular';

import { GiftCardPreview } from '../../../admin/src/app/shared/ui/gift-card-preview/gift-card-preview';

/**
 * A gift card as it looks: the design's art with the words laid over it in the page, or the plain brand card with its
 * dotted borders when there is no art. "Show the safe zones" lays the template's guides over it (Add a design).
 */
const meta = {
	title: 'Admin/Gift Cards/Card Preview',
	component: GiftCardPreview,
	tags: ['autodocs'],
	parameters: {
		application: 'admin',
	},
	args: {
		amountINR: 5000,
		occasion: 'Durga Puja',
		recipient: 'Priya',
		from: 'Ananya',
		code: '•••• 7Q4R',
	},
} satisfies Meta<GiftCardPreview>;

export default meta;
type Story = StoryObj<GiftCardPreview>;

/** The plain brand card. */
export const Plain: Story = {};

/** With the template's guides, as Add a design shows them. */
export const SafeZones: Story = {
	args: { safeZones: true },
};
