// Load apps/api/.env before anything reads process.env (Nest CLI does not).
// Deployed environments inject env via Compose env_file/secrets instead;
// dotenv is a no-op there when no .env file is present.
import 'dotenv/config';
// Before every other module: tracing must see the drivers load (off unless configured).
import './tracing-api';
import 'reflect-metadata';

import { Logger } from '@nestjs/common';

import { createApp } from './bootstrap';
import { loadConfig } from './config/app-config';
import { exitOnDeploymentConfigError } from './config/boot-failure';
import { isStrictDeployment } from './config/deployment-hardening';
import { createAppLogger } from './infra/structured-logger';

/**
 * Process startup.
 *
 * Composition lives in `bootstrap.ts` so a test can build the SAME application and drive it
 * through Fastify's `inject()` without binding a socket. What remains here is precisely the
 * part a test must not do: read the ambient environment and take a port.
 */
async function bootstrap(): Promise<void> {
	const config = loadConfig();
	// Before the first line, so start-up lines have the same shape as everything after.
	Logger.overrideLogger(createAppLogger(config));
	const logger = new Logger('Bootstrap');

	// Loud on purpose: a fixed OTP left switched on should be impossible to miss in the log.
	if (config.otp.localFixedCode) {
		logger.warn('OTP_LOCAL_FIXED_CODE is set — every one-time code is the configured fixed value (local only).');
	}

	logger.log(
		isStrictDeployment(config)
			? `Strict deployment (${config.deployEnv ?? 'production by default'}): hardening checks passed.`
			: `Non-strict environment (NODE_ENV=${config.nodeEnv}${config.deployEnv ? `, DEPLOY_ENV=${config.deployEnv}` : ''}).`,
	);

	// The long-running API: its timed jobs poll and the change stream opens (scripts compose the app without both).
	const app = await createApp(config, { background: true });

	await app.listen({ port: config.port, host: '0.0.0.0' });
	logger.log(
		`API listening on http://localhost:${config.port} (OpenAPI at /openapi.json, health at /health/live and /health/ready)`,
	);
}

bootstrap().catch(exitOnDeploymentConfigError);
