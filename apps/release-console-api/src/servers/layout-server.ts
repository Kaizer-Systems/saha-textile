import { BadRequestException } from '@nestjs/common';
import {
	type LayoutServerEntry,
	type LayoutServerKeysAnswer,
	layoutServerKeysAnswerSchema,
	type ServerTarget,
} from '@saha-textile/release-console-contracts';

import { fileAt } from '../layouts/layout-github.js';
import type { LayoutPlanner } from '../layouts/layout-planner.js';
import type { LayoutsService } from '../layouts/layouts.service.js';

/** What a layout server's create needs from its environment's layout (Run › Layout's own reading of it). */
export interface LayoutTarget {
	/** The deploy target the layout file is named after (development, staging, production). */
	target: ServerTarget;
	branch: string;
	/** The Cloudflare zone its SSH name goes in (the zone of the environment's domains, as its keys were made). */
	zone: string;
	/** The branch's layout file, sent to the Mac for the server's first boot. */
	text: string;
	entry: LayoutServerEntry;
	/** A droplet answers to this server already (the layout's own check). */
	droplet: boolean;
}

/**
 * Reads one server of an environment's layout for its create: the branch's layout file, the server's entry in it, and
 * whether a droplet is there already. Every refusal is the owner's 400, in the layout's own words.
 */
export async function layoutTargetOf(
	layouts: Pick<LayoutsService, 'context' | 'view'>,
	p: string,
	r: string,
	envName: string,
	server: string,
	read: typeof fileAt = fileAt,
): Promise<LayoutTarget> {
	const c = await layouts.context(p, r, envName).catch((err: unknown) => {
		throw new BadRequestException(err instanceof Error ? err.message : String(err));
	});
	const text = await read(c.repository, c.key, `docker/production/layouts/${c.target}.yaml`, c.branch);
	if (!text)
		throw new BadRequestException(
			`${c.branch} has no layout file for ${c.target}: save a layout on Run › Layout first.`,
		);
	const view = await layouts.view(p, r, envName);
	if (view.state !== 'ok') throw new BadRequestException(view.message);
	const entry = view.data.plan.committed?.servers[server];
	if (!entry) throw new BadRequestException(`${server} is not a server of ${c.branch}'s ${c.target} layout.`);
	const zone = c.zones.find((z) => c.domains.some((h) => h === z || h.endsWith(`.${z}`))) ?? c.zones[0];
	if (!zone) throw new BadRequestException("The repository names no Cloudflare zone for the server's SSH name.");
	return {
		target: c.target,
		branch: c.branch,
		zone,
		text,
		entry,
		droplet: view.data.servers.some((s) => s.name === server && s.droplet),
	};
}

/** What the create job reads and writes for a layout's server, through Run › Layout's own pieces. */
export interface LayoutDeps {
	/** One server of an environment's layout, for its create. */
	target: (projectId: string, repoId: string, envName: string, server: string) => Promise<LayoutTarget>;
	/**
	 * Its deploy and host keys, made on the owner's Mac the way Run › Layout's keys route makes them (the create's own
	 * PIN or passkey is the device check); refused with the console on its server, where no Mac makes keys.
	 */
	keys: (body: {
		project: string;
		environment: string;
		server: string;
		zone: string;
	}) => Promise<LayoutServerKeysAnswer>;
	/** Names written into the environment's /servers/<server>, from the Mac or from the console on its server. */
	names: (environment: string, server: string, names: Record<string, string>) => Promise<void>;
}

/** The layout pieces the create job uses, from Run › Layout's service and planner. */
export function layoutDepsOf(
	layouts: Pick<LayoutsService, 'context' | 'view'>,
	planner: Pick<LayoutPlanner, 'serverKeys' | 'saveNames'>,
): LayoutDeps {
	return {
		target: (p, r, envName, server) => layoutTargetOf(layouts, p, r, envName, server),
		keys: async (body) => layoutServerKeysAnswerSchema.parse(await planner.serverKeys(body)),
		names: (environment, server, names) => planner.saveNames(environment, server, names),
	};
}
