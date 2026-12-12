/**
 * Run › Layout in the Release Console (layouts brief 5NGCqfNLH7MksmZhHbceXP, approved 7 Dec 2026): one
 * environment's layout as its branch holds it (or today's arrangement when there is no file), planned by the
 * deploy's own code on the Mac helper, with what the console read itself: each server's droplet and agent
 * figures, the live release, and the Deploy workflow's move runs (brief A6). Names only travel in git; private
 * addresses stay inside the console.
 */
import { z } from 'zod';

import { LAYOUT_DATA_PARTS, layoutEnvironmentSchema, layoutFileSchema, layoutPlanSchema } from './layout.js';
import { layoutWatchSchema } from './layout-watch.js';

const pin = z.string().min(6).max(200);
export const layoutDataPartSchema = z.enum(LAYOUT_DATA_PARTS);
export type LayoutDataPart = z.infer<typeof layoutDataPartSchema>;

/** One server's Cloud Firewall from the layout (scripts/deploy/layout/firewall.mjs `firewallPlan`). */
export const layoutFirewallSchema = z.object({
	server: z.string(),
	name: z.string(),
	tag: z.string(),
	inbound: z.array(
		z.object({
			port: z.number().int(),
			from: z.union([
				z.object({ cloudflare: z.literal(true) }),
				z.object({ servers: z.array(z.string()), tags: z.array(z.string()) }),
			]),
		}),
	),
});
export type LayoutFirewall = z.infer<typeof layoutFirewallSchema>;

/** What the Mac helper answers for a layout: the layouts in the file's shape, its plan and the file to save. */
export const layoutPlanAnswerSchema = z.object({
	environment: layoutEnvironmentSchema,
	/** `default`: the branch has no layout file, so today's arrangement (every part on one server). */
	source: z.enum(['file', 'default']),
	/** The layout on the branch (null when its file is broken). */
	committed: layoutFileSchema.nullable(),
	/** The layout planned: the draft when one was sent, else the committed one. */
	layout: layoutFileSchema.nullable(),
	/** Why the layout cannot be read, in the deploy's own words. */
	problems: z.array(z.string()),
	/** The live release's layout. */
	previous: layoutFileSchema.nullable(),
	plan: layoutPlanSchema.nullable(),
	firewall: z.array(layoutFirewallSchema),
	/** The file as the console would save it. */
	text: z.string(),
});
export type LayoutPlanAnswer = z.infer<typeof layoutPlanAnswerSchema>;

/** One server of the layout or the live release, as the console reads it outside the layout file. */
export const layoutServerFactsSchema = z.object({
	name: z.string(),
	/** A DigitalOcean droplet answers to this server's name or tag. */
	droplet: z.boolean(),
	/** Its private address from DigitalOcean: shown in the console only, never written to git. */
	privateIp: z.string().nullable(),
	/** From its agent, in percent; null until its agent sends. */
	cpu: z.number().nullable(),
	ram: z.number().nullable(),
	diskFreeGb: z.number().nullable(),
	/** The data parts its agent sees running, and the version each runs (`redis 8.8.4`). */
	running: z.array(z.object({ part: layoutDataPartSchema, version: z.string() })),
});
export type LayoutServerFacts = z.infer<typeof layoutServerFactsSchema>;

/** The seven steps of moving a data part (brief A6; scripts/deploy/move-part.sh), by the words its log starts with. */
export const LAYOUT_MOVE_STEPS = [
	{ key: 'check', word: 'Check' },
	{ key: 'backup', word: 'Back up' },
	{ key: 'copy', word: 'Copy' },
	{ key: 'verify', word: 'Verify' },
	{ key: 'switch', word: 'Switch' },
	{ key: 'watch', word: 'Watch' },
	{ key: 'keep', word: 'Keep' },
] as const;
export const layoutMoveStepSchema = z.object({
	key: z.enum(['check', 'backup', 'copy', 'verify', 'switch', 'watch', 'keep']),
	state: z.enum(['done', 'now', 'todo', 'failed']),
	/** The log's own words after the step's name, once the log can be read. */
	words: z.string(),
	/** When the step began (ISO), from the log. */
	at: z.string().nullable(),
});
export type LayoutMoveStep = z.infer<typeof layoutMoveStepSchema>;

/** The Deploy workflow's move actions, by their run names (`Move production · redis · main`). */
export const LAYOUT_MOVE_ACTIONS = ['move', 'undo-move', 'remove-old-copy'] as const;
export const layoutMoveRunSchema = z.object({
	id: z.number().int(),
	url: z.string(),
	action: z.enum(LAYOUT_MOVE_ACTIONS),
	part: layoutDataPartSchema,
	status: z.string(),
	conclusion: z.string().nullable(),
	createdAt: z.string(),
	/** Waiting for the owner's approval on its GitHub environment. */
	waiting: z.boolean(),
	/** Where the part comes from and goes to, once the log names them. */
	from: z.string().nullable(),
	to: z.string().nullable(),
	steps: z.array(layoutMoveStepSchema),
	/** The log's last FAILED line, when the run stopped. */
	failure: z.string().nullable(),
	/**
	 * The run's Put back step (deploy.yml "Move · Put back"), which runs after a failure or a stop: under way, done or
	 * failed, and when it began; null while it has not run.
	 */
	putBack: z
		.object({ state: z.enum(['now', 'done', 'failed']), at: z.string().nullable() })
		.nullable()
		.default(null),
});
export type LayoutMoveRun = z.infer<typeof layoutMoveRunSchema>;

