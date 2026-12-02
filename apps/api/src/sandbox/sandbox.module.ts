import { Module } from '@nestjs/common';
import { MongoSandboxStore } from '@saha-textile/adapters-db-mongo';

import { AuthModule } from '../auth/auth.module';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { prepareSearchIndex, releaseLanguages, releaseSearch } from '../search/search-release';
import { SandboxController } from './sandbox.controller';
import { readSnapshotFile } from './sandbox-snapshot-file';
import {
	SANDBOX_CLOCK,
	SANDBOX_REINDEX,
	SANDBOX_SNAPSHOT,
	SANDBOX_STORE,
	SandboxService,
	type SandboxClock,
} from './sandbox.service';

export const systemClock: SandboxClock = {
	now: () => new Date(),
	setTimeout: (run, ms) => setTimeout(run, ms),
	clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** Fills the sandbox's own search index from its database, as `search:rebuild` does. */
export async function rebuildSandboxSearch(): Promise<string> {
	const languages = releaseLanguages();
	await languages.refresh();
	return prepareSearchIndex(releaseSearch(languages), { release: false });
}

/**
 * The sandbox (portal brief A5). `AppModule` imports this only when SANDBOX_MODE is on; the
 * outbox stand-ins for outside services are bound in their own factories by the same switch.
 */
@Module({
	imports: [AuthModule],
	controllers: [SandboxController],
	providers: [
		SandboxService,
		{ provide: SANDBOX_STORE, useFactory: () => new MongoSandboxStore() },
		{
			provide: SANDBOX_SNAPSHOT,
			inject: [APP_CONFIG],
			useFactory: (config: AppConfig) => () => readSnapshotFile(String(config.sandbox.snapshotFile)),
		},
		{ provide: SANDBOX_REINDEX, useValue: rebuildSandboxSearch },
		{ provide: SANDBOX_CLOCK, useValue: systemClock },
	],
})
export class SandboxModule {}
