import { inject, provideAppInitializer } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';

import { InsMenu, type InsMenuItem } from '../../../admin/src/app/shared/ui/ins-menu/ins-menu';
import adminWords from '../../../admin/public/assets/i18n/en.json';

/** The menu on a slice of "What sells, by kind", as the Insights card builds it. */
const onMark: InsMenuItem[] = [
	{ key: 'filter', icon: 'ri-filter-3-line', label: 'ins_menu_filter' },
	{ key: 'leave_out', icon: 'ri-indeterminate-circle-line', label: 'ins_menu_leave_out' },
	{ key: 'split', icon: 'ri-git-branch-line', label: 'ins_menu_split' },
	{ key: 'compare', icon: 'ri-arrow-left-right-line', label: 'ins_menu_compare' },
	{ key: 'shape_donut', icon: 'ri-pie-chart-line', label: 'ins_shape_donut', disabled: true },
	{ key: 'shape_rose', icon: 'ri-pie-chart-line', label: 'ins_shape_rose' },
	{ key: 'shape_bar', icon: 'ri-pie-chart-line', label: 'ins_shape_bar' },
	{ key: 'shape_treemap', icon: 'ri-pie-chart-line', label: 'ins_shape_treemap' },
	{ key: 'table', icon: 'ri-table-line', label: 'ins_menu_table' },
	'divider',
	{ key: 'board', icon: 'ri-add-line', label: 'ins_menu_add_board' },
	{ key: 'copy', icon: 'ri-file-copy-line', label: 'ins_menu_copy', keys: 'Ctrl C' },
	{ key: 'picture', icon: 'ri-image-line', label: 'ins_menu_picture' },
	{ key: 'explain', icon: 'ri-question-line', label: 'ins_menu_explain' },
];

/** The ⋯ menu of a card on a board. */
const onBoardCard: InsMenuItem[] = [
	{ key: 'remove', icon: 'ri-delete-bin-line', label: 'ins_menu_remove' },
	{ key: 'shape_donut', icon: 'ri-pie-chart-line', label: 'ins_shape_donut' },
	{ key: 'shape_rose', icon: 'ri-pie-chart-line', label: 'ins_shape_rose' },
	{ key: 'shape_bar', icon: 'ri-pie-chart-line', label: 'ins_shape_bar', disabled: true },
	{ key: 'shape_treemap', icon: 'ri-pie-chart-line', label: 'ins_shape_treemap' },
	{ key: 'picture', icon: 'ri-image-line', label: 'ins_menu_picture' },
];

/** The story stage. A transformed box holds the menu's fixed position inside it, so each story stays in its frame. */
const stage = { width: 720, height: 520 };

/**
 * The Business Insights right-click menu (`app-ins-menu`), opened on any chart mark by a right-click,
 * the menu key, Shift+F10 or a held press. It opens where the pointer was and stays 8 px inside the
 * window, so a menu near the right or bottom edge opens back towards the pointer. ↑ ↓ move between
 * lines, Enter chooses, and Escape or a click outside closes it. It shares the look of the Media
 * page's menu under the `ins-` prefix.
 */
const meta = {
	title: 'Admin/Insights/Right-click Menu',
	component: InsMenu,
	tags: ['autodocs'],
	decorators: [
		applicationConfig({
			// The menu's lines are the admin's own words.
			providers: [
				provideAppInitializer(() => {
					inject(TranslocoService).setTranslation(adminWords, 'en', { merge: true });
				}),
			],
		}),
	],
	parameters: {
		application: 'admin',
		layout: 'fullscreen',
	},
	args: {
		items: onMark,
		title: 'Banarasi · ₹4,18,200',
		at: { x: 120, y: 40 },
		view: stage,
	},
	render: (args) => ({
		props: args,
		template: `
			<section
				class="storybookComponentStage"
				style="position: relative; width: 720px; max-width: 100%; height: 520px; overflow: hidden; transform: translateZ(0)"
			>
				<app-ins-menu [items]="items" [title]="title" [at]="at" [view]="view" />
			</section>
		`,
	}),
} satisfies Meta<InsMenu>;

export default meta;
type Story = StoryObj<InsMenu>;

/** On a slice: filter, leave out, split into types, compare, another shape (the one shown is greyed), and the rest. */
export const OnAMark: Story = {};

/** The ⋯ menu of a card on a board: remove it, change its shape, or download its picture. */
export const OnABoardCard: Story = {
	args: { title: '', items: onBoardCard },
};

/** Opened near the stage's bottom-right corner: the menu moves back inside. */
export const NearTheEdge: Story = {
	args: { at: { x: 700, y: 500 } },
};
