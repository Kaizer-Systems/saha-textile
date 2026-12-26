import { Inject, Injectable } from '@nestjs/common';
import {
	type CloudCell,
	type CloudChangeRow,
	DESTROY_STEPS,
	type ProductField,
	type ProductFieldValue,
	type ProductForm,
	type ProductWrite,
	type Repository,
	type ServerTarget,
	layoutFileSchema,
	pickedWords,
	serverTargetOf,
	startServerDeploySchema,
} from '@saha-textile/release-console-contracts';

import type { CloudRoute } from './cloud-routes.js';
import { BalancingDescriber } from '../balancing/balancing-describe.js';
import type { AllowanceStep } from '../layouts/layout-edges.js';
import { LayoutsService, switchedMove } from '../layouts/layouts.service.js';
import { dnsRecordOf } from '../products/cf-zone.js';
import { variableOf } from '../products/gh-more.js';
import type { ProductCtx } from '../products/kit.js';
import { ProductsService } from '../products/products.service.js';
import { PRODUCT_SCREENS } from '../products/registry.js';
import { approvalOf, pipelineStartOf, rerunOf, rollbackFastOf, rollbackTagOf } from '../products/ship.js';
import { placeOf } from '../projects/freezes.js';
import { ProjectsService } from '../projects/projects.service.js';
import { NotReady, deployWhat, serverEnvironment } from '../projects/server-deploy.controller.js';
import { zoneFor } from '../vendors/cf-writes.js';
import { serverDeployView } from '../vendors/github-deploys.js';
import { VendorError, getJson, rec, str } from '../vendors/http.js';

export type CloudVendor = 'Cloudflare' | 'DigitalOcean';

/** What a cloud change does, from the route's own request and what the vendor holds now. */
export interface Described {
	/** Who the change lands with, the push's title: Cloudflare, DigitalOcean, or a data move's environment. */
	vendor: string;
	rows: CloudChangeRow[];
	where: string;
	means: string;
	/** For a push with names on: "<record>: <change>". */
	named: string;
	/** For a push with names off: generic words. */
	generic: string;
	/** The dialog's title when the change names its target ("Save record · ftp.sahatextile.com"), else none. */
	title?: string;
	/** Shorter rows for a phone's sheet, where the change has them. */
	phoneRows?: CloudChangeRow[];
	/** The repository it belongs to, for the push's link to the audit (the first one for a project-wide change). */
	project: string;
	repo: string | null;
}

const text = (t: string): CloudCell => ({ text: t, chip: null });
const chip = (t: string, tone: NonNullable<CloudCell['chip']>): CloudCell => ({ text: t, chip: tone });
const UNCHANGED = text('unchanged');
const NONE = text('—');
const row = (label: string, now: CloudCell, after: CloudCell): CloudChangeRow => ({ label, now, after });
/** A proxy switch's cell: proxied glows amber (Cloudflare's orange), DNS only is grey (G-18). */
const proxy = (on: boolean): CloudCell => (on ? chip('proxied', 'a') : chip('DNS only', 'm'));
const ttlWords = (v: unknown): string => (Number(v) === 1 ? 'automatic' : `${String(v)} s`);
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
/** The data services whose restart pauses the shop (Q12 A). */
const DATA_SERVICES = ['mongo', 'redis', 'search'];
const cut = (s: string): string => (s.length > 80 ? `${s.slice(0, 79)}…` : s);

/**
 * GitHub forms that start, steer or approve a deploy (owner msg 64, "Cover them all"), by screen and form, with the
 * words a table names them by when GitHub cannot be read. Every workflow changes a server: Deploy tools redeploys the
 * console itself (review R5 item 7).
 */
const GITHUB_FORMS: Record<string, string> = {
	'approvals/pin': 'Release approval',
	'rollback/fast': 'Roll back',
	'rollback/confirm': 'Deploy an older version',
	'pipeline/start': 'Workflow start',
	'pipeline/rerun': 'Failed jobs run again',
	'secrets/variables': 'Actions variable',
};

/** A product form's request as its send reads it: the PIN and the typed name are not part of what it changes. */
const writeOf = (body: Record<string, unknown>): ProductWrite => ({
	pin: '000000',
	confirm: '',
	id: typeof body['id'] === 'string' ? body['id'] : null,
	values: rec(body['values']) as ProductWrite['values'],
});

/** A release step as Live deploy's start or a Ship form asks for it (deployWhat's words). */
interface ReleaseAsk {
	action: 'deploy' | 'rollback';
	tag?: string | undefined;
	/** The branch or ref a deploy takes. */
	ref: string;
	rotate: boolean;
	restartDatabase: boolean;
	allowBlank: string[];
}

/** Each rule's sources the layout adds to a firewall, in words ("tcp 6379 from saha-textile-staging-web"). */
function allowancesAdded(existing: AllowanceStep['existing'], body: Record<string, unknown>): string[] {
	const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
	const keyOf = (rule: Record<string, unknown>) => `${str(rule['protocol'])} ${str(rule['ports'])}`.trim();
	const had = new Map((existing?.inbound_rules ?? []).map((rule) => [keyOf(rule), rec(rule['sources'])]));
	const out: string[] = [];
	for (const raw of list(body['inbound_rules'])) {
		const rule = rec(raw);
		const was = had.get(keyOf(rule)) ?? {};
		const from = rec(rule['sources']);
		const fresh = (side: string) => list(from[side]).filter((x) => !list(was[side]).includes(x));
		const addresses = fresh('addresses');
		const words = [
			...fresh('tags').map(String),
			...fresh('droplet_ids').map((id) => `droplet ${String(id)}`),
			...(addresses.length > 1 ? [`${addresses.length} addresses`] : addresses.map(String)),
		];
		if (words.length) out.push(`${keyOf(rule)} from ${words.join(', ')}`);
	}
	return out;
}

