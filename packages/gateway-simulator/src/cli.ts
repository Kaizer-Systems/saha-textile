import { parseArgs } from 'node:util';

import { startGatewaySimulator } from './server.ts';
import { DEFAULT_SETTINGS } from './settings.ts';

/**
 * Starts the gateway simulator and prints the settings the API needs to use it (local test values only).
 *
 *   pnpm --filter @saha-textile/gateway-simulator start -- --port 4734 \
 *     --api http://localhost:4815 --state /tmp/gateway-simulator.json
 *
 * --port            where it listens (4734); always on this computer (--host 127.0.0.1 | ::1 | localhost)
 * --api             the API's address: the CCAvenue return URL, the CCAvenue notice and the PayPal webhook go there
 * --state           a JSON file the payments are kept in between starts (none: memory only)
 * --latency         milliseconds added to every gateway answer
 */
export function settingsFromArgs(args: readonly string[]) {
	const { values } = parseArgs({
		args: [...args],
		options: {
			host: { type: 'string', default: DEFAULT_SETTINGS.host },
			port: { type: 'string', default: String(DEFAULT_SETTINGS.port) },
			api: { type: 'string' },
			state: { type: 'string' },
			latency: { type: 'string', default: '0' },
		},
		allowPositionals: true,
	});
	const api = values.api?.replace(/\/$/, '') ?? null;
	return {
		api,
		settings: {
			host: values.host,
			port: Number(values.port),
			stateFile: values.state ?? null,
			latencyMs: Number(values.latency),
			ccavenueNotifyUrl: api ? `${api}/payments/ccavenue/notify` : null,
			paypalWebhookUrl: api ? `${api}/payments/paypal/webhook` : null,
		},
	};
}

export async function main(args: readonly string[], print: (line: string) => void): Promise<() => Promise<void>> {
	const { api, settings } = settingsFromArgs(args);
	const simulator = await startGatewaySimulator(settings);
	const returnUrl = `${api ?? 'http://localhost:<API port>'}/payments/ccavenue/return`;
	print(
		`Gateway simulator on ${simulator.address} (CCAvenue and PayPal; test values only, nothing leaves this computer)`,
	);
	print('API settings (a local stack only; a server refuses them):');
	for (const [name, value] of Object.entries(simulator.apiSettings(returnUrl))) print(`${name}=${value}`);
	print(`Control: GET ${simulator.address}/simulator`);
	return () => simulator.close();
}

/**
 * Runs the simulator when this file is the program (`node src/cli.ts`), and stops it on Ctrl-C; does nothing when the
 * file is only imported (tests, other tools).
 */
export async function runAsProgram(
	isProgram: boolean | undefined,
	args: readonly string[],
	print: (line: string) => void,
	onStop: (stop: () => void) => void,
): Promise<boolean> {
	if (!isProgram) return false;
	const close = await main(args, print);
	onStop(() => void close());
	return true;
}

export const printLine = (line: string): void => {
	process.stdout.write(`${line}\n`);
};

/** Stops the simulator on Ctrl-C or a stop signal, once. */
export function stopOnSignals(stop: () => void, target: Pick<NodeJS.Process, 'once'> = process): void {
	target.once('SIGINT', stop);
	target.once('SIGTERM', stop);
}

await runAsProgram(import.meta.main, process.argv.slice(2), printLine, stopOnSignals);
