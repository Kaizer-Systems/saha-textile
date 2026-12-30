import { inject, provideAppInitializer, signal } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { applicationConfig, type Meta, type StoryObj } from '@storybook/angular';
import { of } from 'rxjs';

import adminWords from '../../../admin/public/assets/i18n/en.json';
import { type PickKind, PickNames, type PickRow } from '../../../admin/src/app/core/picks/pick-names';
import { PickBox } from '../../../admin/src/app/shared/ui/pick-box/pick-box';
import { provideSearchThreshold } from '../../../admin/src/app/shared/ui/select/search-threshold';

const saree = (id: string, name: string, code: string): PickRow => ({ id, name, code, product: null });
const SAREES = [
	saree('p1', 'Katan silk saree', 'ST-KS-01'),
	saree('p2', 'Shantipur tant saree', 'ST-TN-02'),
	saree('p3', 'Dhakai jamdani saree', 'ST-JM-03'),
];
/** The names as a page knows them: what the search finds, and in words why a saved pick has no name. */
const known = (without: string) => ({
	need: () => undefined,
	search: (_kind: PickKind, text: string) =>
		of(SAREES.filter((row) => row.name.toLowerCase().includes(text.trim().toLowerCase()))),
	rowOf: (_kind: PickKind, id: string) => SAREES.find((row) => row.id === id) ?? null,
	nameOf: (_kind: PickKind, id: string) => {
		const row = SAREES.find((one) => one.id === id);
		return row ? `${row.name} · ${row.code}` : without;
	},
	anyUnread: (_kind: PickKind, ids: readonly string[]) =>
		without === adminWords.scm_pick_name_unread && ids.some((id) => !SAREES.some((row) => row.id === id)),
});
const words = provideAppInitializer(() => {
	const transloco = inject(TranslocoService);
	transloco.setTranslation(adminWords, 'en', { merge: true });
});
const over = (without: string) =>
	applicationConfig({
		providers: [{ provide: PickNames, useValue: known(without) }, provideSearchThreshold(), words],
	});

/**
 * Products, customers or businesses a form keeps by their ids, picked by search.
 *
 * What was saved stays until a person takes it out: each pick has its chip, also one the search does not find, one that
 * is out of stock, and one that was deleted. The page provides `PickNames`, which reads the names by their ids.
 */
const meta = {
	title: 'Admin/Forms/Pick Box',
	component: PickBox,
	tags: ['autodocs'],
	parameters: { application: 'admin' },
	decorators: [over(adminWords.scm_pick_gone_product)],
	render: (args) => {
		const chosen = signal(args.chosen ?? []);
		return {
			props: { ...args, chosen, set: (ids: readonly string[]) => chosen.set(ids) },
			template: `<app-pick-box [boxId]="boxId" [chosen]="chosen()" (chosenChange)="set($event)" />`,
		};
	},
	args: { boxId: 'products', chosen: ['p1', 'p2'] },
} satisfies Meta<PickBox>;

export default meta;
type Story = StoryObj<PickBox>;

/** Two saved picks: a press on the cross takes one out, the list adds another. */
export const Picked: Story = {};

/** Nothing picked: the box says what it is for. */
export const Empty: Story = { args: { chosen: [] } };

/** One pick was deleted since it was saved. Its chip says so, and it stays until somebody takes it out. */
export const Deleted: Story = { args: { chosen: ['p1', 'deleted'] } };

/** The names could not be read: the box is closed, and the picks stay in the form as they were. */
export const NamesNotRead: Story = {
	args: { chosen: ['p1', 'unread'] },
	decorators: [over(adminWords.scm_pick_name_unread)],
};