/** A field's value in words: never a secret's. */
function valueWords(f: Pick<ProductField, 'type' | 'options'>, v: ProductFieldValue | null | undefined): string {
	if (v === null || v === undefined || v === '') return '—';
	if (f.type === 'secret') return 'hidden';
	if (typeof v === 'boolean') return v ? 'on' : 'off';
	if (Array.isArray(v))
		return v.length ? v.map((x) => f.options.find((o) => o.value === x)?.label ?? x).join(', ') : 'none';
	const s = String(v);
	const label = f.options.find((o) => o.value === s)?.label ?? s;
	return label.length > 80 ? `${label.slice(0, 79)}…` : label;
}

/** The environment a host name belongs to: the one whose domain it is or ends with, the longest first. */
export function environmentOf(repo: Repository, host: string): Repository['environments'][number] | null {
	const h = host.toLowerCase().replace(/\.$/, '');
	let best: { env: Repository['environments'][number]; len: number } | null = null;
	for (const env of repo.environments)
		for (const d of env.domains) {
			const dom = d.toLowerCase();
			const hit = h === dom || h.endsWith(`.${dom}`);
			if (hit && (!best || dom.length > best.len)) best = { env, len: dom.length };
		}
	return best?.env ?? null;
}

/**
 * Describes each cloud change before it is confirmed on the console's server (part A): the Now / After rows built
 * from the route's own request and the vendor's current values (read with the narrow read key), where it lands and
 * what it means. A read that fails leaves Now as "—"; the change can still be confirmed, with what it sends.
 */
@Injectable()
export class CloudDescriber {
	constructor(
		@Inject(ProductsService) private readonly products: ProductsService,
		@Inject(ProjectsService) private readonly projects: ProjectsService,
		@Inject(LayoutsService) private readonly layouts: Pick<LayoutsService, 'view' | 'saveEffects'>,
		@Inject(BalancingDescriber) private readonly balancing: Pick<BalancingDescriber, 'describe'>,
	) {}

	/**
	 * Whether the safeguard covers this route: a product form only on a DigitalOcean or Cloudflare screen, or one of
	 * GitHub's forms that start, steer or approve a deploy (owner msgs 62 and 64).
	 */
	applies(route: CloudRoute): boolean {
		if (route.kind !== 'product') return true;
		const [, , screen, form] = route.params;
		const vendor = PRODUCT_SCREENS[screen as string]?.vendor;
		return vendor === 'cloudflare' || vendor === 'digitalocean' || Object.hasOwn(GITHUB_FORMS, `${screen}/${form}`);
	}

	describe(route: CloudRoute, body: Record<string, unknown>): Promise<Described> {
		const [p, r] = route.params as [string, string];
		switch (route.kind) {
			case 'product':
				return this.product(p, r, route.params[2] as string, route.params[3] as string, body);
			case 'destroy':
				return this.destroy(p, r, body);
			case 'origin-pulls':
				return Promise.resolve(this.originPulls(p, r, route.params[3] as string));
			case 'move':
			case 'undo':
			case 'remove-old':
				return this.dataMove(route.kind, p, r, route.params[2] as string, body);
			case 'restart':
			case 'restart-review':
				return Promise.resolve(this.restart(route.kind, p, r, route.params[2] as string, body));
			case 'deploy-review':
				return this.deployReview(p, r, route.params[2] as string, body);
			case 'deploy':
				return this.deployStart(p, r, route.params[2] as string, body);
			case 'layout-save':
				return this.layoutSave(p, r, route.params[2] as string, body);
			case 'traffic':
			case 'traffic-review':
			case 'rotation':
			case 'rotation-review':
			case 'scale':
			case 'scale-review':
				return this.balancing.describe(route.kind, p, r, route.params[2] as string, body);
			default:
				return Promise.resolve(this.ssh(p, body));
		}
	}

	private async product(
		p: string,
		r: string,
		screen: string,
		formKey: string,
		body: Record<string, unknown>,
	): Promise<Described> {
		if (Object.hasOwn(GITHUB_FORMS, `${screen}/${formKey}`)) return this.github(p, r, `${screen}/${formKey}`, body);
		const vendor: CloudVendor = PRODUCT_SCREENS[screen]?.vendor === 'cloudflare' ? 'Cloudflare' : 'DigitalOcean';
		const id = typeof body['id'] === 'string' ? body['id'] : null;
		const values = rec(body['values']) as Record<string, ProductFieldValue>;
		const read = await this.products.form(p, r, screen, formKey, id).catch(() => null);
		const form = read?.state === 'ok' && read.data.type === 'form' ? read.data.form : null;
		if (screen === 'dns' && form && ['edit', 'add', 'destroy'].includes(formKey))
			return this.dns(p, r, formKey, form, values);
		return this.generic(vendor, p, r, form, formKey, values);
	}

