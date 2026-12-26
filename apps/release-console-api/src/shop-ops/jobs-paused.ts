import { type VendorAnswer, opsKeyName } from '@saha-textile/release-console-contracts';
import { z } from 'zod';

import type { KeySourceService } from '../keys/key-source.js';

/**
 * The shop API's "background jobs paused" notice, as `PUT`, `DELETE` and `GET /ops/jobs-paused` answer it
 * (round-7 brief part F). Mirrors `JobsPausedNotice` in `packages/contracts/src/ops.ts`; this is the console's own
 * boundary check.
 */
export const jobsPausedNoticeSchema = z.object({
	/** When the admin's banner goes by itself even if no clear comes; null while the jobs run. */
	pausedUntil: z.iso.datetime().nullable(),
	/** Seconds until then on the shop API's clock; 0 while the jobs run. */
	secondsLeft: z.number().int().nonnegative(),
});
export type JobsPausedNoticeView = z.infer<typeof jobsPausedNoticeSchema>;

/** The shortest and longest notice the shop API accepts (`JobsPausedRequest`). */
export const JOBS_PAUSED_SECONDS = { min: 10, max: 3600 } as const;

/** The environment a move runs in, as the console's project file has it. */
export interface ShopEnvironment {
	name: string;
	label: string;
	cloudId: string | null;
	domains: string[];
}

/**
 * Puts up (`seconds`) or takes down (`null`) the shop admin's banner "Background jobs paused for about a minute",
 * through the environment's operations address with the console's key (the environment's `OPS_CONSOLE_TOKEN`), the
 * one that reads Job queues and Messages. Called by a Redis move around its switch: up for a bounded time before the
 * queues are held, down when they resume. The notice ends by itself at its until time, so a lost clear never leaves
 * the banner up. Servers only: a move never runs on this computer's stack.
 */
export async function shopJobsPaused(
	env: ShopEnvironment,
	keys: Pick<KeySourceService, 'get'>,
	seconds: number | null,
	http: typeof fetch = fetch,
): Promise<VendorAnswer<JobsPausedNoticeView>> {
	if (
		seconds !== null &&
		!(Number.isInteger(seconds) && seconds >= JOBS_PAUSED_SECONDS.min && seconds <= JOBS_PAUSED_SECONDS.max)
	)
		return {
			state: 'error',
			message: `The notice lasts ${JOBS_PAUSED_SECONDS.min} to ${JOBS_PAUSED_SECONDS.max} whole seconds.`,
		};
	if (env.cloudId === null)
		return { state: 'not-connected', message: `${env.label} runs on this computer, where no move runs.` };
	const name = opsKeyName(env);
	if (!name) return { state: 'not-connected', message: `${env.label} has no operations key name.` };
	const token = keys.get(name);
	if (!token)
		return {
			state: 'not-connected',
			message: `Add ${name} in Infisical (saha-textile-local · dev · /release-console) with the same value as this environment's OPS_CONSOLE_TOKEN (its /api folder), then run pnpm console:env.`,
		};
	const host = env.domains.find((d) => /^api[.-]/.test(d));
	if (!host) return { state: 'not-connected', message: `${env.label} names no api… domain.` };
	try {
		const res = await http(`https://${host}/ops/jobs-paused`, {
			method: seconds === null ? 'DELETE' : 'PUT',
			headers: {
				authorization: `Bearer ${token}`,
				'user-agent': 'release-console',
				...(seconds === null ? {} : { 'content-type': 'application/json' }),
			},
			...(seconds === null ? {} : { body: JSON.stringify({ seconds }) }),
			signal: AbortSignal.timeout(10_000),
		});
		if (res.status === 404)
			return {
				state: 'not-connected',
				message: `${host} answered 404 to /ops/jobs-paused: neither OPS_CONSOLE_TOKEN nor OPS_TOKEN is set there, or its API is older than the notice.`,
			};
		if (!res.ok) return { state: 'error', message: `${host} answered ${res.status} to /ops/jobs-paused.` };
		const parsed = jobsPausedNoticeSchema.safeParse(await res.json().catch(() => null));
		if (!parsed.success)
			return { state: 'error', message: `${host} answered /ops/jobs-paused in an unknown shape.` };
		return { state: 'ok', readAt: new Date().toISOString(), data: parsed.data };
	} catch (err) {
		return {
			state: 'error',
			message: err instanceof Error ? `${host} did not answer: ${err.message}` : `${host} did not answer.`,
		};
	}
}
