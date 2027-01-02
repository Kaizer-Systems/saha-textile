import { Inject, Injectable, Optional } from '@nestjs/common';
import {
	InventorySettings,
	type InventorySettingsView,
	type InventorySettingsWrite,
	type PurchaseStep,
	gstinProblem,
} from '@saha-textile/contracts';
import {
	type InventorySettingsRepository,
	type LocationRepository,
	StaleVersionError,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { changedFields } from '../infra/settings-log';
import { INVENTORY_SETTINGS_REPOSITORY, LOCATION_REPOSITORY } from '../infra/tokens';
import { ClosedUpTo } from '../ledger/closed-up-to';
import { PurchasingSupport, STEP_PERMISSION, gstinRefusal, notAllowed, refuse } from './purchasing-support';

const LABELS: Record<string, string> = {
	priceChangeWarnPct: 'the price-change warning',
	marginFloorPct: 'the margin floor',
	heldReminderDays: 'the held stock reminder',
	unpaidAlertDays: 'the unpaid bill alert',
	defaultPaymentTermsDays: 'the default payment terms',
	defaultDeliverTo: 'the default delivery place',
};

const STEP_LABELS: Record<string, string> = {
	checkByDifferentPerson: 'check goods needs a different person',
	postByDifferentPerson: 'post to stock needs a different person',
	paymentByDifferentPerson: 'record payment needs a different person',
};

const STEP_NAMES: Record<PurchaseStep, string> = {
	draft: 'make and edit the draft',
	check: 'check goods',
	post: 'post to stock',
	payment: 'record payment',
};
const STEPS: readonly PurchaseStep[] = ['draft', 'check', 'post', 'payment'];

/** The company's own number of days, or the rule data's when it set none. */
const countDays = (days: number | undefined): string => (days === undefined ? "the rules' own number" : `${days}`);

/**
 * Settings › Purchases and stock (x02). Only `setting.edit` holders change it (the super admin:
 * P1 step rules included). Every change is audited in a sentence, the books-closed date most of all.
 */
@Injectable()
export class InventorySettingsService {
	constructor(
		@Inject(INVENTORY_SETTINGS_REPOSITORY) private readonly settings: InventorySettingsRepository,
		private readonly support: PurchasingSupport,
		/** §1 (2026-12-07): the default deliver-to is one of the locations that hold stock. */
		@Optional()
		@Inject(LOCATION_REPOSITORY)
		private readonly locations: Pick<LocationRepository, 'list'> | null = null,
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
		/** The month locks "Books closed up to" is read from and sets. */
		@Inject(ClosedUpTo) private readonly closed: Pick<ClosedUpTo, 'day' | 'move'> | null = null,
	) {}

	private async closedDay(): Promise<string | null> {
		return (await this.closed?.day()) ?? null;
	}

	get(): Promise<InventorySettings> {
		return this.settings.get();
	}

	/** x02 as one reader sees it: role names for the steps, and whether they may change the steps (P1). */
	async view(canChangeSteps: boolean): Promise<InventorySettingsView> {
		const settings = await this.settings.get();
		const ids = STEPS.map((step) => settings.stepRules[`${step}RoleId`]);
		return {
			...settings,
			booksClosedUpTo: await this.closedDay(),
			stepRoleLabels: await this.support.roleLabels(ids),
			canChangeSteps,
		};
	}

	/**
	 * Save x02. Who may do each purchase-entry step (P1) and the books-closed date (P9, "set by
	 * the owner") are the super admin's alone: anyone else with `setting.edit` may change the
	 * other figures, and a change to those two from them is refused and audited as an attempt.
	 * A page read before someone else's save is refused first: its older figures are nobody's attempt. The books-closed
	 * date is no setting of its own: it locks or opens the months of purchases and stock (`ClosedUpTo`), in the same
	 * transaction as the rest of the page.
	 */
	async update(
		body: InventorySettingsWrite,
		actor: string | null,
		options: { superAdmin?: boolean; principal?: AuthenticatedPrincipal } = {},
	): Promise<InventorySettings> {
		const before = await this.settings.get();
		if (body.expectedUpdatedAt !== before.updatedAt)
			throw await this.support.staleConflict(
				new StaleVersionError('inventory_settings', 'inventory', {
					version: 0,
					updatedAt: before.updatedAt ?? '',
					updatedBy: before.updatedBy,
				}),
			);
		const stepsChanged =
			JSON.stringify(InventorySettings.shape.stepRules.parse(body.stepRules)) !==
			JSON.stringify(before.stepRules);
		const { booksClosedUpTo, booksClosedSeen } = body;
		const closedNow = await this.closedDay();
		const booksChanged = booksClosedUpTo !== (booksClosedSeen === undefined ? closedNow : booksClosedSeen);
		if ((stepsChanged || booksChanged) && !options.superAdmin) {
			const what = stepsChanged ? 'who may do the purchase entry steps' : 'the books-closed date';
			await this.support.record({
				actor,
				action: 'purchase.settings.refused',
				entityType: 'inventory_settings',
				entityId: 'inventory',
				text: `${await this.support.nameOf(actor)} tried to change ${what}; only the super admin can.`,
			});
			throw notAllowed(
				stepsChanged ? 'step_rules_super_admin' : 'books_closed_super_admin',
				`Only the super admin can change ${what}.`,
				stepsChanged ? 'stepRules' : 'booksClosedUpTo',
			);
		}
		// The same for whoever may change it, so no person's own limit is asked for.
		if (booksChanged && booksClosedUpTo)
			await checkDay(this.dates, 'inventory.booksClosedUpTo', booksClosedUpTo, undefined, { saved: closedNow });
		for (const step of STEPS) {
			const roleId = body.stepRules[`${step}RoleId`];
			if (!roleId || roleId === before.stepRules[`${step}RoleId`]) continue;
			const role = await this.support.findRole(roleId);
			if (!role) throw refuse('role_missing', 'That role no longer exists.', `stepRules.${step}RoleId`);
			if (!role.permissions.includes(STEP_PERMISSION[step])) {
				throw refuse(
					`role_cannot_${step}`,
					`${role.label} does not hold the permission to ${STEP_NAMES[step]}, so nobody could do this step.`,
					`stepRules.${step}RoleId`,
					{ role: role.label },
				);
			}
		}
		if (body.business.gstin) {
			const problem = gstinProblem(body.business.gstin);
			if (problem) {
				throw gstinRefusal(problem, 'business.gstin');
			}
		}
		const places = (await this.locations?.list()) ?? [];
		const placeName = (id: string | null) =>
			places.find((place) => place.id === id)?.name ?? 'the default stock location';
		const deliverTo = body.defaultDeliverToLocationId;
		if (deliverTo && deliverTo !== before.defaultDeliverToLocationId) {
			const place = places.find((row) => row.id === deliverTo);
			if (!place?.active || !place.warehouse)
				throw refuse('location_unknown', 'Pick a location that holds stock.', 'defaultDeliverToLocationId');
		}
		const next = InventorySettings.parse({
			...before,
			...body,
			business: { ...body.business, gstin: body.business.gstin ? body.business.gstin.toUpperCase() : null },
			numberFormats: before.numberFormats,
			updatedAt: new Date().toISOString(),
			updatedBy: actor,
		});
		// The year-end count's distance is changed on Settings › Date rules: unless this save names it, it stays as stored,
		// so the two pages saved at one moment never undo each other.
		const { yearEndCount: _kept, ...own } = next;
		const name = await this.support.nameOf(actor);
		const changes: string[] = [];
		if (booksChanged)
			changes.push(`books closed up to from ${closedNow ?? 'none'} to ${booksClosedUpTo ?? 'none'}`);
		for (const [key, label] of Object.entries(LABELS)) {
			// Each of these has a default, so there is always a value on both sides.
			const from = (before as unknown as Record<string, unknown>)[key];
			const to = (next as unknown as Record<string, unknown>)[key];
			if (from !== to) changes.push(`${label} from ${String(from)} to ${String(to)}`);
		}
		for (const [key, label] of Object.entries(STEP_LABELS)) {
			const from = (before.stepRules as Record<string, unknown>)[key];
			const to = (next.stepRules as Record<string, unknown>)[key];
			if (from !== to) changes.push(`"${label}" ${to ? 'on' : 'off'}`);
		}
		const labels = await this.support.roleLabels(
			STEPS.flatMap((step) => [before.stepRules[`${step}RoleId`], next.stepRules[`${step}RoleId`]]),
		);
		const who = (id: string | null) =>
			id ? `the role ${labels[id] ?? 'that no longer exists'}` : 'anyone with the permission';
		for (const step of STEPS) {
			const from = before.stepRules[`${step}RoleId`];
			const to = next.stepRules[`${step}RoleId`];
			if (from !== to) changes.push(`who may ${STEP_NAMES[step]} from ${who(from)} to ${who(to)}`);
		}
		if (before.defaultDeliverToLocationId !== next.defaultDeliverToLocationId)
			changes.push(
				`the default deliver-to from ${placeName(before.defaultDeliverToLocationId)} to ${placeName(next.defaultDeliverToLocationId)}`,
			);
		const [countBefore, countNext] = [before.yearEndCount, next.yearEndCount];
		if (countBefore?.rollDays !== countNext?.rollDays)
			changes.push(
				`the most days between the year-end count and the year's last day from ${countDays(countBefore?.rollDays)} to ${countDays(countNext?.rollDays)}`,
			);
		if (!!countBefore?.cycleCounts !== !!countNext?.cycleCounts)
			changes.push(`"cycle counts settle the year-end stock" ${countNext?.cycleCounts ? 'on' : 'off'}`);
		if (JSON.stringify(before.business) !== JSON.stringify(next.business))
			changes.push("the shop's name, GSTIN or address on documents");
		await this.support.guardStale(() =>
			this.support.inTransaction(async (context) => {
				await this.settings.save(body.yearEndCount ? next : own, body.expectedUpdatedAt, context);
				if (booksChanged)
					await this.closed?.move({ seen: booksClosedSeen, to: booksClosedUpTo }, options.principal, context);
				if (changes.length)
					await this.support.record(
						{
							actor,
							action: 'purchase.settings.update',
							entityType: 'inventory_settings',
							entityId: 'inventory',
							text: `${name} changed ${changes.join('; ')}.`,
							diffs: changedFields(before, next),
						},
						context,
					);
			}),
		);
		return next;
	}
}
