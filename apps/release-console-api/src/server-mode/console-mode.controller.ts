import { Controller, Get } from '@nestjs/common';
import { type ConsoleMode, indiaDay } from '@saha-textile/release-console-contracts';

import { ServerSettings } from './server-env.js';
import { RunnerClient } from '../runner/runner-client.js';

/** Where the console runs and which server-only parts are on (yes or no only). Needs an unlocked session. */
@Controller('api/console')
export class ConsoleModeController {
	constructor(
		private readonly settings: ServerSettings,
		private readonly runner: RunnerClient,
	) {}

	@Get('mode')
	mode(): ConsoleMode {
		return {
			mode: this.settings.mode,
			helper: this.runner.usable(),
			infisical: this.settings.infisical !== null,
			infisicalWrites: this.settings.infisical?.writesServers === true,
			access: this.settings.access !== null,
			fleetFromServer: this.settings.fleet !== null,
			today: indiaDay(Date.now()),
		};
	}
}
