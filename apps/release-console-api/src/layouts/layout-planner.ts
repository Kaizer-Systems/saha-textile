import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Injectable } from '@nestjs/common';

import { HelperError, RunnerClient } from '../runner/runner-client.js';
import { InfisicalIdentity } from '../server-mode/infisical-identity.js';

/** Which /servers/<name> folders hold which names (never a value), as both name readers answer them. */
export interface FolderNames {
	folders: { folder: string; rows: { name: string; state: string }[] }[];
	errors: { folder: string }[];
}
/** An environment's place in Infisical (docker/infisical/variable-names.json). Not secret. */
export interface InfisicalPlace {
	project: string;
	projectId: string;
	environment: string;
}

/** What the console uses of scripts/release-console/layout-screen.mjs, the deploy's own layout code. */
export interface LayoutCode {
	layoutPlan(
		raw: unknown,
		io: { names: (place: InfisicalPlace & { folder: string }) => Promise<FolderNames> },
	): Promise<unknown>;
	infisicalPlace(environment: string): InfisicalPlace | null;
	digitalOceanFirewall(plan: unknown, cloudflareRanges: string[]): Record<string, unknown>;
	LayoutError: abstract new (...args: never[]) => Error;
	LayoutScreenError: abstract new (...args: never[]) => Error;
}

/**
 * Where the layout code is: the console image's copy on its server (`CONSOLE_LAYOUT_CODE`, set in
 * docker/release-console/Dockerfile), else this checkout's, as the API runs from apps/release-console-api.
 */
export function layoutCodePath(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
	return env['CONSOLE_LAYOUT_CODE'] || resolve(cwd, '../../scripts/release-console/layout-screen.mjs');
}

/**
 * Run › Layout's planner (layouts brief A10, the lead's 7 Dec follow-up d): the API loads the deploy's own layout
 * code and plans in its own process, so the screen works the same with the console on the Mac and on its server.
 * The /servers folder names are read, and a layout server's names written, by the Mac helper with the owner's
 * Infisical login on the Mac, and by the console's machine identity on its server.
 */
@Injectable()
export class LayoutPlanner {
	/** Loads the layout code; tests stand in for it. */
	load: () => Promise<LayoutCode> = () => import(pathToFileURL(layoutCodePath()).href) as Promise<LayoutCode>;
	private code: Promise<LayoutCode> | null = null;

	constructor(
		private readonly helper: RunnerClient,
		private readonly identity: InfisicalIdentity,
	) {}

	/** The layout code, loaded once; a failed load is tried again next time. */
	loaded(): Promise<LayoutCode> {
		this.code ??= this.load().catch(() => {
			this.code = null;
			throw new HelperError(
				`The layout code is not where the console looks (${layoutCodePath()}): set CONSOLE_LAYOUT_CODE.`,
				503,
			);
		});
		return this.code;
	}

	/** layout-screen.mjs's plan of a layout file, a draft or today's arrangement; its refusals are the owner's 400. */
	async plan(body: Record<string, unknown>): Promise<unknown> {
		const code = await this.loaded();
		try {
			return await code.layoutPlan(body, { names: (place) => this.names(place) });
		} catch (err) {
			if (err instanceof code.LayoutError || err instanceof code.LayoutScreenError)
				throw new HelperError(err.message, 400);
			throw err;
		}
	}

	/** A server's Cloud Firewall request body from its plan, with Cloudflare's ranges. */
	async firewallBody(plan: unknown, ranges: string[]): Promise<Record<string, unknown>> {
		const code = await this.loaded();
		try {
			return code.digitalOceanFirewall(plan, ranges);
		} catch (err) {
			// Cloudflare's address list was short or unreadable.
			if (err instanceof code.LayoutError) throw new HelperError(err.message, 502);
			throw err;
		}
	}

	/** An environment's /servers folders and the names in each. */
	private names(place: InfisicalPlace & { folder: string }): Promise<FolderNames> {
		if (this.identity.available()) return this.identity.serverFolders(place.projectId, place.environment);
		return this.helper.call<FolderNames>(
			'GET',
			`/secrets?${new URLSearchParams({
				project: place.project,
				environment: place.environment,
				folder: place.folder,
			}).toString()}`,
			undefined,
			190_000,
		);
	}

	/**
	 * A new layout server's deploy and host keys, made on the owner's Mac (scripts/release-console/layout-keys.mjs) and
	 * saved in /servers/<server>; only the names saved and the public halves come back. The keys' private halves never
	 * leave the Mac but for Infisical, so there is no server-side way: the console on its server says so.
	 */
	async serverKeys(body: { project: string; environment: string; server: string; zone: string }): Promise<unknown> {
		if (this.identity.available())
			throw new HelperError(
				"A server's keys are made on the owner's Mac: open the console there (pnpm console:up) to make them.",
				409,
			);
		return this.helper.call('POST', '/layout/server-keys', body, 190_000);
	}

	/** An environment's place in Infisical from the name list (docker/infisical/variable-names.json), or null. */
	async infisicalPlace(environment: string): Promise<InfisicalPlace | null> {
		return (await this.loaded()).infisicalPlace(environment);
	}

	/** Writes a layout server's names into its environment's /servers/<server>; never answers a value. */
	async saveNames(environment: string, server: string, names: Record<string, string>): Promise<void> {
		if (!this.identity.available()) {
			await this.helper.call('POST', '/layout/server-names', { environment, server, names });
			return;
		}
		// Infisical's Free plan lets the console's identity read only (owner, 7 Dec 2026): /servers is written on the Mac.
		if (!this.identity.writesServers())
			throw new HelperError(
				"On the Mac only: the console on its server may only read Infisical, so a server's names are saved from the console on the Mac.",
				409,
			);
		const place = (await this.loaded()).infisicalPlace(environment);
		if (!place) throw new HelperError(`The name list names no Infisical project for ${environment}.`, 409);
		for (const [name, value] of Object.entries(names))
			await this.identity.writeLayoutName(place.projectId, place.environment, server, name, value);
	}
}
