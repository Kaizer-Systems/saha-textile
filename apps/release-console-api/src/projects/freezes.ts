import {
	EVERY_ENVIRONMENT,
	type Environment,
	type Picked,
	type RunningFreeze,
	indiaIso,
	serverTargetOf,
} from '@saha-textile/release-console-contracts';

/** The audit line a freeze is kept in: Ship › Release calendar writes it, and everything that knows a freeze reads it. */
export const FREEZE_ADDED = 'calendar-freeze';

/** A release freeze. Both ends are India's time; the end itself is no longer frozen. */
export interface Freeze {
	from: Picked;
	to: Picked;
	why: string;
	/** The environment it holds, in the words of that day, or every one. */
	env: string;
}

const MOMENT = String.raw`(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?`;
const LINE = new RegExp(`^Freeze ${MOMENT} to ${MOMENT}(?: on ([^:]+))?: (.*)$`);

/** The freezes in those audit lines, in their order. One kept before freezes had times holds its whole days. */
export const freezesFrom = (entries: readonly { detail: string }[]): Freeze[] =>
	entries.flatMap((entry) => {
		const [, firstDay, firstTime = '00:00', lastDay, lastTime = '24:00', env = EVERY_ENVIRONMENT, why = ''] =
			LINE.exec(entry.detail) ?? [];
		return firstDay && lastDay
			? [{ from: `${firstDay}T${firstTime}`, to: `${lastDay}T${lastTime}`, why, env }]
			: [];
	});

type Place = Pick<Environment, 'name' | 'label'>;

/** The environment a release goes to, from its name, its label or the GitHub target it deploys to. */
export const placeOf = (environments: readonly Place[], called: string): Place =>
	environments.find((e) => e.name === called || e.label === called) ??
	environments.find((e) => serverTargetOf(e.name) === called) ?? { name: called, label: called };

/**
 * The freezes that are on at a moment, the one that ends last first: from the first minute, up to but not including the
 * end. With an environment, only those that hold it.
 */
export function freezesOn(freezes: readonly Freeze[], at: number, environment?: Place): RunningFreeze[] {
	const now = indiaIso(at).slice(0, 16);
	const holds = [EVERY_ENVIRONMENT, environment?.name, environment?.label];
	return freezes
		.filter((f) => f.from <= now && now < f.to && (!environment || holds.includes(f.env)))
		.sort((a, b) => b.to.localeCompare(a.to))
		.map(({ env, to, why }) => ({ env, until: to, why }));
}