	/** Any other form: each field, Now from the vendor, After from the request; what changes first. */
	private generic(
		vendor: CloudVendor,
		p: string,
		r: string,
		form: ProductForm | null,
		formKey: string,
		values: Record<string, ProductFieldValue>,
	): Described {
		const fields: Pick<ProductField, 'key' | 'label' | 'type' | 'options' | 'value'>[] =
			form?.fields ??
			// Without the form, a typed word may be a password or a token: it is never shown (review R5 F6).
			Object.keys(values).map((key) => ({
				key,
				label: key,
				type: typeof values[key] === 'string' ? ('secret' as const) : ('text' as const),
				options: [],
				value: null,
			}));
		const changed: CloudChangeRow[] = [];
		const same: CloudChangeRow[] = [];
		for (const f of fields) {
			const now = form ? valueWords(f, f.value) : '—';
			const sent = Object.hasOwn(values, f.key);
			const after =
				f.type === 'secret'
					? values[f.key]
						? 'a new value · hidden'
						: now
					: valueWords(f, sent ? values[f.key] : f.value);
			if (sent && after !== now) changed.push(row(f.label, text(now), text(after)));
			else same.push(row(f.label, text(now), UNCHANGED));
		}
		const title = form?.title ?? formKey;
		const what = changed.map((c) => c.label);
		const means = [
			form?.danger ? 'it cannot be undone' : null,
			form?.cost ? `it costs ${form.cost}` : null,
			...(form?.notes ?? []).filter((n) => n.tone === 'red' || n.tone === 'amber').map((n) => n.text),
		].filter((m): m is string => m !== null);
		return {
			vendor,
			rows: [...changed, ...same].slice(0, 8),
			where: `${vendor} · ${title}`,
			means:
				means.join('; ') ||
				(what.length
					? `${what.join(', ')} change${what.length === 1 ? 's' : ''} on ${vendor}; everything else stays as it is`
					: `${title} on ${vendor}`),
			named: `${title}: ${what.length ? what.join(', ') : (form?.submit ?? formKey).toLowerCase()}`,
			generic: `A ${vendor} setting was changed from another device.`,
			project: p,
			repo: r,
		};
	}

	/** Cloudflare › DNS: the record, its content and its proxy, as A-D1 draws them. */
	private async dns(
		p: string,
		r: string,
		formKey: string,
		form: ProductForm,
		values: Record<string, ProductFieldValue>,
	): Promise<Described> {
		const now = new Map(form.fields.map((f) => [f.key, f.value]));
		const ctx = await this.products.readContext(p, r, 'cloudflare');
		const zones = ctx.state === 'ok' ? ctx.data.zones : [];
		const { repo } = this.projects.repository(p, r);
		const at = (host: string) => {
			const zone = zoneFor(host, zones);
			return ['Cloudflare', zone ? `zone ${zone}` : null, environmentOf(repo, host)?.label ?? null]
				.filter((w): w is string => w !== null)
				.join(' · ');
		};
		const base = { vendor: 'Cloudflare' as const, project: p, repo: r };
		if (formKey === 'destroy') {
			const name = form.confirmName ?? '';
			return {
				...base,
				rows: [row('Record', text(name), chip('deleted', 'r'))],
				where: at(name),
				means: form.notes[0]?.text ?? `${name} stops answering at once`,
				named: `${name}: deleted`,
				generic: 'A DNS record was deleted from another device.',
				title: `${form.submit} · ${name}`,
			};
		}
		let sent: ReturnType<typeof dnsRecordOf>;
		try {
			// The sender's own reading of the request (review R5 F5): what the table says is what Cloudflare gets.
			sent = dnsRecordOf(writeOf({ values }));
		} catch (err) {
			return {
				...base,
				rows: [row('Record', NONE, chip('refused', 'r'))],
				where: 'Cloudflare · DNS',
				means: `nothing changes: ${(err as VendorError).message}`,
				named: 'DNS: refused',
				generic: 'A DNS change was refused.',
				title: form.submit,
			};
		}
		const { type, name: given, content, proxied, ttl } = sent;
		if (formKey === 'add') {
			const zone = zones[0] ?? '';
			const host = given === '@' || given === '' ? zone : given.includes('.') ? given : `${given}.${zone}`;
			return {
				...base,
				rows: [
					row('Record', NONE, text(`${type} ${host}`)),
					row('Content', NONE, text(content)),
					row('Proxy', NONE, proxy(proxied)),
				],
				where: at(host),
				means: `${host} starts answering with ${content}${proxied ? ', through Cloudflare' : ''}`,
				named: `${host}: added`,
				generic: 'A DNS record was added from another device.',
				title: `${form.submit} · ${host}`,
			};
		}
		const wasType = str(now.get('type'));
		const wasName = str(now.get('name'));
		const wasContent = str(now.get('content'));
		const wasProxied = now.get('proxied') === true;
		const rows: { row: CloudChangeRow; changed: boolean; words: string; means: string }[] = [
			{
				row: row('Proxy', proxy(wasProxied), proxied === wasProxied ? UNCHANGED : proxy(proxied)),
				changed: proxied !== wasProxied,
				words: proxied ? 'proxy on' : 'proxy off',
				means: proxied
					? `Cloudflare hides the origin server’s address for ${given} and caches it`
					: `anyone can look up the origin server’s address for ${given}; Cloudflare stops caching it`,
			},
			{
				row: row(
					'Record',
					text(`${wasType} ${wasName}`),
					type === wasType && given === wasName ? UNCHANGED : text(`${type} ${given}`),
				),
				changed: type !== wasType || given !== wasName,
				words: 'record changed',
				means: `the record answers as ${type} ${given}`,
			},
			{
				row: row('Content', text(wasContent), content === wasContent ? UNCHANGED : text(content)),
				changed: content !== wasContent,
				words: 'content changed',
				means: `${given} answers with ${content} instead of ${wasContent}`,
			},
			{
				row: row('TTL', text(ttlWords(now.get('ttl'))), text(ttlWords(ttl))),
				changed: ttl !== Number(now.get('ttl')),
				words: 'TTL changed',
				means: `resolvers keep its answer for ${ttlWords(ttl)}`,
			},
		];
		const changed = rows.filter((x) => x.changed);
		const kept = rows.filter((x) => !x.changed && x.row.label !== 'TTL');
		return {
			...base,
			rows: [...changed, ...kept].map((x) => x.row),
			where: at(wasName),
			means: changed.length
				? changed.map((x) => x.means).join('; ')
				: 'nothing changes: the record is sent as it is',
			named: `${wasName}: ${changed.length ? changed.map((x) => x.words).join(', ') : 'saved unchanged'}`,
			generic: 'A DNS record was changed from another device.',
			title: `${form.submit} · ${wasName}`,
		};
	}

