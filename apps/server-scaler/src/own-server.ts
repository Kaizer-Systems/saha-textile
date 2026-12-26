import { scalerSelfSchema, type ScalerSelf } from '@saha-textile/release-console-contracts/scaler';

import { type Io, readJson } from './io.js';

/** The operations address counts a server's calls under this name, once the ops key has matched (the API's `ops-key.ts`). */
const SERVER_HEADER = 'x-ops-server';

/** This server, as the host helper describes it, on a layout of several servers. */
export type OwnServer = ScalerSelf & { server: string };

/** scaler/host/self.json, read each time: null while it can't be read, and on a layout of one server. */
export async function ownServer(io: Io, selfPath: string): Promise<OwnServer | null> {
	const read = scalerSelfSchema.safeParse(await readJson(io, selfPath));
	return read.success && read.data.server ? { ...read.data, server: read.data.server } : null;
}

/** The headers of a call to the operations address: the ops key, and this server's name where it has one. */
export async function opsHeaders(token: string, name: () => Promise<string | null>): Promise<Record<string, string>> {
	const server = await name();
	return { authorization: `Bearer ${token}`, ...(server ? { [SERVER_HEADER]: server } : {}) };
}
