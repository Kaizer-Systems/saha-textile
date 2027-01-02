import { Component, inject, input, provideAppInitializer, viewChild, type OnInit } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { applicationConfig, moduleMetadata, type Meta, type StoryObj } from '@storybook/angular';
import { of } from 'rxjs';

import adminWords from '../../../admin/public/assets/i18n/en.json';
import { DateRulesGateway } from '../../../admin/src/app/core/date-rules/date-rules.gateway';
import { DetailChangesGateway } from '../../../admin/src/app/core/details/detail-changes.gateway';
import { DetailChangePopup } from '../../../admin/src/app/shared/components/detail-change/detail-change-popup';
import type { DetailQuestion } from '../../../admin/src/app/shared/components/detail-change/detail-question';
import type {
	DateBoundsQuery,
	DateBoundsView,
	DetailChangeQuery,
	DetailChangeView,
	DetailPapersPage,
	DetailSubject,
} from '@saha-textile/contracts';

const TODAY = '2026-12-31';
const A_YEAR_ON = '2027-12-31';

const days = ({ field }: DateBoundsQuery): DateBoundsView => ({
	field,
	meaning: 'plan',
	grain: 'day',
	first: null,
	last: { on: A_YEAR_ON, why: 'beyond_horizon' },
	shut: [],
	posts: [],
	opensOn: TODAY,
	asOf: `${TODAY}T04:55:00.000Z`,
	today: TODAY,
	horizonMonths: 12,
	staffBackDays: 7,
});

/** What the server says: the company's papers, or a business with two open orders. */
function view({ kind }: DetailSubject, { on }: DetailChangeQuery): DetailChangeView {
	const order = { kind: 'order', day: '2026-12-29', igst: false } as const;
	const work = [
		{ ...order, id: 'o1', number: 'KRM-10412', amountINR: 48_600, igst: true },
		{ ...order, id: 'o2', number: 'KRM-10409', amountINR: 12_350 },
	];
	return {
		issued: 1284,
		since: on && on < TODAY ? 23 : 0,
		open: kind === 'business' ? work.length : 7,
		work: kind === 'business' ? work : [],
		sent: [],
		heldSince: null,
		principalPlace: false,
		administrator: true,
		today: TODAY,
	};
}

const papers: DetailPapersPage = {
	items: [
		{
			key: 'taxInvoice:1',
			paper: 'taxInvoice',
			number: 'KRM/26-27/000412',
			day: '2026-12-31',
			can: 'cancel',
			till: '2027-01-01T08:50:00.000Z',
			opens: { page: 'taxInvoice', id: 'i1' },
		},
		{
			key: 'deliveryChallan:2',
			paper: 'deliveryChallan',
			number: 'DC/26-27/000031',
			day: '2026-12-30',
			can: 'put_right',
			till: null,
			opens: { page: 'order', id: 'o2' },
		},
		{
			key: 'taxInvoice:3',
			paper: 'taxInvoice',
			number: 'KRM/26-27/000411',
			day: '2026-12-30',
			can: 'stays',
			till: null,
			opens: { page: 'taxInvoice', id: 'i3' },
		},
	],
	more: false,
};

/** Opens the window the way a form does: for what changed, and the save that waits for the answer. */
@Component({
	selector: 'storybook-detail-change-stage',
	imports: [DetailChangePopup],
	template: `
		<section
			class="storybookComponentStage theme-modal"
			style="max-width: 800px"
		>
			<div class="modal-content"><app-detail-change-popup /></div>
		</section>
	`,
})
class DetailChangeStage implements OnInit {
	readonly question = input.required<DetailQuestion>();
	private readonly popup = viewChild.required(DetailChangePopup);

	ngOnInit(): void {
		queueMicrotask(() => this.popup().start(this.question(), () => Promise.resolve('saved')));
	}
}

/**
 * The window that asks what kind of change a new name, GSTIN or address is: it changed on a day, or it was typed wrong.
 *
 * It opens only when papers carry the old one. It says what happens to the papers already issued, to what isn't issued
 * yet and to everything after, and lists the open orders of a business with a tick each. Only an Administrator can save
 * a change that reaches issued papers, with a reason.
 */
const meta = {
	title: 'Admin/Feedback/Detail Change',
	component: DetailChangePopup,
	tags: ['autodocs'],
	decorators: [
		applicationConfig({
			providers: [
				{ provide: DateRulesGateway, useValue: { bounds: (query: DateBoundsQuery) => of(days(query)) } },
				{
					provide: DetailChangesGateway,
					useValue: {
						view: (subject: DetailSubject, query: DetailChangeQuery) => of(view(subject, query)),
						papers: () => of(papers),
					},
				},
				provideAppInitializer(() => {
					inject(TranslocoService).setTranslation(adminWords, 'en', { merge: true });
				}),
			],
		}),
		moduleMetadata({
			imports: [DetailChangeStage],
			providers: [{ provide: NgbActiveModal, useValue: { close: () => undefined, dismiss: () => undefined } }],
		}),
	],
	parameters: { application: 'admin' },
} satisfies Meta<DetailChangePopup>;

export default meta;
type Story = StoryObj<DetailChangePopup>;

const stage = (question: DetailQuestion): Story => ({
	render: () => ({
		props: { question },
		template: `<storybook-detail-change-stage [question]="question" />`,
	}),
});

/** The company's new name: changed on a day, today at first. */
export const ChangedOnADay: Story = stage({
	subject: { kind: 'company', id: 'company' },
	was: { name: 'K.R. Marketing' },
	is: { name: 'K.R. Marketing House' },
});

/** The same name typed wrong: the right one goes onto everything not issued yet, and a reason is asked. */
export const TypedWrong: Story = {
	...stage({
		subject: { kind: 'company', id: 'company' },
		was: { name: 'K.R. Markteing' },
		is: { name: 'K.R. Marketing' },
	}),
	play: async ({ canvasElement }) => {
		const box = async (selector: string) => {
			for (let tries = 0; tries < 40 && !canvasElement.querySelector(selector); tries += 1)
				await new Promise((resolve) => setTimeout(resolve, 50));
			return canvasElement.querySelector<HTMLElement>(selector);
		};
		(await box('#chg_slip'))?.click();
		(await box('#chg_see'))?.click();
	},
};

/** A business that moved to another State: its open orders, each with what changes on it. */
export const OpenOrdersOfABusiness: Story = stage({
	subject: { kind: 'business', id: 'b1' },
	was: { address: '12 Station Road, Shantipur 741404', state: 'West Bengal' },
	is: { address: '4 GS Road, Guwahati 781001', state: 'Assam' },
	stateCode: '18',
});
