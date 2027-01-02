import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { type AuditLog, BrandSettings, StorefrontShareSettings, xHandleFromUrl } from '@saha-textile/contracts';
import type {
	AuditLogRepository,
	SiteSettingsRepository,
	TransactionContext,
	TransactionManagerPort,
} from '@saha-textile/core-domain';

import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import { AUDIT_LOG_REPOSITORY, SITE_SETTINGS_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';

/**
 * Storefront settings › Sharing (share brief D4): read by the share menu, saved by the admin, audited.
 *
 * The X account is not stored here (owner, 2026-11-10): it is the Brand Kit's X profile, shown in
 * both screens. Reading turns the profile address into the handle; saving writes the address back
 * into the Brand Kit, so either screen changes the one stored value.
 */
@Injectable()
export class ShareSettingsService {
	constructor(
		@Inject(SITE_SETTINGS_REPOSITORY) private readonly settings: SiteSettingsRepository,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	async get(context?: TransactionContext): Promise<StorefrontShareSettings> {
		const stored = StorefrontShareSettings.parse((await this.settings.get('storefront.share', context)) ?? {});
		const brand = await this.brand(context);
		// A handle saved here before it moved to the Brand Kit still counts until the Brand Kit has one.
		return { ...stored, xHandle: xHandleFromUrl(brand.socials.x) || stored.xHandle };
	}

	/**
	 * Saves the settings, the Brand Kit's X address and the line in the edit log in one step. The Brand Kit is read in the
	 * step, so a logo saved at the same moment stays.
	 */
	save(body: StorefrontShareSettings, actorUserId: string | null): Promise<StorefrontShareSettings> {
		return this.transactions.withTransaction((context) => this.saveIn(body, actorUserId, context));
	}

	private async saveIn(
		body: StorefrontShareSettings,
		actorUserId: string | null,
		context: TransactionContext,
	): Promise<StorefrontShareSettings> {
		const settings = StorefrontShareSettings.parse({ ...body, apps: [...new Set(body.apps)] });
		await this.settings.set('storefront.share', { ...settings, xHandle: '' }, context);
		const brand = await this.brand(context);
		const x = settings.xHandle ? `https://x.com/${settings.xHandle}` : '';
		if (xHandleFromUrl(brand.socials.x) !== settings.xHandle) {
			await this.settings.set('brand', { ...brand, socials: { ...brand.socials, x } }, context);
		}
		if (this.audit) {
			const entry: AuditLog = {
				id: `audit_${randomUUID()}`,
				actorUserId,
				targetUserId: null,
				audience: 'admin',
				action: 'storefront.settings.share',
				entityType: 'site_setting',
				entityId: 'storefront.share',
				severity: 'info',
				retentionTier: 'catalog_admin',
				diffs: [],
				metadata: { ...settings },
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: new Date().toISOString(),
			};
			await this.audit.append(entry, context);
		}
		return settings;
	}

	private async brand(context?: TransactionContext): Promise<BrandSettings> {
		return BrandSettings.parse((await this.settings.get('brand', context)) ?? {});
	}
}
