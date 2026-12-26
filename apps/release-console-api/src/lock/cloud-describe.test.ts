import { afterEach, describe, expect, it, vi } from 'vitest';

const deployView = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../vendors/github-deploys.js', async (load) => ({
	...(await load<object>()),
	serverDeployView: (...args: unknown[]) => deployView.fn(...args),
}));

import { CloudDescriber, environmentOf } from './cloud-describe.js';
import { CLOUD_CHANGE, CloudChange, bodyHash, matchRoute } from './cloud-routes.js';

import type { ProductField, ProductForm, RunningFreeze } from '@saha-textile/release-console-contracts';

/** What the console's server shows before a cloud change (round 7 Dec, part A), with every vendor read stubbed. */

const repo = {
	id: 'saha-textile',
	name: 'saha-textile',
	environments: [
		{ name: 'local', label: 'Local', cloudId: null, domains: [] },
		{ name: 'staging', label: 'Staging', cloudId: 'do', domains: ['staging.sahatextile.com'] },
		{ name: 'production', label: 'Production', cloudId: 'do', domains: ['sahatextile.com', 'www.sahatextile.com'] },
	],
	edge: [{ vendor: 'cloudflare', zones: ['sahatextile.com'] }],
};
const project = { id: 'saha-textile', name: 'Saha Textile', sshEmails: ['owner@example.test'], repositories: [repo] };

const field = (over: Partial<ProductField> & Pick<ProductField, 'key' | 'label'>): ProductField => ({
	type: 'text',
	options: [],
	value: null,
	help: '',
	required: false,
	min: null,
	max: null,
	calendar: null,
	readOnly: false,
	...over,
});
const formOf = (over: Partial<ProductForm>): ProductForm => ({
	key: 'edit',
	title: 'Edit',
	submit: 'Save',
	fields: [],
	cost: null,
	notes: [],
	confirmName: null,
	danger: false,
	blocked: null,
	...over,
});
const record = (over: Record<string, unknown> = {}) =>
	formOf({
		title: 'Edit A ftp.sahatextile.com → 1.2.3.4',
		submit: 'Save record',
		fields: [
			field({ key: 'type', label: 'Type', type: 'select', value: 'A' }),
			field({ key: 'name', label: 'Name', value: 'ftp.sahatextile.com' }),
			field({ key: 'content', label: 'Content', value: '1.2.3.4' }),
			field({ key: 'proxied', label: 'Proxied', type: 'toggle', value: true }),
			field({ key: 'ttl', label: 'TTL', type: 'number', value: 1 }),
		],
		...over,
	});

function describer(
	read: { form?: ProductForm | null; throws?: boolean; state?: string } = {},
	zones = ['sahatextile.com'],
) {
	const products = {
		form: vi.fn(async () => {
			if (read.throws) throw new Error('down');
			if (read.state === 'error') return { state: 'error', message: 'no' };
			if (read.form === null) return { state: 'ok', readAt: '', data: { type: 'jobs' } };
			return { state: 'ok', readAt: '', data: { type: 'form', picker: null, form: read.form ?? record() } };
		}),
		readContext: vi.fn(async (): Promise<unknown> =>
			zones.length
				? { state: 'ok', data: { zones, key: 'read-key', repository: 'Kaizer-Systems/saha-textile', id: null } }
				: { state: 'not-connected', message: 'no' },
		),
	};
	const projects = {
		repository: () => ({ project, repo }),
		project: () => project,
		envTags: () => ({ 'do:droplet:7': 'staging' }),
		freezesNow: vi.fn((_project: string, _place: { name: string }): RunningFreeze[] => []),
	};
	const layouts = {
		view: vi.fn(async (): Promise<unknown> => ({ state: 'error', message: 'no' })),
		saveEffects: vi.fn(async (): Promise<unknown> => Promise.reject(new Error('no'))),
	};
	const balancing = { describe: vi.fn(async (): Promise<unknown> => ({ rows: [], where: 'lb', means: 'lb' })) };
	return {
		d: new CloudDescriber(products as never, projects as never, layouts as never, balancing as never),
		products,
		projects,
		layouts,
		balancing,
	};
}
const route = (path: string, method = 'POST') => matchRoute(method, path) as NonNullable<ReturnType<typeof matchRoute>>;
const P = '/api/projects/saha-textile/repos/saha-textile';

afterEach(() => vi.unstubAllGlobals());

describe('the routes a cloud change takes', () => {
	it('knows product forms, destroy, origin pulls and the SSH list, by method and path', () => {
		expect(matchRoute('POST', `${P}/products/dns/form/edit`)).toEqual({
			kind: 'product',
			params: ['saha-textile', 'saha-textile', 'dns', 'edit'],
		});
		expect(matchRoute('POST', `${P}/cloud/do/droplet-jobs/destroy`)?.kind).toBe('destroy');
		expect(matchRoute('POST', `${P}/cloud/do/droplet-jobs/reachable/staging/fix`)?.params[3]).toBe('staging');
		expect(matchRoute('PUT', '/api/projects/%73aha-textile/ssh-emails')).toEqual({
			kind: 'ssh',
			params: ['saha-textile'],
		});
		expect(matchRoute('GET', `${P}/products/dns/form/edit`)).toBeNull();
		expect(matchRoute('PUT', '/api/projects/%E0%A4/ssh-emails')).toBeNull();
		expect(matchRoute('POST', '/api/lock/unlock')).toBeNull();
	});

	it('marks a route that changes the cloud', () => {
		class Routes {
			@CloudChange()
			save(): void {}
		}
		expect(Reflect.getMetadata(CLOUD_CHANGE, Routes.prototype.save)).toBe(true);
	});

	it('binds a body without its PIN and typed name, whatever its keys’ order', () => {
		expect(bodyHash({ pin: '1', confirm: 'x', values: { b: 1, a: [true, null] } })).toBe(
			bodyHash({ values: { a: [true, null], b: 1 } }),
		);
		expect(bodyHash({ values: { a: 1 } })).not.toBe(bodyHash({ values: { a: 2 } }));
		expect(bodyHash(['pin'])).toBe(bodyHash(['pin']));
		expect(bodyHash(undefined)).toBe(bodyHash(null));
	});
});

describe('load balancing’s and scaling’s changes', () => {
	it('knows a copy out of traffic, a server out of the rotation and a scale, each with its approval', async () => {
		const { d, balancing } = describer();
		const paths: [string, string][] = [
			['traffic', `${P}/balancing/production/traffic`],
			['traffic-review', `${P}/balancing/production/traffic/review`],
			['rotation', `${P}/balancing/production/rotation`],
			['rotation-review', `${P}/balancing/production/rotation/review`],
			['scale', `${P}/scaling/production/scale`],
			['scale-review', `${P}/scaling/production/scale/review`],
		];
		for (const [kind, path] of paths) {
			const r = route(path);
			expect(r.kind).toBe(kind);
			expect(d.applies(r)).toBe(true);
			await d.describe(r, { server: 'app-1' });
			expect(balancing.describe).toHaveBeenLastCalledWith(kind, 'saha-textile', 'saha-textile', 'production', {
				server: 'app-1',
			});
		}
		expect(matchRoute('GET', `${P}/balancing/production/traffic`)).toBeNull();
	});
});

describe('where a host belongs', () => {
	it('takes the longest of the environments’ domains it is or ends with', () => {
		expect(environmentOf(repo as never, 'ftp.sahatextile.com.')?.name).toBe('production');
		expect(environmentOf(repo as never, 'STAGING.sahatextile.com')?.name).toBe('staging');
		expect(environmentOf(repo as never, 'api.staging.sahatextile.com')?.name).toBe('staging');
		expect(environmentOf(repo as never, 'example.test')).toBeNull();
	});
});

