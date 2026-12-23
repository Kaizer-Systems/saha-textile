import { type AgentClock, agentClockSchema } from '@saha-textile/release-console-contracts';

/**
 * The server's clock as chrony keeps it: first boot's timer writes status/clock.json every minute (F-TIME), whole,
 * never half; the agent reads it through its read-only mount of /opt/saha-textile/status and sends what it says.
 * Null when the file is not there or not the shape it writes.
 */
export function clockOf(text: string | null): AgentClock | null {
	if (text === null) return null;
	let raw: unknown = null;
	try {
		raw = JSON.parse(text);
	} catch {
		// Not the file's shape: no clock this frame.
	}
	const clock = agentClockSchema.safeParse(raw);
	return clock.success ? clock.data : null;
}
