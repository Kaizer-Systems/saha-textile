/**
 * The gateway redirect as a Node preload, for local and test start scripts only (never an image):
 *
 *   node --import "file:///…/packages/gateway-simulator/src/preload.ts?to=http://127.0.0.1:4734" dist/main.js
 *
 * or the same `--import=…` in NODE_OPTIONS (the simulator prints the exact value: `preloadOption`). From then on the
 * process reaches every PayPal, CCAvenue and Gmail host at the simulator; see `redirect.ts`.
 */
import { redirectFromImport } from './redirect.ts';

export const redirect = redirectFromImport(import.meta.url, process.env, (line) => {
	process.stderr.write(`${line}\n`);
});
