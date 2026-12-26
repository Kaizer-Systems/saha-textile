import { resolve } from 'node:path';

import { beforeEach, expect, it, vi } from 'vitest';

const build = vi.hoisted(() => ({
	mkdir: vi.fn(),
	writeFile: vi.fn(),
	templates: [],
	log: vi.fn(),
	error: vi.fn(),
}));

vi.mock('node:fs/promises', async (original) => ({
	...(await original()),
	mkdir: build.mkdir,
	writeFile: build.writeFile,
}));
vi.mock('../src/templates.mjs', () => ({ TEMPLATES: build.templates, render: (template) => template.html }));

beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	build.templates.length = 0;
});

/** Runs the build as `node src/build.mjs …args`, with INIT_CWD as pnpm sets it (or unset). */
async function runBuild(args = [], initCwd) {
	const previous = { code: process.exitCode, argv: process.argv, initCwd: process.env.INIT_CWD };
	const log = vi.spyOn(console, 'log').mockImplementation(build.log);
	const error = vi.spyOn(console, 'error').mockImplementation(build.error);
	try {
		process.exitCode = undefined;
		process.argv = [process.argv[0], 'build.mjs', ...args];
		if (initCwd === undefined) delete process.env.INIT_CWD;
		else process.env.INIT_CWD = initCwd;
		await import('../src/build.mjs');
		return process.exitCode;
	} finally {
		process.exitCode = previous.code;
		process.argv = previous.argv;
		if (previous.initCwd === undefined) delete process.env.INIT_CWD;
		else process.env.INIT_CWD = previous.initCwd;
		log.mockRestore();
		error.mockRestore();
	}
}

const receipt = (html, subject = 'Receipt {{order_number}}') => ({
	name: 'receipt',
	c: 1,
	subject,
	variables: { order_number: 'order number', unused: 'sent, never shown' },
	html,
});
const written = () => Object.fromEntries(build.writeFile.mock.calls.map(([path, content]) => [path, content]));

it('writes each template as saha_textile_email_<key>.html with the environment tokens kept, and an index', async () => {
	const html = '<a href="[[shop_origin]]">Order details</a>';
	build.templates.push(receipt(html));
	await expect(runBuild()).resolves.toBeUndefined();
	expect(build.mkdir).toHaveBeenCalledWith(expect.stringMatching(/[/\\]dist$/), { recursive: true });
	const files = written();
	const paths = Object.keys(files);
	expect(paths).toHaveLength(2);
	expect(paths[0]).toMatch(/[/\\]dist[/\\]saha_textile_email_receipt\.html$/);
	expect(files[paths[0]]).toBe(html);
	expect(paths[1]).toMatch(/[/\\]dist[/\\]index\.json$/);
	expect(JSON.parse(files[paths[1]])).toEqual([
		{
			key: 'receipt',
			name: 'saha_textile_email_receipt',
			c: 'C1',
			subject: 'Receipt {{order_number}}',
			variables: ['order_number'],
			file: 'saha_textile_email_receipt.html',
			bytes: Buffer.byteLength(html),
		},
	]);
	expect(build.log).toHaveBeenCalledWith('1 templates written to dist');
});

it('fills the tokens from an environment’s values file into dist/<env>', async () => {
	build.templates.push(receipt('<p>[[legal_name]] (GSTIN [[gstin]])</p>[[store_list]]'));
	await expect(runBuild(['--env', 'production'])).resolves.toBeUndefined();
	const [path, html] = build.writeFile.mock.calls[0];
	expect(path).toMatch(/[/\\]dist[/\\]production[/\\]saha_textile_email_receipt\.html$/);
	expect(html).toContain('<p>K.R. Marketing (GSTIN 19DBYPS6736R1ZZ)</p>');
	expect(html).toContain(
		'(run separately from the online shop) · <a href="https://sahatextile.com/en/contact-us#stores"',
	);
	expect(build.log).toHaveBeenCalledWith(expect.stringMatching(/^1 templates written to dist[/\\]production$/));
});

it('writes to --out, read from where the command was typed', async () => {
	build.templates.push(receipt('<p>[[gstin]]</p>'));
	await runBuild(['--env', 'production', '--out', 'register'], '/tmp/typed-here');
	expect(build.mkdir).toHaveBeenCalledWith(resolve('/tmp/typed-here', 'register'), { recursive: true });
	vi.resetModules();
	await runBuild(['--env', 'production', '--out', 'register']);
	expect(build.mkdir).toHaveBeenLastCalledWith(resolve('register'), { recursive: true });
});

it('refuses an environment name that is not a plain word', async () => {
	await expect(runBuild(['--env', '../secrets'])).rejects.toThrow('Unknown environment “../secrets”');
	expect(build.writeFile).not.toHaveBeenCalled();
});

it('returns an error status, names invalid body and subject markup, and writes nothing', async () => {
	build.templates.push(receipt('<img src="relative.png">', '{{> heading}}'));
	await expect(runBuild()).resolves.toBe(1);
	expect(build.error).toHaveBeenCalledWith(
		'receipt: an image without an absolute address\nreceipt subject: “>” (partials, inverse) is not supported',
	);
	expect(build.mkdir).not.toHaveBeenCalled();
	expect(build.writeFile).not.toHaveBeenCalled();
	expect(build.log).not.toHaveBeenCalled();
});

it('refuses a subject longer than MSG91 takes, Handlebars included', async () => {
	build.templates.push(receipt('<p>Paid.</p>', `{{#if paid}}${'Paid '.repeat(50)}{{/if}}`));
	await expect(runBuild()).resolves.toBe(1);
	expect(build.error).toHaveBeenCalledWith('receipt subject: 269 characters, more than the 255 MSG91 takes');
	expect(build.writeFile).not.toHaveBeenCalled();
});

it('names a mark the values file does not fill', async () => {
	build.templates.push(receipt('<p>[[gstin]] [[unknown_mark]] [[unknown_mark]]</p>'));
	await expect(runBuild(['--env', 'production'])).resolves.toBe(1);
	expect(build.error).toHaveBeenCalledWith('receipt: [[unknown_mark]] has no value');
	expect(build.writeFile).not.toHaveBeenCalled();
});