	/** Destroy a droplet: its name and what goes with it (the destroy steps), read with the DigitalOcean read key. */
	private async destroy(p: string, r: string, body: Record<string, unknown>): Promise<Described> {
		const id = Number(body['dropletId']);
		const ctx = await this.products.readContext(p, r, 'digitalocean');
		const droplet =
			ctx.state === 'ok'
				? rec(
						rec(
							(
								await getJson(`https://api.digitalocean.com/v2/droplets/${id}`, ctx.data.key).catch(
									() => null,
								)
							)?.body,
						)['droplet'],
					)
				: {};
		const name = str(droplet['name'], `droplet ${id}`);
		const region = str(rec(droplet['region'])['slug']);
		const env = this.projects.envTags(p, r)[`do:droplet:${id}`];
		const label = this.projects.repository(p, r).repo.environments.find((e) => e.name === env)?.label ?? null;
		return {
			vendor: 'DigitalOcean',
			rows: [row('Droplet', text(name), chip('destroyed', 'r'))],
			where: ['DigitalOcean', region || null, label].filter((w): w is string => w !== null).join(' · '),
			means: DESTROY_STEPS.map(([, words]) => words).join('; '),
			named: `${name}: destroyed`,
			generic: 'A server was destroyed from another device.',
			project: p,
			repo: r,
		};
	}

	/** Reachable › Turn origin pulls on again: Cloudflare shows the origin its certificate again. */
	private originPulls(p: string, r: string, env: string): Described {
		const { repo } = this.projects.repository(p, r);
		const e = repo.environments.find((x) => x.name === env);
		const zone = repo.edge.find((x) => x.vendor === 'cloudflare')?.zones?.[0] ?? null;
		return {
			vendor: 'Cloudflare',
			rows: [row('Authenticated origin pulls', chip('off', 'm'), chip('on', 'g'))],
			where: ['Cloudflare', zone ? `zone ${zone}` : null, e?.label ?? env]
				.filter((w): w is string => w !== null)
				.join(' · '),
			means: 'Cloudflare shows the origin its client certificate again; the origin refuses requests that do not come through Cloudflare',
			named: `${e?.label ?? env}: origin pulls on`,
			generic: 'A Cloudflare setting was changed from another device.',
			project: p,
			repo: r,
		};
	}

	/** Who may sign in over SSH: every server's Access rule follows the list. */
	private ssh(p: string, body: Record<string, unknown>): Described {
		const project = this.projects.project(p);
		const before = project.sshEmails;
		const after = Array.isArray(body['emails']) ? body['emails'].map(String) : [];
		const added = after.filter((e) => !before.includes(e));
		const removed = before.filter((e) => !after.includes(e));
		const same = added.length === 0 && removed.length === 0;
		return {
			vendor: 'Cloudflare',
			rows: [
				row(
					'Who may sign in over SSH',
					text(before.join(', ') || '—'),
					same ? UNCHANGED : text(after.join(', ')),
				),
			],
			where: `Cloudflare · Access · every server of ${project.name}`,
			means: same
				? 'nobody is added or removed'
				: [
						added.length ? `${added.join(', ')} can sign in over SSH` : null,
						removed.length ? `${removed.join(', ')} no longer can` : null,
					]
						.filter((w): w is string => w !== null)
						.join('; '),
			named: `SSH list: ${plural(after.length, 'person')}`.replace('persons', 'people'),
			generic: 'Who may sign in over SSH was changed from another device.',
			project: p,
			repo: project.repositories[0]?.id ?? null,
		};
	}