describe('which changes wait', () => {
	it('covers every product form of DigitalOcean and Cloudflare, and the server routes', () => {
		const { d } = describer();
		expect(d.applies(route(`${P}/products/dns/form/edit`))).toBe(true);
		expect(d.applies(route(`${P}/products/droplets/form/create`))).toBe(true);
		expect(d.applies(route(`${P}/products/pulls/form/merge`))).toBe(false);
		expect(d.applies(route(`${P}/products/nothing/form/edit`))).toBe(false);
		// Owner msg 64, "Cover them all": GitHub's forms that start, steer or approve a deploy (review R5 F3).
		for (const form of [
			'approvals/form/pin',
			'rollback/form/fast',
			'rollback/form/confirm',
			'pipeline/form/start',
			'pipeline/form/rerun',
			'secrets/form/variables',
		])
			expect(d.applies(route(`${P}/products/${form}`))).toBe(true);
		// Writing a secret is refused on the server before anything is sent; deleting a release changes no server.
		expect(d.applies(route(`${P}/products/secrets/form/write`))).toBe(false);
		expect(d.applies(route(`${P}/products/rollback/form/releasedelete`))).toBe(false);
		expect(d.applies(route(`${P}/products/constructor/form/start`))).toBe(false);
		expect(d.applies(route(`${P}/server-deploy/staging`))).toBe(true);
		expect(d.applies(route(`${P}/layout/staging/save`))).toBe(true);
		expect(d.applies(route(`${P}/cloud/do/droplet-jobs/destroy`))).toBe(true);
	});
});

describe('Cloudflare › DNS, as A-D1 draws it', () => {
	it('turning the proxy off: only the proxy changes, where and what it means', async () => {
		const { d } = describer();
		const told = await d.describe(route(`${P}/products/dns/form/edit`), {
			id: 'rec-1',
			values: { type: 'A', name: 'ftp.sahatextile.com', content: '1.2.3.4', proxied: false, ttl: 1 },
		});
		expect(told.rows).toEqual([
			{ label: 'Proxy', now: { text: 'proxied', chip: 'a' }, after: { text: 'DNS only', chip: 'm' } },
			{
				label: 'Record',
				now: { text: 'A ftp.sahatextile.com', chip: null },
				after: { text: 'unchanged', chip: null },
			},
			{ label: 'Content', now: { text: '1.2.3.4', chip: null }, after: { text: 'unchanged', chip: null } },
		]);
		expect(told.where).toBe('Cloudflare · zone sahatextile.com · Production');
		expect(told.means).toBe(
			'anyone can look up the origin server’s address for ftp.sahatextile.com; Cloudflare stops caching it',
		);
		expect(told.named).toBe('ftp.sahatextile.com: proxy off');
		expect(told.generic).toBe('A DNS record was changed from another device.');
		expect(told.title).toBe('Save record · ftp.sahatextile.com');
	});

	it('names every part that changes, the TTL only when it does', async () => {
		const { d } = describer({
			form: record({ fields: record().fields.map((f) => (f.key === 'proxied' ? { ...f, value: false } : f)) }),
		});
		const told = await d.describe(route(`${P}/products/dns/form/edit`), {
			values: { type: 'CNAME', name: 'shop.sahatextile.com', content: 'x.example.test', proxied: true, ttl: 300 },
		});
		expect(told.rows.map((r) => r.label)).toEqual(['Proxy', 'Record', 'Content', 'TTL']);
		expect(told.rows[3]).toEqual({
			label: 'TTL',
			now: { text: 'automatic', chip: null },
			after: { text: '300 s', chip: null },
		});
		expect(told.means).toContain('Cloudflare hides the origin server’s address for shop.sahatextile.com');
		expect(told.means).toContain('the record answers as CNAME shop.sahatextile.com');
		expect(told.named).toBe('ftp.sahatextile.com: proxy on, record changed, content changed, TTL changed');
	});

	it('sent as it is, the record says nothing changes; a type without a proxy is never proxied', async () => {
		const { d } = describer({
			form: record({ fields: record().fields.map((f) => (f.key === 'type' ? { ...f, value: 'MX' } : f)) }),
		});
		const as = { name: 'ftp.sahatextile.com', content: '1.2.3.4', proxied: true, ttl: 1 };
		const same = await d.describe(route(`${P}/products/dns/form/edit`), { values: { ...as, type: 'MX' } });
		expect(same.rows[0]?.after).toEqual({ text: 'DNS only', chip: 'm' });
		const { d: d2 } = describer();
		const nothing = await d2.describe(route(`${P}/products/dns/form/edit`), { values: { ...as, type: 'A' } });
		expect(nothing.means).toBe('nothing changes: the record is sent as it is');
		expect(nothing.named).toBe('ftp.sahatextile.com: saved unchanged');
	});

	it('reads the request as the sender does: a number is a name, a missing box is refused (review R5 F5)', async () => {
		const { d } = describer();
		const renamed = await d.describe(route(`${P}/products/dns/form/edit`), {
			id: 'rec-1',
			values: { type: 'A', name: 123, content: '1.2.3.4', proxied: true, ttl: '1' },
		});
		expect(renamed.rows[0]).toEqual({
			label: 'Record',
			now: { text: 'A ftp.sahatextile.com', chip: null },
			after: { text: 'A 123', chip: null },
		});
		expect(renamed.named).toBe('ftp.sahatextile.com: record changed');
		const refused = await d.describe(route(`${P}/products/dns/form/edit`), { values: { proxied: true } });
		expect(refused.rows).toEqual([
			{ label: 'Record', now: { text: '—', chip: null }, after: { text: 'refused', chip: 'r' } },
		]);
		expect(refused.means).toBe('nothing changes: Fill in type.');
		expect(refused.named).toBe('DNS: refused');
		expect(refused.title).toBe('Save record');
	});

	it('adds a record by its full name, its zone’s apex for @, and names its environment', async () => {
		const { d } = describer({ form: formOf({ key: 'add', fields: [] }) });
		const add = (name: string, more: Record<string, unknown> = {}) =>
			d.describe(route(`${P}/products/dns/form/add`), {
				values: { type: 'A', name, content: '5.6.7.8', ttl: 1, ...more },
			});
		const staging = await add('staging', { proxied: true });
		expect(staging.rows).toEqual([
			{
				label: 'Record',
				now: { text: '—', chip: null },
				after: { text: 'A staging.sahatextile.com', chip: null },
			},
			{ label: 'Content', now: { text: '—', chip: null }, after: { text: '5.6.7.8', chip: null } },
			{ label: 'Proxy', now: { text: '—', chip: null }, after: { text: 'proxied', chip: 'a' } },
		]);
		expect(staging.where).toBe('Cloudflare · zone sahatextile.com · Staging');
		expect(staging.means).toBe('staging.sahatextile.com starts answering with 5.6.7.8, through Cloudflare');
		expect((await add('@')).named).toBe('sahatextile.com: added');
		expect((await add('@')).title).toBe('Save · sahatextile.com');
		expect((await add('')).means).toBe('nothing changes: Fill in name.');
		expect((await add('mail.sahatextile.com')).means).toBe('mail.sahatextile.com starts answering with 5.6.7.8');
		const { d: zoneless } = describer({ form: formOf({ key: 'add' }) }, []);
		const lone = await zoneless.describe(route(`${P}/products/dns/form/add`), {
			values: { type: 'TXT', name: 'x', content: '1', ttl: 1 },
		});
		expect(lone.rows[0]?.after.text).toBe('TXT x.');
	});

	it('deletes a record by its name, saying what the form says', async () => {
		const { d } = describer({
			form: formOf({
				key: 'destroy',
				confirmName: 'old.sahatextile.com',
				notes: [{ text: 'A old → 1 stops answering at once.', tone: 'red' }],
			}),
		});
		const gone = await d.describe(route(`${P}/products/dns/form/destroy`), { id: 'r9' });
		expect(gone.rows).toEqual([
			{
				label: 'Record',
				now: { text: 'old.sahatextile.com', chip: null },
				after: { text: 'deleted', chip: 'r' },
			},
		]);
		expect(gone.means).toBe('A old → 1 stops answering at once.');
		expect(gone.named).toBe('old.sahatextile.com: deleted');
		expect(gone.title).toBe('Save · old.sahatextile.com');
		const { d: bare } = describer({ form: formOf({ key: 'destroy' }) }, []);
		const told = await bare.describe(route(`${P}/products/dns/form/destroy`), {});
		expect(told.means).toBe(' stops answering at once');
		expect(told.where).toBe('Cloudflare');
	});
});

