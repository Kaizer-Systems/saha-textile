import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	NumberingSettingsUnreadableError,
	type DocumentNumberingRepository,
	type NotificationSettingsRepository,
	type OrderSettingsRepository,
} from '@saha-textile/core-domain';
import type { OpsSwitches } from '@saha-textile/contracts';

import { OpsCaller, OpsTokenGuard } from './ops-token.guard';
import { Public } from '../auth/session.guard';
import {
	DOCUMENT_NUMBERING_REPOSITORY,
	NOTIFICATION_SETTINGS_REPOSITORY,
	ORDER_SETTINGS_REPOSITORY,
} from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';

/**
 * The message kill switches on the operations address, for the Release Console's Run › Switches (round-7 brief part
 * G, G-11): each channel × kind's on or off and when it changed. With them, the names of the saved order settings and
 * number formats that cannot be read, for its attention list. Read only, with the console's own key; no person's
 * details, no message and no setting's value.
 */
@ApiTags(API_TAGS.operations)
@Public()
@UseGuards(OpsTokenGuard)
@Controller('ops')
export class OpsSwitchesController {
	constructor(
		@Inject(NOTIFICATION_SETTINGS_REPOSITORY)
		private readonly settings: Pick<NotificationSettingsRepository, 'listSettings'>,
		@Inject(ORDER_SETTINGS_REPOSITORY) private readonly orders: Pick<OrderSettingsRepository, 'read'>,
		@Inject(DOCUMENT_NUMBERING_REPOSITORY) private readonly numbering: Pick<DocumentNumberingRepository, 'get'>,
	) {}

	@Get('switches')
	@OpsCaller('console')
	@ApiOperation({
		operationId: 'opsSwitches',
		summary: 'The message kill switches per channel and kind, and saved settings that cannot be read',
	})
	async switches(): Promise<OpsSwitches> {
		const rows = await this.settings.listSettings();
		return {
			at: new Date().toISOString(),
			switches: rows.map((s) => ({
				channel: s.channel,
				category: s.category,
				enabled: s.enabled,
				updatedAt: s.updatedAt ?? null,
			})),
			unreadableSettings: await this.unreadable(),
		};
	}

	private async unreadable(): Promise<OpsSwitches['unreadableSettings']> {
		const orders = (await this.orders.read()).unreadable;
		const numbering = await this.numbering.get().catch((error: unknown) => {
			if (error instanceof NumberingSettingsUnreadableError) return null;
			throw error;
		});
		return [
			...(orders.length ? [{ setting: 'orders.settings', names: [...orders] }] : []),
			...(numbering ? [] : [{ setting: 'orders.numbering', names: [] }]),
		];
	}
}
