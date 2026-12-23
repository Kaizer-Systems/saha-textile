// Load apps/api/.env before anything reads process.env (as main.ts does).
import 'dotenv/config';
// Before every other module: tracing must see the drivers load (off unless configured).
import './tracing-worker';
import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { connectMongo, disconnectMongo } from '@saha-textile/adapters-db-mongo';

import { loadConfig } from './config/app-config';
import { exitOnDeploymentConfigError } from './config/boot-failure';
import { createAppLogger } from './infra/structured-logger';
import { composeMediaWorker, WORKER_DRAIN_MS } from './worker/media-worker';
import { startWorkerHealth, WORKER_HEALTH_PORT } from './worker/worker-health';

/**
 * Media worker process: `node dist/worker.js` (the `worker` service in Compose, the same image
 * as the API). Encoding runs at low concurrency and is the only CPU-heavy work on the box.
 * Its health answers (`/health/ready` on the container's own port 4001) let the deploy start a
 * new worker, wait until it takes jobs, then stop the old one, which drains first.
 */
async function start(): Promise<void> {
	const config = loadConfig();
	// Job lines as JSON with personal data masked, like the API's.
	Logger.overrideLogger(createAppLogger(config));
	const logger = new Logger('MediaWorker');
	await connectMongo();
	const port = WORKER_HEALTH_PORT;
	const worker = await composeMediaWorker(config);
	// Another worker on this machine (local stacks share one network) already answers there: this one goes on without.
	const health = await startWorkerHealth(worker, port).catch((error: unknown) => {
		logger.warn(
			`Health answers off: port ${port} not free (${error instanceof Error ? error.message : String(error)})`,
		);
		return null;
	});

	const shutdown = async (signal: string) => {
		logger.log(`${signal} received — no new jobs; the running ones get ${WORKER_DRAIN_MS / 1000} s to finish`);
		await worker.close();
		await health?.close();
		await disconnectMongo();
		process.exit(0);
	};
	process.once('SIGTERM', () => void shutdown('SIGTERM'));
	process.once('SIGINT', () => void shutdown('SIGINT'));
}

start().catch(exitOnDeploymentConfigError);
