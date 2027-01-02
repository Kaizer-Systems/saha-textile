import { Component, ElementRef, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { messageSavedAt, NOTIFICATION_PLAN_PERIODS } from '@saha-textile/contracts/values';
import { istDay } from '@saha-textile/core-domain/purchasing';
import { injectMutation, injectQueryClient } from '@tanstack/angular-query-experimental';
import { Select2 } from 'ng-select2-component';
import { lastValueFrom } from 'rxjs';

import {
	AdminNotificationsGateway,
	type NotificationChannelSettings,
	type NotificationChannelToggleInput,
	type NotificationTemplate,
} from '@core/admin-notifications/admin-notifications.gateway';
import { apiIssues, shortDate } from '@core/purchasing/purchasing-format';
import {
	injectNotificationChannelsQuery,
	injectNotificationProviderQuery,
	injectNotificationTemplatesQuery,
} from '@data-access/queries/admin-notifications.queries';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { Button } from '@shared/ui/button/button';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { translatedOptions } from '@shared/ui/select/translated-options';

import {
	NOTIFICATION_MESSAGE_GROUPS,
	NOTIFICATION_MESSAGES,
	type NotificationMessageGroup,
} from './notification-messages';

type TemplateStatus = NotificationTemplate['status'];
const STATUSES: readonly TemplateStatus[] = ['draft', 'pending_approval', 'approved', 'disabled'];

/** One row of the templates table: a message and its row on each channel (templates brief question f). */
export interface NotificationMessageRow {
	key: string;
	name: string;
	category: NotificationTemplate['category'];
	group: NotificationMessageGroup;
	sms: NotificationTemplate | null;
	email: NotificationTemplate | null;
	whatsapp: NotificationTemplate | null;
}

/** The status badges of the order page, one per template status. */
export const TEMPLATE_STATUS_BADGES: Readonly<Record<TemplateStatus, { css: string; label: string }>> = {
	approved: { css: 'status-success', label: 'ntpl_status_approved' },
	pending_approval: { css: 'status-pending', label: 'ntpl_status_pending_approval' },
	draft: { css: 'status-draft', label: 'ntpl_status_draft' },
	disabled: { css: 'status-danger', label: 'ntpl_status_disabled' },
};

/** The refusals of a channel's switch with words of their own. */
const SWITCH_REFUSALS: Readonly<Record<string, string>> = { notification_limit_reached: 'ntpl_limit_reached' };

const ORDER = new Map(NOTIFICATION_MESSAGES.map((message, index) => [message.key, { ...message, index }]));

/**
 * A known message keeps its place and group; a key staff added sits after them, in Offers when it is marketing,
 * otherwise in Account (the group a template that belongs to no approved message sends as).
 */
const placeOf = (key: string, category: NotificationTemplate['category']) =>
	ORDER.get(key) ?? { group: category === 'marketing' ? 'offers' : 'account', index: ORDER.size };

/**
 * Non-secret notification Settings (DEC-UI-REUSE: PageWrapper + FormFields + Bootstrap switches; templates brief
 * question f, approved 23 Dec 2026: one row per message with an SMS column and an Email column, and an edit form with
 * an SMS box and an Email box).
 *
 * Authkey is never shown or collected — API env only.
 */
@Component({
	selector: 'app-notification-settings',
	templateUrl: './notification-settings.html',
	imports: [
		PageWrapper,
		ReactiveFormsModule,
		FormFields,
		Button,
		HasPermissionDirective,
		NumberDirective,
		Select2,
		TranslocoModule,
	],
})
export class NotificationSettings {
	private readonly gateway = inject(AdminNotificationsGateway);
	private readonly queryClient = injectQueryClient();
	private readonly formBuilder = inject(FormBuilder);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

	readonly providerQuery = injectNotificationProviderQuery();
	readonly channelsQuery = injectNotificationChannelsQuery();
	readonly templatesQuery = injectNotificationTemplatesQuery();

	readonly provider = computed(() => this.providerQuery.data());
	readonly channels = computed(() => this.channelsQuery.data()?.items ?? []);
	readonly templates = computed(() => this.templatesQuery.data()?.items ?? []);

	readonly badges = TEMPLATE_STATUS_BADGES;
	readonly periods = translatedOptions(() =>
		NOTIFICATION_PLAN_PERIODS.map((value) => ({ value, key: `ntpl_period_${value}` })),
	);

	/** The table: one row per message, in the groups and order of `NOTIFICATION_MESSAGES`. */
	readonly messageGroups = computed(() => {
		const rows = new Map<string, NotificationMessageRow>();
		for (const template of this.templates()) {
			const row = rows.get(template.key) ?? {
				key: template.key,
				name: template.name,
				category: template.category,
				group: placeOf(template.key, template.category).group,
				sms: null,
				email: null,
				whatsapp: null,
			};
			row[template.channel] = template;
			// Every channel row carries the message's name and category (saved together); the email row's are shown.
			if (template.channel === 'email') Object.assign(row, { name: template.name, category: template.category });
			rows.set(template.key, row);
		}
		const sorted = [...rows.values()].sort(
			(a, b) => placeOf(a.key, a.category).index - placeOf(b.key, b.category).index || a.key.localeCompare(b.key),
		);
		return NOTIFICATION_MESSAGE_GROUPS.map((group) => ({
			group,
			messages: sorted.filter((row) => row.group === group),
		})).filter((group) => group.messages.length > 0);
	});

	/** The message being edited; null while the form adds a new one. */
	readonly editing = signal<NotificationMessageRow | null>(null);

	readonly categoryOptions = [
		{ value: 'transactional', label: 'transactional' },
		{ value: 'marketing', label: 'marketing' },
	];
	readonly smsStatusOptions = this.statusOptions(() => !!this.editing()?.sms);
	readonly emailStatusOptions = this.statusOptions(() => !!this.editing()?.email);

	readonly templateForm = this.formBuilder.nonNullable.group({
		key: ['', Validators.required],
		name: ['', Validators.required],
		category: this.formBuilder.nonNullable.control<'transactional' | 'marketing'>('transactional'),
		/** Empty: "Not used". */
		smsStatus: this.formBuilder.nonNullable.control<TemplateStatus | ''>(''),
		dltHeaderId: [''],
		dltTemplateId: [''],
		msg91SmsTemplateId: [''],
		emailStatus: this.formBuilder.nonNullable.control<TemplateStatus | ''>(''),
		emailTemplateId: [''],
		whatsappTemplateId: [''],
	});

	private readonly toggleMutation = injectMutation(() => ({
		mutationFn: (input: NotificationChannelToggleInput) => lastValueFrom(this.gateway.toggleChannel(input)),
		onError: (error) => {
			const key = SWITCH_REFUSALS[apiIssues(error)[0]?.code ?? ''];
			this.notifier.showError(this.transloco.translate(key ?? 'ntpl_not_saved'));
		},
		// The table shows what is stored, whether the change was taken or refused.
		onSettled: () => {
			void this.queryClient.invalidateQueries({ queryKey: ['admin-notifications', 'channels'] });
		},
	}));

	private readonly upsertMutation = injectMutation(() => ({
		mutationFn: () => {
			const value = this.templateForm.getRawValue();
			const made = this.editing();
			return lastValueFrom(
				this.gateway.upsertMessage({
					key: value.key,
					name: value.name,
					category: value.category,
					sms: value.smsStatus
						? {
								status: value.smsStatus,
								dltHeaderId: value.dltHeaderId || null,
								dltTemplateId: value.dltTemplateId || null,
								msg91SmsTemplateId: value.msg91SmsTemplateId || null,
							}
						: null,
					email: value.emailStatus
						? { status: value.emailStatus, emailTemplateId: value.emailTemplateId || null }
						: null,
					whatsappTemplateId: value.whatsappTemplateId || null,
					// The row the form was filled from stays as it was read, also when the table is read again.
					expectedUpdatedAt: made && messageSavedAt([made.sms, made.email, made.whatsapp]),
				}),
			);
		},
		onSuccess: () => {
			void this.queryClient.invalidateQueries({ queryKey: ['admin-notifications', 'templates'] });
			this.editing.set(null);
			this.templateForm.reset();
		},
	}));

	toggleEnabled(row: NotificationChannelSettings, enabled: boolean): void {
		this.toggleMutation.mutate({
			channel: row.channel,
			category: row.category,
			enabled,
		});
	}

	/** The limit typed (whole messages; an empty box is no limit), saved when it is left. */
	setLimit(row: NotificationChannelSettings, event: Event): void {
		const typed = (event.target as HTMLInputElement).value.trim();
		const planLimit = typed === '' ? null : Math.max(0, Math.trunc(Number(typed)));
		if (Number.isNaN(planLimit) || planLimit === row.planLimit) return;
		this.toggleMutation.mutate({ channel: row.channel, category: row.category, planLimit });
	}

	setPeriod(row: NotificationChannelSettings, value: unknown): void {
		const planPeriod = NOTIFICATION_PLAN_PERIODS.find((period) => period === value);
		if (!planPeriod || planPeriod === row.planPeriod) return;
		this.toggleMutation.mutate({ channel: row.channel, category: row.category, planPeriod });
	}

	setTurnsOff(row: NotificationChannelSettings, event: Event): void {
		const autoDisableAtLimit = (event.target as HTMLInputElement).checked;
		this.toggleMutation.mutate({ channel: row.channel, category: row.category, autoDisableAtLimit });
	}

	day(at: string): string {
		return shortDate(istDay(at));
	}

	onEnabledChange(row: NotificationChannelSettings, event: Event): void {
		const target = event.target;
		if (!(target instanceof HTMLInputElement)) return;
		this.toggleEnabled(row, target.checked);
	}

	/** A channel's statuses. A message's stored row is stopped with "disabled", never removed here: "Not used" is off. */
	private statusOptions(stored: () => boolean) {
		return translatedOptions(() => [
			{ value: '', key: 'ntpl_not_used', disabled: stored() },
			...STATUSES.map((value) => ({ value, key: `ntpl_status_${value}` })),
		]);
	}

	editMessage(row: NotificationMessageRow): void {
		this.editing.set(row);
		this.templateForm.setValue({
			key: row.key,
			name: row.name,
			category: row.category,
			smsStatus: row.sms?.status ?? '',
			dltHeaderId: row.sms?.dltHeaderId ?? '',
			dltTemplateId: row.sms?.dltTemplateId ?? '',
			msg91SmsTemplateId: row.sms?.msg91SmsTemplateId ?? '',
			emailStatus: row.email?.status ?? '',
			emailTemplateId: row.email?.emailTemplateId ?? '',
			whatsappTemplateId: row.whatsapp?.whatsappTemplateId ?? '',
		});
		// The form sits under the table: bring it into view.
		this.host.nativeElement.querySelector('form')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
	}

	submitTemplate(): void {
		if (this.templateForm.invalid) {
			this.templateForm.markAllAsTouched();
			return;
		}
		this.upsertMutation.mutate();
	}
}