	/**
	 * Run › Layout's data moves (owner, 7 Dec): the part, the server it serves from now and after, when, read from the
	 * layout the live release runs, its kept old copy and its running move.
	 */
	private async dataMove(
		kind: 'move' | 'undo' | 'remove-old',
		p: string,
		r: string,
		env: string,
		body: Record<string, unknown>,
	): Promise<Described> {
		const view = await this.layouts.view(p, r, env).catch(() => null);
		const data = view?.state === 'ok' ? view.data : null;
		const part = str(body['part']);
		const label = data?.label ?? env;
		const live =
			Object.entries(data?.plan.previous?.servers ?? {}).find(([, s]) => s.parts.includes(part as never))?.[0] ??
			null;
		const kept = data?.kept.find((k) => k.part === part) ?? null;
		// The run Undo stops is the handler's own (review R5 F10): a move whose switch has begun; else the kept copy.
		const running = switchedMove(data?.moves ?? [], part);
		const base = { vendor: label, project: p, repo: r };
		if (kind === 'move') {
			const to = str(body['to']);
			const quiet = body['when'] === 'quiet';
			return {
				...base,
				rows: [
					row(`${part} serves from`, text(live ?? '—'), text(to)),
					row(
						'When',
						NONE,
						text(
							quiet
								? `the quietest hour${data?.quiet ? ` · ${data.quiet.label}` : ''}`
								: 'now, once GitHub approves',
						),
					),
					row('Old copy', NONE, text(`kept on ${live ?? 'its server'} for 7 days`)),
				],
				where: `${label} · the Deploy workflow on ${live ?? 'its server'} and ${to}`,
				means: `${part} is copied to ${to} and switched over, then watched for 30 minutes; a worse line puts it back by itself`,
				named: `${part}: ${live ?? '—'} → ${to}`,
				generic: 'A data move was started from another device.',
			};
		}
		const back = running?.from ?? kept?.from ?? '—';
		if (kind === 'undo')
			return {
				...base,
				rows: [row(`${part} serves from`, text(running?.to ?? kept?.to ?? '—'), text(`back to ${back}`))],
				where: `${label} · the Deploy workflow on ${back}`,
				means: running
					? `the running move stops and its Put back step puts ${part} back on ${back}`
					: `the kept copy on ${back} starts again and ${part}’s name points back to it`,
				named: `${part}: back to ${back}`,
				generic: 'A data move was undone from another device.',
			};
		const from = kept?.from ?? '—';
		return {
			...base,
			rows: [row('Old copy', text(`${part} on ${from}`), chip('removed', 'r'))],
			where: `${label} · the Deploy workflow on ${from}`,
			means: `the old ${part} copy on ${from} is deleted with its data; Undo move is no longer possible`,
			named: `${part}: old copy on ${from} removed`,
			generic: 'An old data copy was removed from another device.',
		};
	}

	/** The environment's own words for itself ("Staging"), or its name. */
	private labelOf(p: string, r: string, env: string): string {
		return this.projects.repository(p, r).repo.environments.find((e) => e.name === env)?.label ?? env;
	}

	/** A restart on a server (Q12 A: a data service pauses the shop), or its approval on the GitHub environment. */
	private restart(
		kind: 'restart' | 'restart-review',
		p: string,
		r: string,
		env: string,
		body: Record<string, unknown>,
	): Described {
		const label = this.labelOf(p, r, env);
		const part = str(body['part']);
		const server = str(body['server']);
		const pauses = DATA_SERVICES.includes(part) ? ` (the shop pauses while ${part} restarts)` : '';
		const base = {
			vendor: label,
			project: p,
			repo: r,
			where: `${label} · ${server} · the Deploy workflow’s restart`,
		};
		if (kind === 'restart')
			return {
				...base,
				rows: [row('Container', text(`${part} running on ${server}`), text(`${part} restarted${pauses}`))],
				means: `${part} on ${server} stops and starts again${pauses}${/prod/i.test(env) ? '; GitHub asks for your approval first' : ''}`,
				named: `${part} on ${server}: restart started`,
				generic: 'A container restart was started from another device.',
			};
		const approve = body['approve'] === true;
		return {
			...base,
			rows: [
				row(
					`Restart of ${part} on ${server}`,
					text('waiting for approval'),
					approve ? chip('approved', 'g') : chip('rejected', 'r'),
				),
			],
			means: approve
				? `GitHub runs the restart: ${part} on ${server} stops and starts again${pauses}`
				: 'the restart does not run',
			named: `${part} on ${server}: restart ${approve ? 'approved' : 'rejected'}`,
			generic: `A restart was ${approve ? 'approved' : 'rejected'} from another device.`,
		};
	}

	/**
	 * Approving (or rejecting) a deploy waiting on its GitHub environment, from Live deploy: the live release, the
	 * run's commit and how many changes it brings, read from GitHub with the repository's key.
	 */
	private async deployReview(p: string, r: string, env: string, body: Record<string, unknown>): Promise<Described> {
		const label = this.labelOf(p, r, env);
		const runId = Number(body['runId']);
		const approve = body['approve'] === true;
		const seen = await serverEnvironment(this.projects as ProjectsService, p, r, env)
			.then(async (c) => {
				const repository = c.repo.sourceCode.repository;
				const v = await serverDeployView(
					repository,
					c.env.name,
					c.target,
					c.key,
					undefined,
					c.env.branch || undefined,
				);
				const live = v.tags[0] ?? null;
				const commit = v.run?.id === runId ? v.run.commit : null;
				const compare =
					live && commit
						? await getJson(
								`https://api.github.com/repos/${repository}/compare/${live.commit}...${commit}`,
								c.key,
							)
						: null;
				const n = compare && compare.status === 200 ? Number(rec(compare.body)['total_commits']) : null;
				return { live: live?.name ?? null, commit: commit?.slice(0, 7) ?? null, n };
			})
			.catch(() => ({ live: null, commit: null, n: null }));
		const to = seen.commit
			? `${seen.commit}${seen.n === null ? '' : `, ${plural(seen.n, 'change')}`}`
			: `run ${runId}`;
		return {
			vendor: label,
			project: p,
			repo: r,
			rows: [
				row(label, text(seen.live ?? '—'), approve ? text(to) : UNCHANGED),
				row(
					`Deploy run ${runId}`,
					text('waiting for approval'),
					approve ? chip('approved', 'g') : chip('rejected', 'r'),
				),
				...(approve ? this.frozen(p, r, env) : []),
			],
			where: `${label} · GitHub’s ${env} environment · the Deploy workflow`,
			means: approve
				? `${label} goes from ${seen.live ?? 'its live release'} to ${to}; its servers take it in waves`
				: `the run stops; ${label} keeps ${seen.live ?? 'its live release'}`,
			named: `${label} · ${seen.live ?? '—'} → ${to}: deploy ${approve ? 'approved' : 'rejected'}`,
			generic: `A deploy was ${approve ? 'approved' : 'rejected'} from another device.`,
		};
	}