describe('any other DigitalOcean or Cloudflare form', () => {
	const resize = formOf({
		key: 'resize',
		title: 'Resize droplet',
		submit: 'Resize',
		fields: [
			field({
				key: 'size',
				label: 'Size',
				type: 'select',
				value: 's-1vcpu-1gb',
				options: [
					{ value: 's-1vcpu-1gb', label: '1 GB', sub: '' },
					{ value: 's-2vcpu-4gb', label: '4 GB', sub: '' },
				],
			}),
			field({ key: 'disk', label: 'Grow the disk', type: 'toggle', value: false }),
			field({
				key: 'tags',
				label: 'Tags',
				type: 'multi',
				value: [],
				options: [{ value: 'a', label: 'A', sub: '' }],
			}),
			field({ key: 'token', label: 'Token', type: 'secret' }),
			field({ key: 'pass', label: 'Password', type: 'secret', value: 'set-before' }),
			field({ key: 'note', label: 'Note', type: 'textarea', value: 'x'.repeat(90) }),
		],
	});

	it('shows each field, what changes first, a secret never', async () => {
		const { d } = describer({ form: resize });
		const told = await d.describe(route(`${P}/products/droplets/form/resize`), {
			id: 7,
			values: { size: 's-2vcpu-4gb', disk: true, tags: ['a', 'b'], token: 'hunter2' },
		});
		expect(told.vendor).toBe('DigitalOcean');
		expect(told.rows.map((r) => [r.label, r.now.text, r.after.text])).toEqual([
			['Size', '1 GB', '4 GB'],
			['Grow the disk', 'off', 'on'],
			['Tags', 'none', 'A, b'],
			['Token', '—', 'a new value · hidden'],
			['Password', 'hidden', 'unchanged'],
			['Note', `${'x'.repeat(79)}…`, 'unchanged'],
		]);
		expect(JSON.stringify(told)).not.toContain('hunter2');
		expect(told.where).toBe('DigitalOcean · Resize droplet');
		expect(told.means).toBe(
			'Size, Grow the disk, Tags, Token change on DigitalOcean; everything else stays as it is',
		);
		expect(told.named).toBe('Resize droplet: Size, Grow the disk, Tags, Token');
		expect(told.generic).toBe('A DigitalOcean setting was changed from another device.');
	});

	it('says what one change means, and the form’s own warnings, cost and one-way changes first', async () => {
		const { d } = describer({ form: resize });
		expect(
			(await d.describe(route(`${P}/products/droplets/form/resize`), { values: { disk: true, token: '' } }))
				.means,
		).toBe('Grow the disk changes on DigitalOcean; everything else stays as it is');
		const { d: d2 } = describer({
			form: formOf({
				title: 'Destroy volume',
				submit: 'Destroy',
				danger: true,
				cost: '$1 a month',
				notes: [
					{ text: 'Its data goes.', tone: 'amber' },
					{ text: 'Read on.', tone: 'muted' },
				],
			}),
		});
		const told = await d2.describe(route(`${P}/products/volumes/form/destroy`), {});
		expect(told.means).toBe('it cannot be undone; it costs $1 a month; Its data goes.');
		expect(told.named).toBe('Destroy volume: destroy');
		const { d: d3 } = describer({ form: formOf({ title: 'Snapshot', submit: 'Take snapshot' }) });
		expect((await d3.describe(route(`${P}/products/droplets/form/snapshot`), {})).means).toBe(
			'Snapshot on DigitalOcean',
		);
	});

	it('without the vendor’s answer, shows what it sends with Now unread', async () => {
		for (const read of [{ throws: true }, { state: 'error' }, { form: null }]) {
			const { d } = describer(read);
			const told = await d.describe(route(`${P}/products/cfcache/form/purge`), { values: { everything: true } });
			expect(
				(await d.describe(route(`${P}/products/cfcache/form/purge`), { values: { host: 'a', list: ['b'] } }))
					.rows,
			).toHaveLength(2);
			expect(told.vendor).toBe('Cloudflare');
			expect(told.rows).toEqual([
				{ label: 'everything', now: { text: '—', chip: null }, after: { text: 'on', chip: null } },
			]);
			expect(told.where).toBe('Cloudflare · purge');
			expect(told.named).toBe('purge: everything');
		}
		// Review R5 F6: a typed word is never shown when the form cannot be read; it may be a password.
		const { d: unread } = describer({ throws: true });
		const secret = await unread.describe(route(`${P}/products/cfaccess/form/create`), {
			values: { client_secret: 'hunter2-secret', count: 3 },
		});
		expect(JSON.stringify(secret)).not.toContain('hunter2');
		expect(secret.rows.map((r) => [r.label, r.after.text])).toEqual([
			['client_secret', 'a new value · hidden'],
			['count', '3'],
		]);
		const { d } = describer({ throws: true });
		const none = await d.describe(route(`${P}/products/cfcache/form/purge`), { values: 'x' });
		expect(none.named).toBe('purge: purge');
		// A DNS form other than edit, add and destroy is described like any other.
		const { d: d4 } = describer({ form: formOf({ title: 'Flip back', submit: 'Flip back' }) });
		expect((await d4.describe(route(`${P}/products/dns/form/flipback`), {})).where).toBe('Cloudflare · Flip back');
		const { d: d5 } = describer({ throws: true });
		expect((await d5.describe(route(`${P}/products/dns/form/edit`), { values: {} })).where).toBe(
			'Cloudflare · edit',
		);
	});
});

describe('the server routes', () => {
	it('destroy: the droplet’s name, region and environment, and every step that goes with it', async () => {
		const fetch = vi.fn(async (_url: string) =>
			Response.json({ droplet: { name: 'saha-textile-staging', region: { slug: 'blr1' } } }),
		);
		vi.stubGlobal('fetch', fetch);
		const { d } = describer();
		const told = await d.describe(route(`${P}/cloud/do/droplet-jobs/destroy`), { dropletId: 7, confirm: 'x' });
		expect(fetch.mock.calls[0]?.[0]).toBe('https://api.digitalocean.com/v2/droplets/7');
		expect(told.rows).toEqual([
			{
				label: 'Droplet',
				now: { text: 'saha-textile-staging', chip: null },
				after: { text: 'destroyed', chip: 'r' },
			},
		]);
		expect(told.where).toBe('DigitalOcean · blr1 · Staging');
		expect(told.means).toContain('DNS records at Cloudflare removed; ');
		expect(told.named).toBe('saha-textile-staging: destroyed');
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Promise.reject(new Error('offline'))),
		);
		const unread = await d.describe(route(`${P}/cloud/do/droplet-jobs/destroy`), { dropletId: 8 });
		expect(unread.rows[0]?.now.text).toBe('droplet 8');
		expect(unread.where).toBe('DigitalOcean');
		const { d: off } = describer({}, []);
		expect((await off.describe(route(`${P}/cloud/do/droplet-jobs/destroy`), { dropletId: 7 })).where).toBe(
			'DigitalOcean · Staging',
		);
	});

	it('origin pulls on again for an environment', async () => {
		const { d, projects } = describer();
		const told = await d.describe(route(`${P}/cloud/do/droplet-jobs/reachable/staging/fix`), {
			fix: 'origin-pulls',
		});
		expect(told.rows[0]).toEqual({
			label: 'Authenticated origin pulls',
			now: { text: 'off', chip: 'm' },
			after: { text: 'on', chip: 'g' },
		});
		expect(told.where).toBe('Cloudflare · zone sahatextile.com · Staging');
		expect(told.named).toBe('Staging: origin pulls on');
		projects.repository = () => ({ project, repo: { ...repo, edge: [] } });
		const bare = await d.describe(route(`${P}/cloud/do/droplet-jobs/reachable/qa/fix`), {});
		expect(bare.where).toBe('Cloudflare · qa');
		projects.repository = () => ({ project, repo: { ...repo, edge: [{ vendor: 'cloudflare' }] } as never });
		expect((await d.describe(route(`${P}/cloud/do/droplet-jobs/reachable/qa/fix`), {})).named).toBe(
			'qa: origin pulls on',
		);
	});

	it('the SSH list: who is added and who no longer can', async () => {
		const { d, projects } = describer();
		const ssh = (body: Record<string, unknown>) =>
			d.describe(route('/api/projects/saha-textile/ssh-emails', 'PUT'), body);
		const told = await ssh({ emails: ['dev@example.test'] });
		expect(told.rows[0]).toEqual({
			label: 'Who may sign in over SSH',
			now: { text: 'owner@example.test', chip: null },
			after: { text: 'dev@example.test', chip: null },
		});
		expect(told.where).toBe('Cloudflare · Access · every server of Saha Textile');
		expect(told.means).toBe('dev@example.test can sign in over SSH; owner@example.test no longer can');
		expect(told.named).toBe('SSH list: 1 person');
		expect(told.repo).toBe('saha-textile');
		expect((await ssh({ emails: ['owner@example.test'] })).means).toBe('nobody is added or removed');
		expect((await ssh({ emails: ['owner@example.test', 'b@example.test'] })).named).toBe('SSH list: 2 people');
		projects.project = () => ({ ...project, sshEmails: [], repositories: [] });
		const fresh = await ssh({ emails: 'nobody' });
		expect(fresh.rows[0]?.now.text).toBe('—');
		expect(fresh.repo).toBeNull();
		expect((await ssh({ emails: ['a@example.test'] })).means).toBe('a@example.test can sign in over SSH');
		projects.project = () => ({ ...project, sshEmails: ['a@example.test'] });
		expect((await ssh({ emails: [] })).means).toBe('a@example.test no longer can');
	});
});

