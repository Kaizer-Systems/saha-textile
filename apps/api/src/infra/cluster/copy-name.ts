import { existsSync } from 'node:fs';
import { resolvePtr } from 'node:dns/promises';
import { networkInterfaces } from 'node:os';

/** A copy's part of its container's name: `saha-textile-api-2.saha-textile_private` is `api-2`. */
const COPY = /(?:^|-)((?:api|worker)-\d+)(?:\.|$)/;
/** A start never waits longer than this for the name. */
export const COPY_NAME_WAIT_MS = 2_000;

export interface CopyNameOptions {
	/** Docker writes this file in every container; elsewhere there is no container name to ask for. */
	readonly inContainer?: () => boolean;
	readonly addresses?: () => readonly string[];
	/** Asks a name server which names an address record (`4.77.31.172.in-addr.arpa`) has. */
	readonly ask?: (record: string) => Promise<readonly string[]>;
	readonly waitMs?: number;
}

const ownAddresses = (): string[] =>
	Object.values(networkInterfaces())
		.flat()
		.flatMap((found) => (found?.family === 'IPv4' && !found.internal ? [found.address] : []));

/** The record a name server keeps an address's name under: `172.31.77.4` is `4.77.31.172.in-addr.arpa`. */
const nameRecord = (address: string): string => `${address.split('.').reverse().join('.')}.in-addr.arpa`;

/**
 * This copy's name as Docker has it (`api-2`, `worker-1`), so a run record says who ran a job in words a person
 * knows. A container is told only its id, but Docker's own name server answers a container's address with its name. It
 * is asked for the address record itself: Node's `reverse()` answers nothing in a container (checked on Docker 29).
 * Null outside a container, or when no name comes in time: the records then carry the host name, as before.
 */
export async function ownCopyName({
	inContainer = () => existsSync('/.dockerenv'),
	addresses = ownAddresses,
	ask = resolvePtr,
	waitMs = COPY_NAME_WAIT_MS,
}: CopyNameOptions = {}): Promise<string | null> {
	if (!inContainer()) return null;
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<null>((done) => {
		timer = setTimeout(() => done(null), waitMs);
	});
	const asked = Promise.all(addresses().map((address) => ask(nameRecord(address)).catch(() => []))).then(
		(names) =>
			names
				.flat()
				.map((name) => COPY.exec(name)?.[1])
				.find(Boolean) ?? null,
	);
	try {
		return await Promise.race([asked, late]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * The copy a holder name stands for: `api-2` of `api-2:1:0a1b2c3d`, `worker-1` of `worker:worker-1:1:0a1b2c3d:9f8e7d6c`,
 * and the host name for a copy that found no container name. The part before the process id.
 */
export function copyOf(holder: string): string {
	const parts = holder.split(':');
	const pid = parts.findIndex((part, index) => index > 0 && /^\d+$/.test(part));
	return parts[pid - 1] ?? holder;
}