	/**
	 * Ship's GitHub forms (owner msg 64), each read with its sender's own function (review R5 F3 and F11): what the
	 * table shows is what GitHub is sent. When GitHub cannot be read, or the sender would refuse the request, the table
	 * says so in the same words, and the request is sent as it is.
	 */
	private async github(p: string, r: string, which: string, body: Record<string, unknown>): Promise<Described> {
		const w = writeOf(body);
		try {
			const read = await this.products.readContext(p, r, 'github');
			if (read.state !== 'ok') throw new VendorError(read.message, 409);
			const ctx = read.data;
			switch (which) {
				case 'approvals/pin':
					return await this.approval(p, r, ctx, w);
				case 'rollback/fast':
					return await this.release(p, r, ctx, rollbackFastOf(w), {
						action: 'rollback',
						ref: '',
						rotate: false,
						restartDatabase: false,
						allowBlank: [],
					});
				case 'rollback/confirm': {
					const { tag, env } = rollbackTagOf(w);
					return await this.release(p, r, ctx, env, {
						action: 'deploy',
						tag,
						ref: tag,
						rotate: false,
						restartDatabase: false,
						allowBlank: [],
					});
				}
				case 'pipeline/start':
					return await this.pipelineStart(p, r, ctx, w);
				case 'pipeline/rerun':
					return await this.rerun(p, r, ctx, w);
				default:
					return await this.variable(p, r, ctx, w);
			}
		} catch (err) {
			const what = GITHUB_FORMS[which] as string;
			// The sender's own refusal (a 400) is said as one; anything else is GitHub unread.
			const refused = err instanceof VendorError && err.status === 400;
			const why = err instanceof VendorError ? err.message : 'GitHub could not be read';
			return {
				vendor: 'GitHub',
				project: p,
				repo: r,
				rows: [row(what, NONE, refused ? chip('refused', 'r') : text('not known'))],
				where: `GitHub · ${what}`,
				means: refused
					? `nothing changes: ${why}`
					: `what it changes could not be read (${why}); the request is sent as it is`,
				named: `${what}: ${refused ? 'refused' : 'sent'}`,
				generic: 'A GitHub change was made from another device.',
			};
		}
	}

	/** Ship › Approvals' decision: the waiting run and every environment it approves or rejects at once (R5 F11). */
	private async approval(p: string, r: string, ctx: ProductCtx, w: ProductWrite): Promise<Described> {
		const a = await approvalOf(ctx, w);
		const approve = a.state === 'approved';
		// A run waits on at least one environment, or it is not waiting (approvalOf).
		const names = a.envs.map((e) => e.name).join(', ');
		return {
			vendor: 'GitHub',
			project: p,
			repo: r,
			rows: a.envs.flatMap((e) => [
				row(
					`${a.label} → ${e.name}`,
					text('waiting for approval'),
					approve ? chip('approved', 'g') : chip('rejected', 'r'),
				),
				...(approve ? this.frozen(p, r, e.name) : []),
			]),
			where: `GitHub · ${names} · Ship › Approvals`,
			means: approve
				? `the release goes on to ${names}: its deploy job runs on the servers`
				: `the run stops here; ${names} keep${a.envs.length === 1 ? 's' : ''} the release it runs`,
			named: `${names}: release ${a.state}`,
			generic: `A deploy was ${a.state} from another device.`,
		};
	}

	/** The environment of this repository that deploys to a GitHub target: its own words ("Staging"), or the target. */
	private targetLabel(p: string, r: string, target: ServerTarget): string {
		return (
			this.projects.repository(p, r).repo.environments.find((e) => serverTargetOf(e.name) === target)?.label ??
			target
		);
	}

	/**
	 * A line for each freeze a release goes out into: until when and why. It holds nothing back.
	 */
	private frozen(p: string, r: string, called: string): CloudChangeRow[] {
		const place = placeOf(this.projects.repository(p, r).repo.environments, called);
		return this.projects
			.freezesNow(p, place)
			.map((f) =>
				row(
					`Freeze on ${f.env}`,
					text(`until ${pickedWords(f.until)}${f.why ? ` · ${f.why}` : ''}`),
					chip('goes out during it', 'a'),
				),
			);
	}

	/** A release step from a Ship form: the target's live release and the one before it, read with the form's key. */
	private async release(
		p: string,
		r: string,
		ctx: ProductCtx,
		target: ServerTarget,
		ask: ReleaseAsk,
	): Promise<Described> {
		const label = this.targetLabel(p, r, target);
		const seen = await this.releases(ctx.repository, target, ctx.key);
		return this.deployDescribed(p, r, label, target, seen, ask);
	}

