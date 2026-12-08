import assert from 'node:assert/strict';
import test from 'node:test';

import { LayoutError, parseYaml, readScalar, yamlText } from './layout/yaml.mjs';

test('reads the layout file of the brief (A2), comments and a { } over three lines included', () => {
	const text = [
		'# docker/production/layouts/production.yaml',
		'version: 1',
		'environment: production',
		'servers:',
		'  web-1: { region: blr1, size: s-2vcpu-4gb, parts: [shop, admin] }',
		'  db-1: { region: blr1, size: s-4vcpu-8gb,',
		'          parts: [mongo, redis, search],',
		'          volume: 100 }     # GB, a DigitalOcean volume',
		'copies:     # the same two-copy rule as today',
		'  api: 2',
		'accepted: []   # warnings accepted in writing (A10)',
		'',
	].join('\n');
	assert.deepEqual(parseYaml(text), {
		version: 1,
		environment: 'production',
		servers: {
			'web-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['shop', 'admin'] },
			'db-1': { region: 'blr1', size: 's-4vcpu-8gb', parts: ['mongo', 'redis', 'search'], volume: 100 },
		},
		copies: { api: 2 },
		accepted: [],
	});
});

test('reads lists of mappings, at the key or further in, and quoted text with its escapes', () => {
	const text = [
		'accepted:',
		'  - check: copies-one',
		'    by: "Moulik \\"M\\" P"',
		"    reason: 'it''s a test # not a comment'",
		'    warning: "line\\none\\ttab\\\\"',
		'  - plain',
		'others:',
		'- a',
		'- { x: 1, y: [] , z: {} }',
		'nested:',
		'  deeper:',
		'    leaf: -3',
		'crlf: yes\r',
	].join('\n');
	assert.deepEqual(parseYaml(text), {
		accepted: [
			{
				check: 'copies-one',
				by: 'Moulik "M" P',
				reason: "it's a test # not a comment",
				warning: 'line\none\ttab\\',
			},
			'plain',
		],
		others: ['a', { x: 1, y: [], z: {} }],
		nested: { deeper: { leaf: -3 } },
		crlf: 'yes',
	});
});

test('reads quotes inside { } and [ ], and a name with a colon in quotes', () => {
	assert.deepEqual(parseYaml('a: { "b": "x, y", c: \'it\'\'s\', d: ["]", \'[\'] }\n'), {
		a: { b: 'x, y', c: "it's", d: [']', '['] },
	});
	assert.deepEqual(parseYaml('list:\n  - "a: b"\n'), { list: ['a: b'] });
});

test('refuses what a layout file never uses, with the line', () => {
	const refused = (text, words) =>
		assert.throws(
			() => parseYaml(text),
			(error) => error instanceof LayoutError && error.message.includes(words),
			text,
		);
	refused('', 'empty');
	refused('# only a comment\n', 'empty');
	refused('  a: 1\n', 'left edge');
	refused('a: 1\n\tb: 2\n', 'tabs');
	refused('---\na: 1\n', 'one document');
	refused('a: 1\n...\n', 'one document');
	refused('a: "open\n', 'not closed');
	refused("a: 'open\n", 'not closed');
	refused('a: "bad\\q"\n', 'escape');
	refused('a: &anchor 1\n', 'anchors');
	refused('a: |\n', 'anchors');
	refused('a: b: c\n', 'quotes');
	refused('a: x]\n', 'quotes');
	refused('a:\n', 'no value');
	refused('a: 1\na: 2\n', 'twice');
	refused('__proto__: 1\n', 'cannot be a name');
	refused('a: { __proto__: 1 }\n', 'cannot be a name');
	refused('a: { b: 1, b: 2 }\n', 'twice');
	refused('just text\n', 'name: value');
	refused('a:\n  b: 1\n    c: 2\n', 'indented more');
	refused('a:\n  - x\n    - y\n', 'indented more');
	refused('a: 1\n  b: 2\n', 'indented more');
	refused('a: [1, 2\n', 'not closed');
	refused('a: { b }\n', 'name: value');
	refused('a: { b: 1 c: 2 }\n', 'expected , or }');
	refused('a: [{ b: 1 } c]\n', 'expected , or ]');
	refused('a: [1] x\n', 'follows the closing');
	refused('a: { 3: x }\n', 'name: value');
	refused('a: { b: }\n', 'missing');
	refused('a:\n  - x\nb: 1\n  c: 2\n', 'indented more');
	refused('- a\n', 'name: value');
});

test('readScalar and yamlText round trip', () => {
	assert.equal(readScalar('42', 1), 42);
	assert.equal(readScalar('007', 1), '007');
	assert.equal(readScalar('blr1', 1), 'blr1');
	for (const value of ['blr1', 'a b', '2026-12-06', '12', 'say "hi"', 'x\\y', 'tab\there', 'new\nline', '-', 3]) {
		assert.deepEqual(parseYaml(`v: ${yamlText(value)}\n`), { v: value }, String(value));
	}
	assert.equal(yamlText('owner'), 'owner');
	assert.equal(yamlText('12'), '"12"');
});
