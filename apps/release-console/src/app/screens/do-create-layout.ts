import {
	type DropletDraft,
	type LayoutView,
	type VendorAnswer,
	createSizeOf,
	layoutServerDraftOf,
} from '@saha-textile/release-console-contracts';

/**
 * One of a layout's servers with no droplet yet, as Create droplet offers it (layout-server brief, approved 7 Dec:
 * L1, P1): the branch's layout file names it and no droplet answers to it.
 */
export interface LayoutChoice {
	/** The repository's environment the layout belongs to. */
	environment: string;
	server: string;
	/** The layout file's name (`production.yaml`), which the droplet's name and tags follow. */
	target: string;
	/** Null while the page has only its own draft to go by. */
	branch: string | null;
	region: string;
	size: string;
	/** The layout's volume in GB; 0 for none. */
	volume: number;
	parts: string[];
}

/** The `layout` value Run › Layout's Create this server opens the page with: `<environment>:<server>`. */
export const layoutKey = (c: Pick<LayoutChoice, 'environment' | 'server'>): string => `${c.environment}:${c.server}`;

/** Each environment's servers that its branch's layout file names and no droplet answers to, in the file's order. */
export function layoutChoices(answers: readonly (VendorAnswer<LayoutView> | null)[] = []): LayoutChoice[] {
	return answers.flatMap((a) => {
		if (a?.state !== 'ok' || a.data.plan.source !== 'file') return [];
		const v = a.data;
		return Object.entries(v.plan.committed?.servers ?? {})
			.filter(([name]) => v.servers.some((s) => s.name === name && !s.droplet))
			.map(([server, e]) => ({
				environment: v.environment,
				server,
				target: v.target,
				branch: v.branch,
				region: e.region,
				size: e.size,
				volume: e.volume ?? 0,
				parts: e.parts,
			}));
	});
}

/**
 * Why the draft's environment's layout could not be read, or '' when it was (review R3 #5): a failed read (an error
 * answer, or no answer at all) says nothing about the server, so the draft stays as the owner left it. Only a
 * successful read may say the server has a droplet now or left its layout. `answers` follow `envs`, in order.
 */
export function layoutReadFailure(
	envs: readonly string[],
	answers: readonly (VendorAnswer<LayoutView> | null)[] | undefined,
	environment: string,
): string {
	const a = answers?.[envs.indexOf(environment)];
	if (a?.state === 'ok') return '';
	return a ? a.message : 'it did not answer';
}

/** The draft's own layout server while the layouts are still being read: the page keeps its words. */
export function draftChoice(d: DropletDraft): LayoutChoice | null {
	if (!d.layoutServer) return null;
	return {
		environment: d.environment,
		server: d.layoutServer,
		target: d.environment,
		branch: null,
		region: d.region,
		size: d.size,
		volume: d.volumeGb,
		parts: [],
	};
}

/** The draft Create starts from for a layout server: its name and tags follow the layout file's name. */
export function layoutDraft(projectId: string, c: LayoutChoice): DropletDraft {
	const entry = { region: c.region, size: c.size, ...(c.volume ? { volume: c.volume } : {}) };
	return { ...layoutServerDraftOf(projectId, c.target, c.server, entry), environment: c.environment };
}

/** The banner chip: `layout · production · db-2`. */
export const layoutChip = (c: LayoutChoice): string => `layout · ${c.environment} · ${c.server}`;

/** The banner's opening words (L1). */
export const layoutLead = (c: LayoutChoice): string =>
	`New droplet for ${c.server}, a server of ${c.environment}'s layout${c.branch ? ` (${c.branch})` : ''} with no droplet yet`;

/** What the page starts from (L1): `the layout's db-2: BLR1, s-1vcpu-2gb, its 20 GB volume and its own first-boot file`. */
export const layoutFrom = (c: LayoutChoice): string =>
	`the layout's ${c.server}: ${c.region.toUpperCase()}, ${c.size}${c.volume ? `, its ${c.volume} GB volume` : ''} and its own first-boot file`;

/** Additional options › Startup scripts (L1), before ", filled in on this Mac when you create." */
export const layoutBoot = (c: LayoutChoice): string =>
	`${c.server}'s first-boot file: the layout file ${c.target}.yaml${c.branch ? ` at ${c.branch}` : ''}${c.parts.length ? `, its parts (${c.parts.join(', ')})` : ''}, its own keys and tunnel`;

/** Volumes (L1, P2): the layout's volume, ticked. */
export const layoutVolume = (c: LayoutChoice): { title: string; words: string } => ({
	title: `Attach ${c.server}'s volume from the layout`,
	words: `Made with the droplet, in its region: the layout gives ${c.server} a ${c.volume} GB volume. Its first boot mounts it.`,
});

/** LS2 A: another region stops Create, since the layout's servers reach each other on that region's private network. */
export function layoutStop(d: DropletDraft, c: LayoutChoice | null): string {
	if (!c || d.region === c.region) return '';
	const there = c.region.toUpperCase();
	return `${c.server}'s layout puts it in ${there}: the other servers reach it on the private network there. Pick ${there}, or change the region on Run › Layout first.`;
}

/**
 * LS2 A: another plan or volume size is allowed; the layout keeps its own until it is changed there. A server the
 * layout runs at production's size starts smaller, so its disk stays small, and is resized to it (SC1).
 */
export function layoutNote(d: DropletDraft, c: LayoutChoice | null): string {
	if (!c || (d.size === c.size && d.volumeGb === c.volume)) return '';
	if (d.size === createSizeOf(c.target, c.size) && d.volumeGb === c.volume)
		return `Made at ${d.size}, then resized to the layout's ${c.size}, CPU and RAM only, before the deploy. Its disk stays small enough to go back.`;
	const volume = c.volume ? `a ${c.volume} GB volume` : 'no volume';
	return `The layout still names ${c.size} and ${volume} for ${c.server} until you change it on Run › Layout.`;
}