	/** An environment's live release and the one before it, from its release tags (newest first); unread is none. */
	private async releases(
		repository: string,
		target: ServerTarget,
		key: string,
		branch?: string,
	): Promise<{ live: string | null; before: string | null; branch: string | null }> {
		const v = await serverDeployView(repository, target, target, key, undefined, branch).catch(() => null);
		return { live: v?.tags[0]?.name ?? null, before: v?.tags[1]?.name ?? null, branch: v?.branch ?? null };
	}

	/** A deploy, a rollback or an older version (with rotation, the database restart and blank values): deployWhat. */
	private deployDescribed(
		p: string,
		r: string,
		label: string,
		target: ServerTarget,
		seen: { live: string | null; before: string | null },
		ask: ReleaseAsk,
	): Described {
		const rollback = ask.action === 'rollback';
		const before = seen.before ?? 'the previous release';
		const after = rollback
			? seen.before
				? `${seen.before} (the previous release)`
				: before
			: (ask.tag ?? `the newest commit on ${ask.ref}`);
		const rows = [row(label, text(seen.live ?? '—'), text(after))];
		const means = [
			rollback
				? `${label} swaps ${before} back in from the images on its servers`
				: ask.tag
					? `${label} deploys the older version ${ask.tag}`
					: `${label} deploys the newest commit on ${ask.ref}`,
		];
		if (ask.rotate) {
			rows.push(
				row('Database, Redis and search secrets', text('as they run'), chip('changed ones applied', 'a')),
				row(
					'Database',
					text('running'),
					ask.restartDatabase
						? chip('restarts now, about 20 s', 'r')
						: text('takes its new keyfile at its next restart'),
				),
			);
			means.push('the changed database, Redis and search secrets are applied on its servers before the switch');
			if (ask.restartDatabase) means.push('the database restarts now (about 20 s) and the shop pauses meanwhile');
		}
		if (ask.allowBlank.length) {
			rows.push(row('Allowed blank', NONE, text(ask.allowBlank.join(', '))));
			means.push(`it runs without ${ask.allowBlank.join(', ')}`);
		}
		rows.push(...this.frozen(p, r, label));
		const what = deployWhat({ ...ask, tag: ask.tag });
		return {
			vendor: label,
			project: p,
			repo: r,
			rows,
			where: `${label} · GitHub’s ${target} environment · the Deploy workflow`,
			means: means.join('; '),
			named: `${label}: ${what}`,
			generic: rollback
				? 'A rollback was started from another device.'
				: 'A deploy was started from another device.',
		};
	}

	/**
	 * Live deploy's start and Roll back (R5 F3 and F8): the request read with the route's own schema, the environment's
	 * live release and the one before it. A request the route refuses says why.
	 */
	private async deployStart(p: string, r: string, env: string, body: Record<string, unknown>): Promise<Described> {
		const label = this.labelOf(p, r, env);
		const refused = (why: string): Described => ({
			vendor: label,
			project: p,
			repo: r,
			rows: [row(label, NONE, chip('refused', 'r'))],
			where: `${label} · the Deploy workflow`,
			means: `nothing changes: ${why}`,
			named: `${label}: refused`,
			generic: 'A deploy was refused.',
		});
		// The PIN is not part of what it changes; any six digits stand in for it.
		const parsed = startServerDeploySchema.safeParse({ ...body, pin: '000000' });
		if (!parsed.success) return refused((parsed.error.issues[0] as { message: string }).message);
		const c = await serverEnvironment(this.projects as ProjectsService, p, r, env).catch((err: unknown) => {
			if (err instanceof NotReady) return err;
			throw err;
		});
		if (c instanceof NotReady) return refused(c.message);
		const ask = parsed.data;
		const branch = ask.branch || c.env.branch || undefined;
		const seen = await this.releases(c.repo.sourceCode.repository, c.target, c.key, branch);
		return this.deployDescribed(p, r, c.env.label, c.target, seen, {
			...ask,
			ref: branch ?? seen.branch ?? 'its branch',
		});
	}

	/** Pipeline › Start: deploy.yml deploys; Deploy tools restarts the console; every other workflow can change servers. */
	private async pipelineStart(p: string, r: string, ctx: ProductCtx, w: ProductWrite): Promise<Described> {
		const s = await pipelineStartOf(ctx, w);
		if (s.isDeploy)
			return this.release(p, r, ctx, s.env as ServerTarget, {
				action: 'deploy',
				ref: s.ref,
				rotate: false,
				restartDatabase: false,
				allowBlank: [],
			});
		const tools = s.path.endsWith('deploy-tools.yml');
		return {
			vendor: 'GitHub',
			project: p,
			repo: r,
			rows: tools
				? [row('Release Console on its server', text('running'), text(`restarts from ${s.ref}`))]
				: [row(s.name, NONE, text(`runs from ${s.ref}`))],
			where: `GitHub · ${s.name} (${s.path})`,
			means: tools
				? `the console on its server restarts from ${s.ref}: Deploy tools redeploys it`
				: `${s.name} runs from ${s.ref} with the repository’s secrets, and can change servers`,
			named: tools ? `Deploy tools: the console restarts from ${s.ref}` : `${s.name}: started on ${s.ref}`,
			generic: 'A workflow was started from another device.',
		};
	}