describe('Run › Layout’s data moves', () => {
	const L = `${P}/layout/staging`;
	const layout = (over: Record<string, unknown> = {}) => ({
		state: 'ok',
		data: {
			label: 'Staging',
			plan: { previous: { servers: { 'app-1': { parts: ['api', 'mongo'] }, 'data-1': { parts: [] } } } },
			kept: [],
			moves: [],
			quiet: { label: 'Tue 03:00', at: '2026-12-08T03:00:00Z' },
			...over,
		},
	});

	it('a move: the part’s server now and after, when, and the old copy kept', async () => {
		const { d, layouts } = describer();
		layouts.view.mockResolvedValue(layout());
		const now = await d.describe(route(`${L}/move`), { part: 'mongo', to: 'data-1', when: 'now' });
		expect(now.vendor).toBe('Staging');
		expect(now.rows.map((r) => [r.label, r.now.text, r.after.text])).toEqual([
			['mongo serves from', 'app-1', 'data-1'],
			['When', '—', 'now, once GitHub approves'],
			['Old copy', '—', 'kept on app-1 for 7 days'],
		]);
		expect(now.where).toBe('Staging · the Deploy workflow on app-1 and data-1');
		expect(now.named).toBe('mongo: app-1 → data-1');
		expect(now.generic).toBe('A data move was started from another device.');
		const quiet = await d.describe(route(`${L}/move`), { part: 'redis', to: 'data-1', when: 'quiet' });
		expect(quiet.rows[1]?.after.text).toBe('the quietest hour · Tue 03:00');
		expect(quiet.named).toBe('redis: — → data-1');
		layouts.view.mockResolvedValue(layout({ quiet: null, plan: { previous: null } }));
		const bare = await d.describe(route(`${L}/move`), { part: 'redis', to: 'data-1', when: 'quiet' });
		expect(bare.rows[1]?.after.text).toBe('the quietest hour');
		expect(bare.where).toBe('Staging · the Deploy workflow on its server and data-1');
	});

	it('undo: back to the old server, by the running move or the kept copy', async () => {
		const { d, layouts } = describer();
		layouts.view.mockResolvedValue(
			layout({
				moves: [
					{ part: 'mongo', action: 'move', status: 'completed', from: 'x', to: 'y', steps: [] },
					{
						part: 'mongo',
						action: 'move',
						status: 'in_progress',
						from: 'app-1',
						to: 'data-1',
						steps: [
							{ key: 'switch', state: 'done' },
							{ key: 'keep', state: 'todo' },
						],
					},
				],
			}),
		);
		const running = await d.describe(route(`${L}/undo`), { part: 'mongo' });
		expect(running.rows[0]).toEqual({
			label: 'mongo serves from',
			now: { text: 'data-1', chip: null },
			after: { text: 'back to app-1', chip: null },
		});
		expect(running.means).toBe('the running move stops and its Put back step puts mongo back on app-1');
		layouts.view.mockResolvedValue(layout({ kept: [{ part: 'mongo', from: 'app-1', to: 'data-1' }] }));
		const kept = await d.describe(route(`${L}/undo`), { part: 'mongo' });
		expect(kept.means).toBe('the kept copy on app-1 starts again and mongo’s name points back to it');
		expect(kept.named).toBe('mongo: back to app-1');
		layouts.view.mockRejectedValue(new Error('GitHub down'));
		const unread = await d.describe(route(`${L}/undo`), { part: 'mongo' });
		expect(unread.rows[0]?.now.text).toBe('—');
		expect(unread.vendor).toBe('staging');
	});

	it('undo names what the handler undoes: a move not yet switched leaves the kept copy to start (R5 F10)', async () => {
		const { d, layouts } = describer();
		layouts.view.mockResolvedValue(
			layout({
				kept: [{ part: 'mongo', from: 'app-1', to: 'data-1' }],
				moves: [
					{
						part: 'mongo',
						action: 'move',
						status: 'in_progress',
						from: 'data-1',
						to: 'data-2',
						steps: [
							{ key: 'copy', state: 'running' },
							{ key: 'switch', state: 'todo' },
						],
					},
				],
			}),
		);
		const told = await d.describe(route(`${L}/undo`), { part: 'mongo' });
		expect(told.rows[0]).toEqual({
			label: 'mongo serves from',
			now: { text: 'data-1', chip: null },
			after: { text: 'back to app-1', chip: null },
		});
		expect(told.means).toBe('the kept copy on app-1 starts again and mongo’s name points back to it');
	});

	it('remove the old copy: on which server, and that Undo move ends', async () => {
		const { d, layouts } = describer();
		layouts.view.mockResolvedValue(layout({ kept: [{ part: 'search', from: 'app-1', to: 'data-1' }] }));
		const told = await d.describe(route(`${L}/remove-old`), { part: 'search' });
		expect(told.rows[0]).toEqual({
			label: 'Old copy',
			now: { text: 'search on app-1', chip: null },
			after: { text: 'removed', chip: 'r' },
		});
		expect(told.means).toBe(
			'the old search copy on app-1 is deleted with its data; Undo move is no longer possible',
		);
		expect(told.generic).toBe('An old data copy was removed from another device.');
		layouts.view.mockResolvedValue(layout());
		expect((await d.describe(route(`${L}/remove-old`), {})).named).toBe(': old copy on — removed');
	});
});

