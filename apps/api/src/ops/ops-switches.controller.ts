import { Controller, Get, Inject, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { NotificationSettingsRepository } from '@saha-textile/core-domain';
import type { OpsSwitches } from '@saha-textile/contracts';

import { OpsCaller, OpsTokenGuard } from './ops-token.guard';
import { Public } from '../auth/session.guard';
import { NOTIFICATION_SETTINGS_REPOSITORY } from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';

/**
 * The message kill switches on the operations address, for the Release Console's Run › Switches (round-7 brief part
 * G, G-11): each channel × kind's on or off and when it changed. Read only, with the console's own key; no person's
 * details and no message.
 */
@ApiTags(API_TAGS.operations)
@Public()
@UseGuards(OpsTokenGuard)
@Controller('ops')
export class OpsSwitchesController {
	constructor(@Inject(NOTIFICATION_SETTINGS_REPOSITORY) private readonly settings: NotificationSettingsRepository) {}

	@Get('switches')
	@OpsCaller('console')
	@ApiOperation({ operationId: 'opsSwitches', summary: 'The message kill switches per channel and kind' })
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
		};
	}
}
