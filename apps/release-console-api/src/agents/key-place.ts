import { HttpException } from '@nestjs/common';
import {
	type Repository,
	TOOLS_ENVIRONMENT,
	TOOLS_INFISICAL,
	secretsSourceOf,
} from '@saha-textile/release-console-contracts';

/**
 * The Infisical place a server's agent key is saved in: the environment's own "reads secrets from" place (its
 * repository's setting, never the browser's), or for the tools server the console's own project, saha-textile-tools ·
 * prod (round 7 Dec, Q10 A), so its key lands in /servers/saha-textile-tools.
 */
export function agentKeyPlace(repo: Repository, environment: string): { project: string; environment: string } {
	if (environment === TOOLS_ENVIRONMENT) return { ...TOOLS_INFISICAL };
	const source = secretsSourceOf(repo, environment);
	if (source.kind !== 'infisical')
		throw new HttpException(
			`${repo.name} · ${environment} does not read its secrets from Infisical, so its key can only be shown once.`,
			409,
		);
	return source.place;
}