describe('restarts and deploy approvals (owner msg 62)', () => {
	const ghRepo = {
		...repo,
		sourceCode: { vendor: 'github', repository: 'Kaizer-Systems/saha-textile', keyId: 'gh' },
		environments: [
			...repo.environments,
			{ name: 'production', label: 'Production', cloudId: 'do', domains: [], branch: '' },
		],
	};
	const withGithub = () => {
		const t = describer();
		Object.assign(t.projects, {
			repository: () => ({ project: { ...project, keys: [{ id: 'gh' }] }, repo: ghRepo }),
			valueOf: async () => 'gh-key',
		});
		return t;
	};

	it('a restart: the container, and that the shop pauses for a data service', async () => {
		const { d } = describer();
		const web = await d.describe(route(`${P}/server-restart/staging`), { part: 'worker', server: 'app-1' });
		expect(web.rows[0]).toEqual({
			label: 'Container',
			now: { text: 'worker running on app-1', chip: null },
			after: { text: 'worker restarted', chip: null },
		});
		expect(web.vendor).toBe('Staging');
		expect(web.where).toBe('Staging · app-1 · the Deploy workflow’s restart');
		expect(web.means).toBe('worker on app-1 stops and starts again');
		expect(web.named).toBe('worker on app-1: restart started');
		const mongo = await d.describe(route(`${P}/server-restart/production`), { part: 'mongo', server: 'data-1' });
		expect(mongo.rows[0]?.after.text).toBe('mongo restarted (the shop pauses while mongo restarts)');
		expect(mongo.means).toBe(
			'mongo on data-1 stops and starts again (the shop pauses while mongo restarts); GitHub asks for your approval first',
		);
		expect((await d.describe(route(`${P}/server-restart/qa`), { part: 'api', server: 'x' })).vendor).toBe('qa');
	});

	it('a restart’s approval or rejection', async () => {
		const { d } = describer();
		const yes = await d.describe(route(`${P}/server-restart/production/review`), {
			part: 'redis',
			server: 'data-1',
			approve: true,
			runId: 5,
		});
		expect(yes.rows[0]).toEqual({
			label: 'Restart of redis on data-1',
			now: { text: 'waiting for approval', chip: null },
			after: { text: 'approved', chip: 'g' },
		});
		expect(yes.means).toBe(
			'GitHub runs the restart: redis on data-1 stops and starts again (the shop pauses while redis restarts)',
		);
		expect(yes.generic).toBe('A restart was approved from another device.');
		const no = await d.describe(route(`${P}/server-restart/production/review`), {
			part: 'redis',
			server: 'data-1',
		});
		expect(no.rows[0]?.after).toEqual({ text: 'rejected', chip: 'r' });
		expect(no.means).toBe('the restart does not run');
		expect(no.named).toBe('redis on data-1: restart rejected');
	});

	it('a deploy’s approval: the live release, the run’s commit and how many changes it brings', async () => {
		const { d } = withGithub();
		deployView.fn.mockResolvedValue({
			tags: [{ name: 'production-2026-12-06-1000', commit: 'aaa111', at: '' }],
			run: { id: 9, commit: 'c71d03aa99' },
		});
		const fetch = vi.fn(async (_url: string) => Response.json({ total_commits: 3 }));
		vi.stubGlobal('fetch', fetch);
		const yes = await d.describe(route(`${P}/server-deploy/production/review`), { runId: 9, approve: true });
		expect(fetch.mock.calls[0]?.[0]).toBe(
			'https://api.github.com/repos/Kaizer-Systems/saha-textile/compare/aaa111...c71d03aa99',
		);
		expect(yes.rows).toEqual([
			{
				label: 'Production',
				now: { text: 'production-2026-12-06-1000', chip: null },
				after: { text: 'c71d03a, 3 changes', chip: null },
			},
			{
				label: 'Deploy run 9',
				now: { text: 'waiting for approval', chip: null },
				after: { text: 'approved', chip: 'g' },
			},
		]);
		expect(yes.means).toBe(
			'Production goes from production-2026-12-06-1000 to c71d03a, 3 changes; its servers take it in waves',
		);
		expect(yes.named).toBe('Production · production-2026-12-06-1000 → c71d03a, 3 changes: deploy approved');
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(null, { status: 404 })),
		);
		const uncounted = await d.describe(route(`${P}/server-deploy/production/review`), { runId: 9, approve: true });
		expect(uncounted.rows[0]?.after.text).toBe('c71d03a');
		const no = await d.describe(route(`${P}/server-deploy/production/review`), { runId: 9 });
		expect(no.rows[0]?.after.text).toBe('unchanged');
		expect(no.means).toBe('the run stops; Production keeps production-2026-12-06-1000');
		expect(no.generic).toBe('A deploy was rejected from another device.');
		deployView.fn.mockResolvedValue({ tags: [], run: { id: 8, commit: 'x' } });
		const other = await d.describe(route(`${P}/server-deploy/production/review`), { runId: 9, approve: true });
		expect(other.rows[0]).toMatchObject({ now: { text: '—' }, after: { text: 'run 9' } });
		expect(other.means).toBe('Production goes from its live release to run 9; its servers take it in waves');
		deployView.fn.mockResolvedValue({ tags: [], run: null });
		expect((await d.describe(route(`${P}/server-deploy/production/review`), { runId: 9 })).means).toBe(
			'the run stops; Production keeps its live release',
		);
		// Without GitHub for the environment, the run's number alone.
		const { d: bare } = describer();
		expect((await bare.describe(route(`${P}/server-deploy/staging/review`), { runId: 4 })).named).toBe(
			'Staging · — → run 4: deploy rejected',
		);
	});

	it('a release that goes out during a freeze says until when and why, and is held back by nothing', async () => {
		const { d, projects } = withGithub();
		const until = '2026-12-28T24:00';
		projects.freezesNow.mockImplementation((_project, place) =>
			place.name === 'production'
				? [
						{ env: 'every environment', until, why: 'Year end' },
						{ env: 'Production', until: '2026-12-27T18:00', why: '' },
					]
				: [],
		);
		const frozen = [
			{
				label: 'Freeze on every environment',
				now: { text: 'until Mon, 28 Dec 2026, 24:00 · Year end', chip: null },
				after: { text: 'goes out during it', chip: 'a' },
			},
			{
				label: 'Freeze on Production',
				now: { text: 'until Sun, 27 Dec 2026, 18:00', chip: null },
				after: { text: 'goes out during it', chip: 'a' },
			},
		];
		deployView.fn.mockResolvedValue({ tags: [], run: { id: 9, commit: 'c71d03aa99' } });
		const start = (action: string) =>
			d.describe(route(`${P}/server-deploy/production`), { allowBlank: [], action });
		expect((await start('deploy')).rows.slice(1)).toEqual(frozen);
		expect((await start('rollback')).rows.slice(1)).toEqual(frozen);
		expect(projects.freezesNow.mock.calls[0]).toEqual([
			'saha-textile',
			expect.objectContaining({ name: 'production' }),
		]);
		const review = (approve: boolean) =>
			d.describe(route(`${P}/server-deploy/production/review`), { runId: 9, approve });
		expect((await review(true)).rows.slice(2)).toEqual(frozen);
		// A release that is stopped meets no freeze.
		expect((await review(false)).rows).toHaveLength(2);
		expect(
			(await d.describe(route(`${P}/server-deploy/staging`), { allowBlank: [], action: 'deploy' })).rows,
		).toHaveLength(1);
	});

	it('Live deploy’s start and Roll back, read with the route’s own schema (owner msg 64, review R5 F3 and F8)', async () => {
		const { d } = withGithub();
		deployView.fn.mockResolvedValue({
			branch: 'main',
			tags: [{ name: 'production-20261206-100000-aaaa1111' }, { name: 'production-20261201-090000-bbbb2222' }],
		});
		const start = await d.describe(route(`${P}/server-deploy/production`), { allowBlank: [] });
		expect(deployView.fn.mock.calls.at(-1)?.slice(0, 4)).toEqual([
			'Kaizer-Systems/saha-textile',
			'production',
			'production',
			'gh-key',
		]);
		expect(start.vendor).toBe('Production');
		expect(start.rows).toEqual([
			{
				label: 'Production',
				now: { text: 'production-20261206-100000-aaaa1111', chip: null },
				after: { text: 'the newest commit on main', chip: null },
			},
		]);
		expect(start.where).toBe('Production · GitHub’s production environment · the Deploy workflow');
		expect(start.means).toBe('Production deploys the newest commit on main');
		expect(start.named).toBe('Production: deploy');
		expect(start.generic).toBe('A deploy was started from another device.');
		// The phone's rollback sheet and Live deploy's Roll back send exactly this body (R5 F8).
		const back = await d.describe(route(`${P}/server-deploy/production`), { allowBlank: [], action: 'rollback' });
		expect(back.rows[0]?.after.text).toBe('production-20261201-090000-bbbb2222 (the previous release)');
		expect(back.means).toBe(
			'Production swaps production-20261201-090000-bbbb2222 back in from the images on its servers',
		);
		expect(back.named).toBe('Production: roll back to the previous release');
		expect(back.generic).toBe('A rollback was started from another device.');
		const full = await d.describe(route(`${P}/server-deploy/production`), {
			allowBlank: ['MSG91_AUTH_KEY'],
			rotate: true,
			restartDatabase: true,
		});
		expect(full.rows.map((r) => [r.label, r.now.text, r.after.text, r.after.chip])).toEqual([
			['Production', 'production-20261206-100000-aaaa1111', 'the newest commit on main', null],
			['Database, Redis and search secrets', 'as they run', 'changed ones applied', 'a'],
			['Database', 'running', 'restarts now, about 20 s', 'r'],
			['Allowed blank', '—', 'MSG91_AUTH_KEY', null],
		]);
		expect(full.means).toBe(
			'Production deploys the newest commit on main; the changed database, Redis and search secrets are applied on its servers before the switch; the database restarts now (about 20 s) and the shop pauses meanwhile; it runs without MSG91_AUTH_KEY',
		);
		expect(full.named).toBe('Production: deploy with rotation and a database restart');
		const later = await d.describe(route(`${P}/server-deploy/production`), { allowBlank: [], rotate: true });
		expect(later.rows[2]?.after).toEqual({ text: 'takes its new keyfile at its next restart', chip: null });
		const older = await d.describe(route(`${P}/server-deploy/production`), {
			allowBlank: [],
			tag: 'production-20261201-090000-bbbb2222',
		});
		expect(older.rows[0]?.after.text).toBe('production-20261201-090000-bbbb2222');
		expect(older.means).toBe('Production deploys the older version production-20261201-090000-bbbb2222');
		const picked = await d.describe(route(`${P}/server-deploy/production`), { allowBlank: [], branch: 'fix-1' });
		expect(picked.means).toBe('Production deploys the newest commit on fix-1');
		// GitHub unread: Now is unread, the previous release unnamed, the branch the environment's own.
		deployView.fn.mockRejectedValue(new Error('GitHub down'));
		const unread = await d.describe(route(`${P}/server-deploy/production`), { allowBlank: [], action: 'rollback' });
		expect(unread.rows[0]).toMatchObject({ now: { text: '—' }, after: { text: 'the previous release' } });
		expect((await d.describe(route(`${P}/server-deploy/production`), { allowBlank: [] })).means).toBe(
			'Production deploys the newest commit on its branch',
		);
	});

	it('Live deploy: what the route refuses, it says so; a broken repository fails closed', async () => {
		const { d, projects } = withGithub();
		const bad = await d.describe(route(`${P}/server-deploy/production`), {
			allowBlank: [],
			action: 'rollback',
			rotate: true,
		});
		expect(bad.rows).toEqual([
			{ label: 'Production', now: { text: '—', chip: null }, after: { text: 'refused', chip: 'r' } },
		]);
		expect(bad.means).toBe('nothing changes: A rollback only swaps the previous release back in.');
		expect(bad.named).toBe('Production: refused');
		expect(bad.generic).toBe('A deploy was refused.');
		const local = await d.describe(route(`${P}/server-deploy/local`), { allowBlank: [] });
		expect(local.means).toBe('nothing changes: Local runs on this computer, so it runs the local pipeline.');
		Object.assign(projects, {
			repository: () => ({
				project: { ...project, keys: [{ id: 'gh' }] },
				repo: {
					...ghRepo,
					environments: [
						{ name: 'staging', label: 'Staging', cloudId: 'do', domains: [], branch: 'staging' },
					],
				},
			}),
		});
		deployView.fn.mockResolvedValue({ branch: 'staging', tags: [] });
		expect((await d.describe(route(`${P}/server-deploy/staging`), { allowBlank: [] })).means).toBe(
			'Staging deploys the newest commit on staging',
		);
		const { d: broken } = describer();
		await expect(broken.describe(route(`${P}/server-deploy/staging`), { allowBlank: [] })).rejects.toThrow();
	});
});

