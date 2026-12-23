#!/usr/bin/env node
/**
 * One-off check (gift card face brief, approved 11 Dec 2026): for every gift card design picture in a folder, would
 * the card's words sit on busy art? It reads the words area of each side (from 7% to 43% of the width, the right side
 * mirrored; from 11% to 64% of the height: the logo label down to the names) and lists every design whose chosen side
 * is busy, with the other side's reading, so a design can be set to "Words on the card: Right" where that side is
 * calmer. It only reads files: nothing is changed anywhere.
 *
 *   node scripts/check-gift-card-words-side.mjs [folder] [--all]
 *
 * The folder defaults to the Codex artwork (_artwork/gift-card-migration/continuation/saha-textile-gift-card-designs);
 * its saha-textile-gift-card-designs.json, when present, lists and names the designs. Busy is the admin's own rule for the
 * left half (Add a design: a luminance spread of 0.18 or more), or edges dense enough to cross the letters (a mean
 * step between neighbouring pixels of 0.06 or more).
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const sharp = createRequire(join(ROOT, 'packages/adapters-image-sharp/package.json'))('sharp');

const args = process.argv.slice(2);
const all = args.includes('--all');
const folder = resolve(
	args.find((arg) => !arg.startsWith('--')) ??
		join(ROOT, '_artwork/gift-card-migration/continuation/saha-textile-gift-card-designs'),
);
const SPREAD = 0.18;
const EDGES = 0.06;

const channel = (value) => {
	const c = value / 255;
	return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = (r, g, b) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

/** The spread and edge density of one side's words area, read at 200 × 220 as the admin reads it. */
async function reading(file, side) {
	const meta = await sharp(file).metadata();
	const left = Math.round(meta.width * (side === 'left' ? 0.07 : 0.57));
	const area = {
		left,
		top: Math.round(meta.height * 0.11),
		width: Math.round(meta.width * 0.36),
		height: Math.round(meta.height * 0.53),
	};
	const { data, info } = await sharp(file)
		.extract(area)
		.resize(200, 220, { fit: 'fill' })
		.removeAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	const values = new Float64Array(info.width * info.height);
	for (let i = 0; i < values.length; i++) values[i] = luminance(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]);
	const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
	const spread = Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length);
	let steps = 0;
	let count = 0;
	for (let y = 0; y < info.height; y++)
		for (let x = 0; x < info.width - 1; x++) {
			steps += Math.abs(values[y * info.width + x + 1] - values[y * info.width + x]);
			count++;
		}
	for (let y = 0; y < info.height - 1; y++)
		for (let x = 0; x < info.width; x++) {
			steps += Math.abs(values[(y + 1) * info.width + x] - values[y * info.width + x]);
			count++;
		}
	const edges = steps / count;
	return { spread, edges, busy: spread >= SPREAD || edges >= EDGES };
}

const manifestFile = join(folder, 'saha-textile-gift-card-designs.json');
const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')) : [];
const named = new Map(manifest.map((design) => [design.file, design]));
// With a manifest, its designs only (the folder also holds a contact sheet of them all).
const files = manifest.length
	? manifest.map((design) => design.file)
	: readdirSync(folder)
			.filter((file) => /\.(png|jpe?g)$/i.test(file))
			.sort();
const rows = [];
for (const file of files) {
	const left = await reading(join(folder, file), 'left');
	const right = await reading(join(folder, file), 'right');
	const design = named.get(file);
	rows.push({ file, name: design ? `${design.name.en} ${design.variant}` : file, left, right });
}
const figure = (side) => `spread ${side.spread.toFixed(2)}, edges ${side.edges.toFixed(3)}${side.busy ? ' BUSY' : ''}`;
const busy = rows.filter((row) => row.left.busy);
console.log(`Gift card words side check: ${rows.length} designs in ${folder}`);
console.log(`Words on the left would sit on busy art in ${busy.length} design(s).`);
for (const row of all ? rows : busy) {
	const advice = !row.left.busy
		? 'left is calm'
		: !row.right.busy
			? 'set Words on the card: Right'
			: 'both sides busy: the art needs a calmer side';
	console.log(`- ${row.name} (${row.file}): left ${figure(row.left)} · right ${figure(row.right)} → ${advice}`);
}
