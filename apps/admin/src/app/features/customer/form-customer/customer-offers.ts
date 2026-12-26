import { Component, computed, inject, input, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';

import { CUSTOMER_OFFERS_KEY, injectCustomerOffersQuery } from '@core/admin-customers/customer-offers.gateway';
import { escapeHtml, pill, shortDate, shortDateTime } from '@core/purchasing/purchasing-format';
import { tablePage } from '@core/purchasing/purchasing.gateway';
import { displayPhone } from '@core/stores/store-hours';
import { Params } from '@data-access/interfaces/core.interface';
import { ITableConfig } from '@data-access/interfaces/table.interface';
import { NotificationService } from '@data-access/services/notification.service';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { Table } from '@shared/ui/table/table';

import { CustomerOffersStopPopup } from './customer-offers-stop-popup';

import type {
	AdminCustomerOffersResponse,
	AdminOfferSwitchView,
	MarketingConsentEvent,
	OfferChannel,
	OfferSource,
} from '@saha-textile/contracts';

type Translate = (key: string, params?: Record<string, string>) => string;

/** One history row as the tab's table draws it. Values are escaped: they are drawn as HTML. */
export interface OfferHistoryRow {
	id: string;
	when: string;
	channel: string;
	change: string;
	where: string;
	wording: string;
	by: string;
}

/** One channel's card: its state pill, where it goes and since when, and whether staff can stop it. */
export interface OfferSwitchCard {
	channel: OfferChannel;
	title: string;
	pill: { kind: string; label: string };
	line: string;
	canStop: boolean;
}

const PILL = { on: 'approved', off: 'danger', waiting: 'pending' } as const;

/** The sources each state has words for ("since 22 Dec 2026, at sign-up"); any other says only since when. */
const HOW: Readonly<Record<AdminOfferSwitchView['state'], readonly OfferSource[]>> = {
	on: [
		'signup',
		'activation',
		'account',
		'newsletter_box',
		'newsletter_confirm',
		'email_link',
		'sms_link',
		'link_undo',
	],
	off: ['account', 'email_link', 'sms_link', 'mail_app', 'admin', 'contact_change', 'account_closed'],
	waiting: ['newsletter_box'],
};

/** Rows written by the shop itself, not by a person. */
const AUTOMATIC: readonly OfferSource[] = ['contact_change', 'account_closed'];

const addressText = (channel: OfferChannel, address: string): string =>
	channel === 'sms' ? displayPhone(address) : address;

/** "riya.sen@example.com · since 22 Dec 2026, at sign-up" (the approved card's second line). */
export function offerSwitchLine(channel: OfferChannel, view: AdminOfferSwitchView, t: Translate): string {
	const address = view.address
		? addressText(channel, view.address)
		: t(channel === 'email' ? 'cofr_no_email' : 'cofr_no_mobile');
	if (!view.since) return `${address} · ${t('cofr_never_on')}`;
	const date = shortDate(view.since);
	const since =
		view.source && HOW[view.state].includes(view.source)
			? t('cofr_since', { date, how: t(`cofr_how_${view.state}_${view.source}`) })
			: t('cofr_since_only', { date });
	return `${address} · ${since}`;
}

export function offerSwitchCards(offers: AdminCustomerOffersResponse, t: Translate): OfferSwitchCard[] {
	return (['email', 'sms'] as const).map((channel) => {
		const view = offers[channel];
		return {
			channel,
			title: t(`cofr_title_${channel}`),
			pill: { kind: PILL[view.state], label: t(`cofr_state_${view.state}`) },
			line: offerSwitchLine(channel, view, t),
			canStop: view.state === 'on',
		};
	});
}

/** One add-only history row: when, which channels, on or off, where, the exact words shown, and by whom. */
export function offerHistoryRow(event: MarketingConsentEvent, customerName: string, t: Translate): OfferHistoryRow {
	const channel = event.channels.length > 1 ? t('cofr_channel_both') : t(event.channels[0] as OfferChannel);
	const admin = event.admin;
	const where = admin
		? `${escapeHtml(t('cofr_where_admin', { how: t(`cofr_asked_${admin.how}`) }))}${
				admin.note ? `<small class="d-block text-muted">${escapeHtml(admin.note)}</small>` : ''
			}`
		: escapeHtml(t(`cofr_where_${event.source}`));
	const wording = event.wording
		? escapeHtml(t('cofr_wording', { text: event.wording.text, date: shortDate(event.wording.date) }))
		: '';
	const by = admin
		? admin.staffName
		: AUTOMATIC.includes(event.source)
			? t('cofr_by_automatic')
			: customerName || t('cofr_by_customer');
	return {
		id: event.id,
		when: escapeHtml(shortDateTime(event.at)),
		channel: escapeHtml(channel),
		change: pill(PILL[event.action], t(`cofr_state_${event.action}`)),
		where,
		wording: wording ? `<div class="text-start">${wording}</div>` : '',
		by: escapeHtml(by),
	};
}

/**
 * Admin › Customers › a customer › Offers (consent brief, approved 23 Dec 2026): each channel with On or Off, the
 * address, since when and how; then the shared history, newest first, which nobody can edit or delete. Staff with
 * `customer.update` can "Stop at the customer's request"; nobody here can turn offers on (a yes given on the phone
 * cannot be proved). Reading the tab needs `customer.index`, like the customer page itself.
 */
@Component({
	selector: 'app-customer-offers',
	templateUrl: './customer-offers.html',
	imports: [HasPermissionDirective, Table, TranslocoModule],
})
export class CustomerOffers {
	private readonly modalService = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);

	readonly customerId = input.required<string>();
	readonly customerName = input<string>('');

	private readonly params = signal<Params>({});
	readonly query = injectCustomerOffersQuery(
		() => this.customerId(),
		() => {
			const page = tablePage(this.params());
			return { page: page.page, pageSize: page.pageSize };
		},
	);
	private readonly t: Translate = (key, params) => this.transloco.translate(key, params);

	readonly cards = computed(() => {
		const offers = this.query.data();
		return offers ? offerSwitchCards(offers, this.t) : [];
	});

	readonly historyTable = computed<ITableConfig<OfferHistoryRow>>(() => {
		const offers = this.query.data();
		return {
			// The theme table shares its width out equally; the short columns get a set width so words never break.
			columns: [
				{ title: 'cofr_col_when', dataField: 'when', holds: 'date', html: true },
				{ title: 'cofr_col_channel', dataField: 'channel', holds: 'label', html: true },
				{ title: 'cofr_col_change', dataField: 'change', holds: 'label', html: true },
				{ title: 'cofr_col_where', dataField: 'where', holds: 'text', html: true },
				{ title: 'cofr_col_wording', dataField: 'wording', holds: 'text', html: true },
				{ title: 'cofr_col_by', dataField: 'by', holds: 'person', html: true },
			],
			data: (offers?.history ?? []).map((event) => offerHistoryRow(event, this.customerName(), this.t)),
			total: offers?.total ?? 0,
		};
	});

	onHistoryChange(params?: Params): void {
		this.params.set({ ...params });
	}

	/** The theme dialog, with the card's own channel ticked; a stop refreshes the tab. */
	openStop(channel: OfferChannel): void {
		const offers = this.query.data();
		if (!offers) return;
		const ref = this.modalService.open(CustomerOffersStopPopup, {
			ariaLabelledBy: 'customer_offers_stop_title',
			centered: true,
			windowClass: 'theme-modal',
		});
		(ref.componentInstance as CustomerOffersStopPopup).start({
			customerId: this.customerId(),
			customerName: this.customerName(),
			email: offers.email,
			sms: offers.sms,
			channel,
		});
		ref.result.then(
			() => {
				this.notifier.showSuccess(this.t('cofr_stopped'));
				void this.queryClient.invalidateQueries({ queryKey: [...CUSTOMER_OFFERS_KEY, this.customerId()] });
			},
			() => undefined,
		);
	}
}
