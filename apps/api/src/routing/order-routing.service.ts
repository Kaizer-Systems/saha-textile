import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { OrderRoutingSettings, type OrderRoutingSettingsWrite } from '@saha-textile/contracts';
import type { SiteSettingsRepository, TransactionContext } from '@saha-textile/core-domain';

import { changedFields, NO_SETTINGS_LOG, SettingsLog, type SettingsSteps } from '../infra/settings-log';
import { SITE_SETTINGS_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';

/** Settings › Order routing (accounts brief M2, D14): read with the defaults, saved over the copy read. */
@Injectable()
export class OrderRoutingService {
	constructor(
		@Inject(SITE_SETTINGS_REPOSITORY) private readonly settings: SiteSettingsRepository,
		/** The edit log; a service made by hand writes none, and the app always wires it. */
		@Inject(SettingsLog) private readonly log: SettingsSteps = NO_SETTINGS_LOG,
	) {}

	async get(context?: TransactionContext): Promise<OrderRoutingSettings> {
		return OrderRoutingSettings.parse((await this.settings.get('orders.routing', context)) ?? {});
	}

	save(write: OrderRoutingSettingsWrite, by: string | null): Promise<OrderRoutingSettings> {
		return this.log.step(
			{ action: 'settings.order_routing.update', entityType: 'order_routing', by, retentionTier: 'books' },
			async (context) => {
				const current = await this.get(context);
				if ((write.expectedUpdatedAt ?? null) !== current.updatedAt)
					throw new ConflictException(accountsRefusal('routing_changed'));
				const { expectedUpdatedAt, ...rest } = write;
				void expectedUpdatedAt;
				const next = OrderRoutingSettings.parse({
					...rest,
					updatedAt: new Date().toISOString(),
					updatedBy: by,
				});
				await this.settings.set('orders.routing', next, context);
				return { result: next, diffs: changedFields(current, next) };
			},
		);
	}
}