describe('Ship’s GitHub forms (owner msg 64, review R5 F3 and F11), read by their senders', () => {
	let n = 0;
	/** GitHub's answers by path; a fresh read key each time, so the senders' short cache never answers. */
	function github(answers: Record<string, unknown>) {
		const t = describer();
		t.products.readContext.mockResolvedValue({
			state: 'ok',
			data: { zones: [], key: `gh-read-${++n}`, repository: 'Kaizer-Systems/saha-textile', id: null },
		});
		const fetch = vi.fn(async (url: string) => {
			const path = url.replace('https://api.github.com/repos/Kaizer-Systems/saha-textile', '');
			const hit = Object.entries(answers).find(([k]) => path.startsWith(k));
			if (!hit) return new Response('{}', { status: 404 });
			if (hit[1] instanceof Error) throw hit[1];
			return Response.json(hit[1]);
		});
		vi.stubGlobal('fetch', fetch);
		return { ...t, fetch };
	}
	const WAITING = {
		'/actions/runs?status=waiting': {
			workflow_runs: [{ id: 12, run_number: 40, name: 'Release', head_branch: 'main', status: 'waiting' }],
		},
		'/actions/runs/12/pending_deployments': [
			{ environment: { id: 1, name: 'staging' } },
			{ environment: { id: 2, name: 'production' } },
		],
	};
	const form = (d: CloudDescriber, path: string, body: Record<string, unknown>) =>
		d.describe(route(`${P}/products/${path}`), body);

	it('Approvals: every environment the run waits on, and a reject sent with spaces is a reject (R5 F11)', async () => {
		const { d } = github(WAITING);
		const no = await form(d, 'approvals/form/pin', { id: '12', values: { state: ' rejected ' } });
		expect(no.vendor).toBe('GitHub');
		expect(no.rows).toEqual([
			{
				label: '#40 Release · main · waiting → staging',
				now: { text: 'waiting for approval', chip: null },
				after: { text: 'rejected', chip: 'r' },
			},
			{
				label: '#40 Release · main · waiting → production',
				now: { text: 'waiting for approval', chip: null },
				after: { text: 'rejected', chip: 'r' },
			},
		]);
		expect(no.where).toBe('GitHub · staging, production · Ship › Approvals');
		expect(no.means).toBe('the run stops here; staging, production keep the release it runs');
		expect(no.named).toBe('staging, production: release rejected');
		expect(no.generic).toBe('A deploy was rejected from another device.');
		const { d: d2, projects } = github({
			...WAITING,
			'/actions/runs/12/pending_deployments': [{ environment: { id: 2, name: 'production' } }],
		});
		projects.freezesNow.mockReturnValueOnce([{ env: 'Production', until: '2026-12-28T24:00', why: 'Sale' }]);
		expect((await form(d2, 'approvals/form/pin', { id: '12', values: { state: 'approved' } })).rows).toEqual([
			{
				label: '#40 Release · main · waiting → production',
				now: { text: 'waiting for approval', chip: null },
				after: { text: 'approved', chip: 'g' },
			},
			{
				label: 'Freeze on Production',
				now: { text: 'until Mon, 28 Dec 2026, 24:00 · Sale', chip: null },
				after: { text: 'goes out during it', chip: 'a' },
			},
		]);
		const yes = await form(d2, 'approvals/form/pin', { id: '12', values: { state: 'approved' } });
		expect(yes.means).toBe('the release goes on to production: its deploy job runs on the servers');
		expect(yes.rows[0]?.after).toEqual({ text: 'approved', chip: 'g' });
		const one = await form(d2, 'approvals/form/pin', { id: '12', values: { state: 'rejected' } });
		expect(one.means).toBe('the run stops here; production keeps the release it runs');
		// What the sender refuses is said as refused: no decision, or a run no longer waiting.
		const none = await form(d2, 'approvals/form/pin', { id: '12', values: {} });
		expect(none.rows).toEqual([
			{ label: 'Release approval', now: { text: '—', chip: null }, after: { text: 'refused', chip: 'r' } },
		]);
		expect(none.means).toBe('nothing changes: Fill in state.');
		expect(none.named).toBe('Release approval: refused');
		expect((await form(d2, 'approvals/form/pin', { id: '13', values: { state: 'approved' } })).means).toBe(
			'nothing changes: That release is no longer waiting.',
		);
	});

	it('without GitHub, or with GitHub down, the table says it could not read it', async () => {
		const { d, products } = github({});
		products.readContext.mockResolvedValueOnce({ state: 'not-connected', message: 'GitHub is not connected.' });
		const off = await form(d, 'rollback/form/fast', { values: { environment: 'staging' } });
		expect(off.rows[0]).toEqual({
			label: 'Roll back',
			now: { text: '—', chip: null },
			after: { text: 'not known', chip: null },
		});
		expect(off.means).toBe(
			'what it changes could not be read (GitHub is not connected.); the request is sent as it is',
		);
		expect(off.named).toBe('Roll back: sent');
		expect(off.where).toBe('GitHub · Roll back');
		products.readContext.mockRejectedValueOnce(new Error('boom'));
		expect((await form(d, 'pipeline/form/rerun', { id: '1' })).means).toBe(
			'what it changes could not be read (GitHub could not be read); the request is sent as it is',
		);
		const { d: down } = github({ '/actions/runs?status=waiting': new Error('offline') });
		const unread = await form(down, 'approvals/form/pin', { id: '12', values: { state: 'approved' } });
		expect(unread.rows[0]?.after.text).toBe('not known');
	});

	it('Roll back and Deploy an older version: the target’s live release, then the previous or the tag', async () => {
		const { d } = github({
			'/actions/workflows/deploy.yml': { name: 'Deploy', path: '.github/workflows/deploy.yml' },
		});
		deployView.fn.mockResolvedValue({
			branch: 'production',
			tags: [{ name: 'production-20261206-100000-aaaa1111' }, { name: 'production-20261201-090000-bbbb2222' }],
		});
		const back = await form(d, 'rollback/form/fast', { values: { environment: 'production' } });
		expect(deployView.fn.mock.calls.at(-1)?.slice(0, 3)).toEqual([
			'Kaizer-Systems/saha-textile',
			'production',
			'production',
		]);
		expect(back.vendor).toBe('Production');
		expect(back.rows[0]).toEqual({
			label: 'Production',
			now: { text: 'production-20261206-100000-aaaa1111', chip: null },
			after: { text: 'production-20261201-090000-bbbb2222 (the previous release)', chip: null },
		});
		expect(back.named).toBe('Production: roll back to the previous release');
		const older = await form(d, 'rollback/form/confirm', {
			values: { tag: 'production-20261201-090000-bbbb2222' },
		});
		expect(older.means).toBe('Production deploys the older version production-20261201-090000-bbbb2222');
		expect(older.named).toBe('Production: deploy the older version production-20261201-090000-bbbb2222');
		expect((await form(d, 'rollback/form/fast', { values: { environment: 'qa' } })).means).toBe(
			'nothing changes: Choose where.',
		);
		expect((await form(d, 'rollback/form/confirm', { values: { tag: 'v1' } })).means).toBe(
			'nothing changes: Choose a release tag.',
		);
		// A target no environment of this repository deploys to is named by itself.
		deployView.fn.mockResolvedValue({ branch: 'development', tags: [] });
		const dev = await form(d, 'pipeline/form/start', {
			values: { workflow: 'deploy.yml', ref: 'main', environment: 'development' },
		});
		expect(dev.vendor).toBe('development');
	});

	it('Pipeline › Start: deploy.yml deploys, Deploy tools restarts the console, any other workflow can change servers', async () => {
		const { d, fetch } = github({
			'/actions/workflows/deploy.yml': { name: 'Deploy', path: '.github/workflows/deploy.yml' },
			'/actions/workflows/deploy-tools.yml': { name: 'Deploy tools', path: '.github/workflows/deploy-tools.yml' },
			'/actions/workflows/ci.yml': { name: 'CI', path: '.github/workflows/ci.yml' },
		});
		deployView.fn.mockResolvedValue({ branch: 'staging', tags: [{ name: 'staging-20261206-100000-aaaa1111' }] });
		const deploy = await form(d, 'pipeline/form/start', {
			values: { workflow: 'deploy.yml', ref: 'feat/x', environment: 'staging' },
		});
		expect(fetch.mock.calls[0]?.[0]).toBe(
			'https://api.github.com/repos/Kaizer-Systems/saha-textile/actions/workflows/deploy.yml',
		);
		expect(deploy.vendor).toBe('Staging');
		expect(deploy.rows[0]).toEqual({
			label: 'Staging',
			now: { text: 'staging-20261206-100000-aaaa1111', chip: null },
			after: { text: 'the newest commit on feat/x', chip: null },
		});
		const tools = await form(d, 'pipeline/form/start', {
			values: { workflow: 'deploy-tools.yml', ref: 'main', environment: 'staging' },
		});
		expect(tools.rows).toEqual([
			{
				label: 'Release Console on its server',
				now: { text: 'running', chip: null },
				after: { text: 'restarts from main', chip: null },
			},
		]);
		expect(tools.means).toBe('the console on its server restarts from main: Deploy tools redeploys it');
		expect(tools.named).toBe('Deploy tools: the console restarts from main');
		expect(tools.where).toBe('GitHub · Deploy tools (.github/workflows/deploy-tools.yml)');
		const ci = await form(d, 'pipeline/form/start', {
			values: { workflow: 'ci.yml', ref: 'main', environment: 'staging' },
		});
		expect(ci.rows).toEqual([
			{ label: 'CI', now: { text: '—', chip: null }, after: { text: 'runs from main', chip: null } },
		]);
		expect(ci.means).toBe('CI runs from main with the repository’s secrets, and can change servers');
		expect(ci.named).toBe('CI: started on main');
		expect(ci.generic).toBe('A workflow was started from another device.');
		expect(
			(
				await form(d, 'pipeline/form/start', {
					values: { workflow: 'deploy.yml', ref: 'main', environment: 'qa' },
				})
			).means,
		).toBe('nothing changes: Choose an environment.');
	});

	it('Pipeline › Run again: the run whose failed jobs start again on the same commit', async () => {
		const { d } = github({
			'/actions/runs/77': {
				name: 'Deploy',
				head_sha: 'abcdef1234',
				conclusion: 'failure',
				display_title: 'Deploy staging main',
			},
			'/actions/runs/78': new Error('offline'),
		});
		const again = await form(d, 'pipeline/form/rerun', { id: '77' });
		expect(again.rows).toEqual([
			{
				label: 'Deploy · run 77',
				now: { text: 'failure', chip: null },
				after: { text: 'its failed jobs run again', chip: null },
			},
		]);
		expect(again.where).toBe('GitHub · Deploy · Deploy staging main');
		expect(again.means).toBe('the failed jobs run again on the same commit (abcdef1); a deploy run deploys again');
		expect(again.named).toBe('Deploy: run 77 again');
		expect(again.generic).toBe('A workflow run was started again from another device.');
		const unread = await form(d, 'pipeline/form/rerun', { id: '78' });
		expect(unread.rows[0]).toMatchObject({ label: 'The workflow · run 78', now: { text: '—' } });
		expect(unread.where).toBe('GitHub · The workflow');
		expect(unread.means).toBe('the failed jobs run again on the same commit; a deploy run deploys again');
		expect((await form(d, 'pipeline/form/rerun', {})).means).toBe('nothing changes: Choose a run.');
	});

	it('Secrets › Variables: the value now and after, where, or its deletion', async () => {
		const { d } = github({
			'/environments/staging/variables/SERVER_SSH_HOST': { name: 'SERVER_SSH_HOST', value: '10.0.0.5' },
			'/actions/variables/API_HOST': new Error('offline'),
		});
		const host = await form(d, 'secrets/form/variables', {
			id: 'staging:SERVER_SSH_HOST',
			values: { value: '10.0.0.9' },
		});
		expect(host.rows).toEqual([
			{
				label: 'SERVER_SSH_HOST',
				now: { text: '10.0.0.5', chip: null },
				after: { text: '10.0.0.9', chip: null },
			},
		]);
		expect(host.where).toBe('GitHub · environment staging · Actions variables');
		expect(host.means).toBe('deploys read SERVER_SSH_HOST as 10.0.0.9');
		expect(host.named).toBe('SERVER_SSH_HOST: saved');
		expect(host.generic).toBe('A GitHub Actions variable was changed from another device.');
		const same = await form(d, 'secrets/form/variables', {
			id: 'staging:SERVER_SSH_HOST',
			values: { value: '10.0.0.5' },
		});
		expect(same.rows[0]?.after.text).toBe('unchanged');
		const gone = await form(d, 'secrets/form/variables', {
			id: 'staging:SERVER_SSH_HOST',
			values: { delete: true },
		});
		expect(gone.rows[0]?.after).toEqual({ text: 'deleted', chip: 'r' });
		expect(gone.means).toBe('SERVER_SSH_HOST is deleted; deploys that read it no longer get it');
		expect(gone.named).toBe('SERVER_SSH_HOST: deleted');
		const fresh = await form(d, 'secrets/form/variables', { id: 'new', values: { name: 'api_url', value: '' } });
		expect(fresh.rows[0]).toMatchObject({ label: 'API_URL', now: { text: '—' }, after: { text: 'empty' } });
		expect(fresh.where).toBe('GitHub · the whole repository · Actions variables');
		expect(fresh.means).toBe('deploys read API_URL as empty');
		const long = await form(d, 'secrets/form/variables', { id: ':API_HOST', values: { value: 'x'.repeat(90) } });
		expect(long.rows[0]?.now.text).toBe('—');
		expect(long.rows[0]?.after.text).toBe(`${'x'.repeat(79)}…`);
		expect((await form(d, 'secrets/form/variables', { values: { name: '1x' } })).means).toBe(
			'nothing changes: Name: capitals, digits and _.',
		);
	});
});