/** An old copy kept stopped after a move: undo it, or remove it from day 7 (brief A6). */
export const layoutKeptSchema = z.object({
	part: layoutDataPartSchema,
	from: z.string(),
	to: z.string(),
	movedAt: z.string(),
	removableAt: z.string(),
	/** The old copy's data on its server, in GB, from that server's agent (its Docker volumes). */
	sizeGb: z.number().nullable().default(null),
});
export type LayoutKept = z.infer<typeof layoutKeptSchema>;

/** A move waiting for its hour (Redis's quietest hour from last week). */
export const layoutScheduledSchema = z.object({ part: layoutDataPartSchema, to: z.string(), at: z.string() });
export type LayoutScheduled = z.infer<typeof layoutScheduledSchema>;

/** Everything Run › Layout shows for one environment. */
export const layoutViewSchema = z.object({
	environment: z.string(),
	label: z.string(),
	target: layoutEnvironmentSchema,
	/** The branch its layout file is read from, and its pull requests go into. */
	branch: z.string(),
	/** The newest live release (its tag) and when it went live. */
	live: z.object({ release: z.string(), at: z.string() }).nullable(),
	plan: layoutPlanAnswerSchema,
	servers: z.array(layoutServerFactsSchema),
	/** Each data part's size where the console could read it, in GB. */
	dataGb: z.record(z.string(), z.number()),
	/** The version this branch runs of each data part (`meilisearch v1.16.0`), from its parts file. */
	versions: z.record(z.string(), z.string()),
	moves: z.array(layoutMoveRunSchema),
	kept: z.array(layoutKeptSchema),
	scheduled: z.array(layoutScheduledSchema),
	/**
	 * Whether the shop and checkout answer now, from the agents' containers (the shop's and the API's health); null
	 * while no agent of this environment sends.
	 */
	shop: z.object({ shop: z.boolean(), checkout: z.boolean() }).nullable().default(null),
	/** The quietest hour of last week's traffic (`Tue 03:00`, the next one as ISO), or null with no figures yet. */
	quiet: z.object({ label: z.string(), at: z.string() }).nullable(),
	/** When the branch's layout file was last saved (its newest commit, ISO), or null without one. */
	saved: z.string().nullable().default(null),
	/** The 30-minute watch of the move under way, once its switch has finished (round-7 brief part C). */
	watch: layoutWatchSchema.nullable().default(null),
});
export type LayoutView = z.infer<typeof layoutViewSchema>;

/** A rearranged layout to plan. */
export const layoutDraftSchema = z.object({ layout: layoutFileSchema });
export type LayoutDraft = z.infer<typeof layoutDraftSchema>;

/** Save layout · device check: the layout (with any warning accepted in writing) and the device check. */
export const layoutSaveSchema = z.object({ pin, layout: layoutFileSchema });
export type LayoutSave = z.infer<typeof layoutSaveSchema>;

/** Move a part…: which data part, to which server, now or at the quietest hour, after the device check. */
export const layoutMoveSchema = z.object({
	pin,
	part: layoutDataPartSchema,
	to: z.string().regex(/^[a-z](?:[a-z0-9-]{0,46}[a-z0-9])?$/),
	when: z.enum(['now', 'quiet']),
});
export type LayoutMove = z.infer<typeof layoutMoveSchema>;

/** Undo move · PIN, and Remove old copy · PIN. */
export const layoutCopySchema = z.object({ pin, part: layoutDataPartSchema });
export type LayoutCopy = z.infer<typeof layoutCopySchema>;

/** Stop and put back: the move run to stop, while that is still safe. */
export const layoutStopSchema = z.object({ pin, runId: z.number().int().positive() });
export type LayoutStop = z.infer<typeof layoutStopSchema>;

/** What a write did, and where to see it (the pull request, the workflow run). */
export const layoutDoneSchema = z.object({ message: z.string(), url: z.string().nullable() });
export type LayoutDone = z.infer<typeof layoutDoneSchema>;

/** A layout's server name (scripts/deploy/layout/layout.mjs SERVER_NAME). */
export const layoutServerNameSchema = z.string().regex(/^[a-z](?:[a-z0-9-]{0,46}[a-z0-9])?$/);

/**
 * A layout server's SSH name through its own Cloudflare tunnel (each layout server has its own tunnel, brief A8):
 * `ssh-<environment>-<server>.<zone>`, beside today's one server's `ssh-<environment>.<zone>` (sshHostOf).
 */
export const layoutSshHostOf = (environment: string, server: string, zone: string) =>
	`ssh-${environment}-${server}.${zone}`;

/** A new layout server's keys (deploy key, host key) made on the Mac and saved in /servers/<server>: device check. */
export const layoutServerKeysSchema = z.object({ pin });
export type LayoutServerKeys = z.infer<typeof layoutServerKeysSchema>;

/** What was saved (names only) and the public halves the create job puts in the server's first boot. */
export const layoutServerKeysAnswerSchema = z.object({
	folder: z.string(),
	saved: z.array(z.string()),
	sshHost: z.string(),
	knownHosts: z.string(),
	deployPublicKey: z.string(),
	hostPublicKey: z.string(),
});
export type LayoutServerKeysAnswer = z.infer<typeof layoutServerKeysAnswerSchema>;
