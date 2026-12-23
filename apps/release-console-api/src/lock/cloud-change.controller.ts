import { Body, Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import type { CloudChangePreview } from '@saha-textile/release-console-contracts';

import { CloudConfirm } from './cloud-confirm.js';
import { sessionOf } from './session.guard.js';

type Req = Parameters<typeof sessionOf>[0];

/**
 * Before a cloud change is confirmed (round 7 December brief, part A): what the exact request changes, and on the
 * console's server its one-time confirm token, taken 5 seconds later. Needs an unlocked session.
 */
@Controller('api/cloud-change')
export class CloudChangeController {
	constructor(@Inject(CloudConfirm) private readonly confirm: CloudConfirm) {}

	@Post()
	@HttpCode(200)
	preview(@Req() req: Req, @Body() body: unknown): Promise<CloudChangePreview> {
		return this.confirm.preview(sessionOf(req), req, body);
	}
}
