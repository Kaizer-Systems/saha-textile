import { type AgentFrame, agentClockSchema } from '@saha-textile/release-console-contracts';

/**
 * The server's clock as chrony keeps it: a timer on the server writes status/clock.json every minute (F-TIME), whole,
 * never half; the agent reads it through its read-only mount of the server's status folder and sends what it says. With
 * no file, or one that is not its shape, the frame says so: the console never takes silence for a clock that is right.
 */
export function clockOf(text: string | null): Pick<AgentFrame, 'clock' | 'clockGap'> {
	if (text === null) return { clockGap: 'missing' };
	let raw: unknown = null;
	try {
		raw = JSON.parse(text);
	} catch {
		// Not the file's shape: said below.
	}
	const clock = agentClockSchema.safeParse(raw);
	return clock.success ? { clock: clock.data } : { clockGap: 'unreadable' };
}