	/** Pipeline › Run again: the run whose failed jobs start again on the same commit. */
	private async rerun(p: string, r: string, ctx: ProductCtx, w: ProductWrite): Promise<Described> {
		const id = rerunOf(ctx, w);
		const run = rec(
			(
				await getJson(`https://api.github.com/repos/${ctx.repository}/actions/runs/${id}`, ctx.key).catch(
					() => null,
				)
			)?.body,
		);
		const name = str(run['name'], 'The workflow');
		const commit = str(run['head_sha']).slice(0, 7);
		return {
			vendor: 'GitHub',
			project: p,
			repo: r,
			rows: [row(`${name} · run ${id}`, text(str(run['conclusion'], '—')), text('its failed jobs run again'))],
			where: `GitHub · ${name}${str(run['display_title']) ? ` · ${str(run['display_title'])}` : ''}`,
			means: `the failed jobs run again on the same commit${commit ? ` (${commit})` : ''}; a deploy run deploys again`,
			named: `${name}: run ${id} again`,
			generic: 'A workflow run was started again from another device.',
		};
	}

	/** Secrets › Variables: deploys read these (SERVER_SSH_HOST, API_HOST); values are not secrets, so they show. */
	private async variable(p: string, r: string, ctx: ProductCtx, w: ProductWrite): Promise<Described> {
		const v = variableOf(ctx, w);
		const now = v.existing
			? str(
					rec(
						(
							await getJson(
								`https://api.github.com/repos/${ctx.repository}${v.base}/${v.name}`,
								ctx.key,
							).catch(() => null)
						)?.body,
					)['value'],
					'—',
				)
			: '—';
		const after = v.remove ? chip('deleted', 'r') : v.value === now ? UNCHANGED : text(cut(v.value) || 'empty');
		return {
			vendor: 'GitHub',
			project: p,
			repo: r,
			rows: [row(v.name, text(cut(now)), after)],
			where: `GitHub · ${v.scope ? `environment ${v.scope}` : 'the whole repository'} · Actions variables`,
			means: v.remove
				? `${v.name} is deleted; deploys that read it no longer get it`
				: `deploys read ${v.name} as ${cut(v.value) || 'empty'}`,
			named: `${v.name}: ${v.remove ? 'deleted' : 'saved'}`,
			generic: 'A GitHub Actions variable was changed from another device.',
		};
	}

	/**
	 * Run › Layout › Save (R5 F2): the parts that move, each server's droplet tag and Cloud Firewall allowances, decided
	 * by the same allowanceSteps Save runs. New allowances are added now; nothing is removed until the deploy has
	 * finished. Save opens the layout's pull request and never deploys.
	 */
	private async layoutSave(p: string, r: string, env: string, body: Record<string, unknown>): Promise<Described> {
		const label = this.labelOf(p, r, env);
		const base = {
			vendor: label,
			project: p,
			repo: r,
			where: `${label} · DigitalOcean Cloud Firewalls · the layout’s pull request`,
			generic: 'A layout was saved from another device.',
		};
		const layout = layoutFileSchema.safeParse(body['layout']);
		const seen = layout.success ? await this.layouts.saveEffects(p, r, env, layout.data).catch(() => null) : null;
		const plan = seen?.answer.plan ?? null;
		if (!seen || !plan || !seen.answer.layout)
			return {
				...base,
				rows: [row('Layout', NONE, text('could not be planned'))],
				means: `what it changes could not be read${seen?.answer.problems.length ? ` (${seen.answer.problems.join(' ')})` : ''}; the request is sent as it is`,
				named: `${label} layout: saved`,
			};
		const serverOf = (servers: Record<string, { parts: string[] }> | undefined, part: string) =>
			Object.entries(servers ?? {}).find(([, s]) => s.parts.includes(part))?.[0] ?? null;
		const rows: CloudChangeRow[] = [];
		for (const [name, server] of Object.entries(seen.answer.layout.servers))
			for (const part of server.parts) {
				const from = serverOf(seen.answer.previous?.servers, part);
				if (from !== name)
					rows.push(row(`${part} serves from`, text(from ?? '—'), text(`${name} after the deploy`)));
			}
		const added: string[] = [];
		for (const s of seen.steps ?? []) {
			if (s.tagNow)
				rows.push(
					row(
						`${s.server} droplet tags`,
						text((s.droplet as NonNullable<AllowanceStep['droplet']>).tags.join(', ') || 'none'),
						text(`+ ${s.tag}`),
					),
				);
			const adds = allowancesAdded(s.existing, s.body ?? s.wanted);
			if (!adds.length) continue;
			const now = text(
				s.existing ? `${s.existing.name}: ${plural(s.existing.inbound_rules.length, 'allowance')}` : 'none',
			);
			if (s.body) {
				added.push(s.server);
				rows.push(row(`${s.server} Cloud Firewall`, now, text(`+ ${adds.join('; ')}`)));
			} else
				rows.push(
					row(
						`${s.server} Cloud Firewall`,
						now,
						text(s.droplet ? 'set once the deploy has finished' : 'waits for its droplet'),
					),
				);
		}
		const means = [
			...plan.changes.map((c) => c.words.replace(/\.$/, '')),
			seen.steps === null
				? 'the Cloud Firewalls wait for the DigitalOcean full-access key (Connections)'
				: added.length
					? `the Cloud Firewalls of ${added.join(', ')} gain the new allowances now; nothing is removed until the deploy has finished`
					: null,
			'the layout’s pull request opens; Save never deploys',
		].filter((m): m is string => m !== null);
		return {
			...base,
			rows: rows.length ? rows : [row('Layout file', text('as committed'), text('saved as edited'))],
			means: means.join('; '),
			named: `${label} layout: ${plan.changes.length ? plan.changes.map((c) => c.words.replace(/\.$/, '')).join('; ') : 'saved'}`,
		};
	}
}
