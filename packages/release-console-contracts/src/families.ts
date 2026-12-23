/**
 * The screen families' live pictures (Servers Anywhere brief R2, desktop carousel frames 9 to 13): what the console
 * API reads for DigitalOcean › Droplets (the honeycomb and the rings), DigitalOcean › Networking (the VPC live map),
 * Cloudflare › Analytics (the hourly chart and the origin's heartbeat) and GitHub › Pipelines (the job lane and the
 * branch rings). Every figure is read from the vendor, the agents or the layout; a figure nothing measures is null.
 */
import { z } from 'zod';

import { vendorAnswer } from './projects.js';

/* ----- DigitalOcean › Droplets ----- */

/** One droplet's figures now: CPU and memory in percent, and its server's open alerts. */
export const dropletFigureSchema = z.object({
	id: z.number().int(),
	/** Its environment's name: the console's tag, its layout tag or its name; null when nothing says. */
	environment: z.string().nullable(),
	/** From its server's agent when one sends, else DigitalOcean's monitoring; null while nothing measured it. */
	cpu: z.number().nullable(),
	ram: z.number().nullable(),
	from: z.enum(['agent', 'monitoring']).nullable(),
	/** Alerts open now for the server its agent watches. */
	alerts: z.number().int().min(0),
});
export type DropletFigure = z.infer<typeof dropletFigureSchema>;
export const dropletFiguresAnswerSchema = vendorAnswer(z.array(dropletFigureSchema));

/* ----- DigitalOcean › Networking ----- */

/** A box on the VPC map: a load balancer, a server (droplet) or a peered network in another region. */
export const netNodeSchema = z.object({
	key: z.string(),
	kind: z.enum(['balancer', 'server', 'peer']),
	/** The layout's server name (else the droplet's), the load balancer's name, or the peer network's region. */
	name: z.string(),
	/** Its private address in the VPC (servers; a balancer's own address), or null. Shown in the console only. */
	address: z.string().nullable(),
	/** What a server runs: the parts its agent sees, else the layout's; data-only servers are drawn apart. */
	parts: z.array(z.string()),
	data: z.boolean(),
	/** Memory at 85% or more, or an alert open now (its agent's). */
	hot: z.boolean(),
	/** Its agent sends now. */
	live: z.boolean(),
});
export type NetNode = z.infer<typeof netNodeSchema>;

/** A line on the map: traffic from one box to another. */
export const netFlowSchema = z.object({
	/** A box's key; a peering's is the VPC's own id (the peering joins the whole network). */
	from: z.string(),
	to: z.string(),
	/** web: a load balancer to a server; app: server to server; data: to a database part; peering: VPC peering. */
	kind: z.enum(['web', 'app', 'data', 'peering']),
	/** The parts it carries (`mongo`, `api`). */
	parts: z.array(z.string()),
	/** Open connections now, from the sending server's agent; null when no agent there measures it. */
	connections: z.number().int().nullable(),
	/** A load balancer's requests a second (DigitalOcean's monitoring, last minute); null when not measured. */
	perSecond: z.number().nullable(),
});
export type NetFlow = z.infer<typeof netFlowSchema>;

/** One VPC with something in it. */
export const netVpcSchema = z.object({
	id: z.string(),
	name: z.string(),
	region: z.string(),
	range: z.string(),
	/** The environment its servers belong to, when they say. */
	environment: z.string().nullable(),
	/** The Cloud Firewalls on its servers and their rules (inbound and outbound); null when none applies. */
	firewall: z.object({ names: z.array(z.string()), rules: z.number().int().min(0) }).nullable(),
	nodes: z.array(netNodeSchema),
	flows: z.array(netFlowSchema),
	/** An agent in it sends now. */
	live: z.boolean(),
});
export type NetVpc = z.infer<typeof netVpcSchema>;
export const networkMapSchema = z.object({ vpcs: z.array(netVpcSchema) });
export type NetworkMap = z.infer<typeof networkMapSchema>;
export const networkMapAnswerSchema = vendorAnswer(networkMapSchema);

/* ----- Cloudflare › Analytics ----- */

/** One hour of the domain's traffic from Cloudflare's analytics, `t` in seconds. */
export const edgeHourSchema = z.object({
	t: z.number().int(),
	requests: z.number().int().min(0),
	cached: z.number().int().min(0),
	threats: z.number().int().min(0),
	/** Answers of 500 to 599 at the edge: the origin failing, or Cloudflare unable to reach it (52x). */
	errors: z.number().int().min(0),
});
export type EdgeHour = z.infer<typeof edgeHourSchema>;
/** The last 60 hours, oldest first (an hour with no traffic is missing). */
export const edgeHoursSchema = z.object({ zone: z.string(), hours: z.array(edgeHourSchema) });
export type EdgeHours = z.infer<typeof edgeHoursSchema>;
export const edgeHoursAnswerSchema = vendorAnswer(edgeHoursSchema);

/* ----- GitHub › Pipelines ----- */

export const pipelineRunSchema = z.object({
	id: z.number().int(),
	name: z.string(),
	branch: z.string(),
	event: z.string(),
	status: z.string(),
	conclusion: z.string().nullable(),
	/** The pull request it checks, when it runs for one. */
	pullRequest: z.number().int().nullable(),
	startedAt: z.string(),
	updatedAt: z.string(),
	url: z.string(),
});
export type PipelineRun = z.infer<typeof pipelineRunSchema>;
export const pipelineJobSchema = z.object({
	name: z.string(),
	status: z.string(),
	conclusion: z.string().nullable(),
	startedAt: z.string().nullable(),
	completedAt: z.string().nullable(),
	/** Its steps, and how many have finished. */
	steps: z.number().int().min(0),
	stepsDone: z.number().int().min(0),
});
export type PipelineJob = z.infer<typeof pipelineJobSchema>;
/** The latest runs, newest first, and the jobs of the run on the lane (the newest running one, else the newest). */
export const pipelinesViewSchema = z.object({
	runs: z.array(pipelineRunSchema),
	lane: z.object({ run: pipelineRunSchema, jobs: z.array(pipelineJobSchema) }).nullable(),
	defaultBranch: z.string().nullable(),
});
export type PipelinesView = z.infer<typeof pipelinesViewSchema>;
export const pipelinesViewAnswerSchema = vendorAnswer(pipelinesViewSchema);
