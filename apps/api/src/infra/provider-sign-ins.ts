import { Logger } from '@nestjs/common';
import type { SignInOutcome } from '@saha-textile/core-domain';

import type { ReadinessProbe } from '../health/readiness-probe';

/** A provider this server signs in to, as the log and the health check name it. */
export interface SignInProvider {
	/** Its line on `/health/ready`. */
	readonly name: string;
	readonly label: string;
	/** The settings that hold its keys: named when the keys are refused, never read here. */
	readonly settings: readonly string[];
}

export const PAYPAL_SIGN_IN: SignInProvider = {
	name: 'paypal',
	label: 'PayPal',
	settings: ['PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'PAYPAL_ENV'],
};

/**
 * How each provider answered this copy's last sign-in. The adapters report here; a failure is one line in the log and
 * the provider's line on `/health/ready`, with the settings to look at and never their values. The line describes this
 * copy alone, whose next call signs in again, so it is kept in memory and nowhere else. A provider that is down never
 * takes a copy out of service: the shop sells without it.
 */
export class ProviderSignIns {
	private readonly last = new Map<string, SignInOutcome>();

	constructor(private readonly logger: Pick<Logger, 'error' | 'log'> = new Logger('ProviderSignIns')) {}

	/** What an adapter calls after each sign-in. */
	reporter(provider: SignInProvider): (outcome: SignInOutcome) => void {
		return (outcome) => {
			const before = this.last.get(provider.name);
			this.last.set(provider.name, outcome);
			if (outcome.result !== 'signedIn') this.logger.error(describe(provider, outcome));
			else if (before && before.result !== 'signedIn')
				this.logger.log(`${provider.label} takes our sign-in again.`);
		};
	}

	/** The provider's line on `/health/ready`: reported, never required. */
	probe(provider: SignInProvider): ReadinessProbe {
		return {
			name: provider.name,
			required: false,
			check: async () => {
				const outcome = this.last.get(provider.name);
				if (!outcome) return { up: true, detail: 'not signed in yet' };
				return { up: outcome.result === 'signedIn', detail: describe(provider, outcome) };
			},
		};
	}
}

function describe(provider: SignInProvider, outcome: SignInOutcome): string {
	if (outcome.result === 'signedIn') return 'signed in';
	if (outcome.result === 'refused')
		return `${provider.label} refused our sign-in (${outcome.status}): check ${provider.settings.join(', ')}`;
	return `${provider.label} did not answer our sign-in${outcome.status === null ? '' : ` (${outcome.status})`}; the next call signs in again`;
}
