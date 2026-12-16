import {
	agentScalerFields,
	scalerStateSchema,
	type AgentScalerFields,
} from '@saha-textile/release-console-contracts/scaler';

/** The scaler's state counts only while it is this fresh (it writes every 5 s); older, the server has no scaler running. */
export const SCALER_STATE_FRESH_MS = 60_000;

/** /proc/pressure/cpu's `some avg10`: the share of the last 10 s tasks waited for a core, in %. */
export function cpuPressureOf(text: string): number | null {
	const value = /^some .*avg10=([\d.]+)/m.exec(text);
	return value ? Number(value[1]) : null;
}

/**
 * The three fields the agent adds from the server's scaler (droplet brief SC7: the agent stays read-only): the
 * scaler's state in short (with each copy's check, traffic and share, and the jobs waiting, for the console's Copies
 * tab) and the upstream p95 per part, from the scaler's own `out/state.json` (read only, through its mount), and the
 * CPU pressure, read by the agent itself from /proc. Null where the server runs no scaler.
 */
export async function scalerFields(
	read: (path: string) => Promise<string>,
	paths: { scalerDir: string | undefined; hostProc: string },
	now: number,
): Promise<AgentScalerFields> {
	const pressure = cpuPressureOf(await read(`${paths.hostProc}/pressure/cpu`).catch(() => ''));
	if (!paths.scalerDir) return agentScalerFields(null, pressure);
	const text = await read(`${paths.scalerDir}/state.json`).catch(() => '');
	let raw: unknown = null;
	try {
		raw = JSON.parse(text);
	} catch {
		// No state yet, or half a file: no scaler fields this frame.
	}
	const state = scalerStateSchema.safeParse(raw);
	const fresh = state.success && now - Date.parse(state.data.at) <= SCALER_STATE_FRESH_MS;
	return agentScalerFields(fresh ? state.data : null, pressure);
}