describe('Run › Layout › Save (review R5 F2)', () => {
	const L = `${P}/layout/staging/save`;
	const file = {
		version: 1,
		environment: 'staging',
		servers: {
			'app-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['api'] },
			'data-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['mongo'] },
		},
	};
	const answer = (over: Record<string, unknown> = {}) => ({
		layout: file,
		previous: { ...file, servers: { 'app-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['api', 'mongo'] } } },
		problems: [],
		plan: { changes: [{ kind: 'new-server', words: 'data-1 is new: mongo.' }] },
		...over,
	});
	const firewall = (name: string, rules: Record<string, unknown>[]) => ({
		id: `fw-${name}`,
		name,
		inbound_rules: rules,
		outbound_rules: [],
		droplet_ids: [],
		tags: [],
	});

	it('the parts that move, each droplet’s tag and each Cloud Firewall’s new allowances, as Save decides them', async () => {
		const { d, layouts } = describer();
		layouts.saveEffects.mockResolvedValue({
			answer: answer(),
			steps: [
				{
					server: 'app-1',
					droplet: { id: 1, tags: ['web'], publicIp: null },
					tag: 'saha-textile-staging-app-1',
					tagNow: true,
					existing: firewall('saha-textile-staging-app-1', [
						{ protocol: 'tcp', ports: '443', sources: { addresses: ['1.1.1.1/32'] } },
					]),
					wanted: {},
					body: {
						inbound_rules: [
							{
								protocol: 'tcp',
								ports: '443',
								sources: { addresses: ['1.1.1.1/32', '2.2.2.2/32', '3.3.3.3/32'] },
							},
							{ protocol: 'tcp', ports: '22', sources: { addresses: ['4.4.4.4/32'] } },
						],
					},
				},
				{
					server: 'data-1',
					droplet: { id: 2, tags: [], publicIp: null },
					tag: 'saha-textile-staging-data-1',
					tagNow: true,
					existing: null,
					wanted: {
						inbound_rules: [
							{
								protocol: 'tcp',
								ports: '27017',
								sources: { tags: ['saha-textile-staging-app-1'], droplet_ids: [1] },
							},
						],
					},
					body: null,
				},
				{
					server: 'data-2',
					droplet: null,
					tag: 'saha-textile-staging-data-2',
					tagNow: false,
					existing: null,
					wanted: { inbound_rules: [{ protocol: 'icmp', sources: { addresses: ['0.0.0.0/0'] } }] },
					body: null,
				},
				{
					server: 'same-1',
					droplet: { id: 3, tags: ['saha-textile-staging-same-1'], publicIp: null },
					tag: 'saha-textile-staging-same-1',
					tagNow: false,
					existing: firewall('same', [{ protocol: 'tcp', ports: '80', sources: { tags: ['x'] } }]),
					wanted: {},
					body: { inbound_rules: [{ protocol: 'tcp', ports: '80', sources: { tags: ['x'] } }, 'junk'] },
				},
			],
		});
		const told = await d.describe(route(L), { layout: file });
		expect(layouts.saveEffects).toHaveBeenCalledWith('saha-textile', 'saha-textile', 'staging', file);
		expect(told.vendor).toBe('Staging');
		expect(told.rows.map((r) => [r.label, r.now.text, r.after.text])).toEqual([
			['mongo serves from', 'app-1', 'data-1 after the deploy'],
			['app-1 droplet tags', 'web', '+ saha-textile-staging-app-1'],
			[
				'app-1 Cloud Firewall',
				'saha-textile-staging-app-1: 1 allowance',
				'+ tcp 443 from 2 addresses; tcp 22 from 4.4.4.4/32',
			],
			['data-1 droplet tags', 'none', '+ saha-textile-staging-data-1'],
			['data-1 Cloud Firewall', 'none', 'set once the deploy has finished'],
			['data-2 Cloud Firewall', 'none', 'waits for its droplet'],
		]);
		expect(told.where).toBe('Staging · DigitalOcean Cloud Firewalls · the layout’s pull request');
		expect(told.means).toBe(
			'data-1 is new: mongo; the Cloud Firewalls of app-1 gain the new allowances now; nothing is removed until the deploy has finished; the layout’s pull request opens; Save never deploys',
		);
		expect(told.named).toBe('Staging layout: data-1 is new: mongo');
		expect(told.generic).toBe('A layout was saved from another device.');
	});

	it('without the DigitalOcean key, nothing moving, or no live layout', async () => {
		const { d, layouts } = describer();
		layouts.saveEffects.mockResolvedValue({
			answer: answer({ previous: null, plan: { changes: [] } }),
			steps: null,
		});
		const told = await d.describe(route(L), { layout: file });
		expect(told.rows.map((r) => [r.label, r.now.text])).toEqual([
			['api serves from', '—'],
			['mongo serves from', '—'],
		]);
		expect(told.means).toBe(
			'the Cloud Firewalls wait for the DigitalOcean full-access key (Connections); the layout’s pull request opens; Save never deploys',
		);
		expect(told.named).toBe('Staging layout: saved');
		layouts.saveEffects.mockResolvedValue({
			answer: answer({ layout: file, previous: file, plan: { changes: [] } }),
			steps: [],
		});
		const same = await d.describe(route(L), { layout: file });
		expect(same.rows).toEqual([
			{
				label: 'Layout file',
				now: { text: 'as committed', chip: null },
				after: { text: 'saved as edited', chip: null },
			},
		]);
		expect(same.means).toBe('the layout’s pull request opens; Save never deploys');
	});

	it('a layout it cannot plan: the plan’s own problems, or none read', async () => {
		const { d, layouts } = describer();
		layouts.saveEffects.mockResolvedValue({
			answer: answer({ plan: null, layout: null, problems: ['servers: missing.'] }),
			steps: null,
		});
		const told = await d.describe(route(L), { layout: file });
		expect(told.rows).toEqual([
			{ label: 'Layout', now: { text: '—', chip: null }, after: { text: 'could not be planned', chip: null } },
		]);
		expect(told.means).toBe('what it changes could not be read (servers: missing.); the request is sent as it is');
		expect(told.named).toBe('Staging layout: saved');
		layouts.saveEffects.mockResolvedValue({ answer: answer({ problems: [], layout: null }), steps: null });
		expect((await d.describe(route(L), { layout: file })).means).toBe(
			'what it changes could not be read; the request is sent as it is',
		);
		layouts.saveEffects.mockRejectedValue(new Error('down'));
		expect((await d.describe(route(L), { layout: file })).rows[0]?.after.text).toBe('could not be planned');
		layouts.saveEffects.mockClear();
		expect((await d.describe(route(L), { layout: { version: 2 } })).rows[0]?.after.text).toBe(
			'could not be planned',
		);
		expect(layouts.saveEffects).not.toHaveBeenCalled();
	});
});
