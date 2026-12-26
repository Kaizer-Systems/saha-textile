/**
 * What MSG91 is given for every email template: its registered name, subject, variables and HTML, checked against
 * MSG91's Handlebars subset and our email rules. Without values the per-environment `[[tokens]]` are kept (for reading
 * and comparing); with an environment's values (`values/<env>.json`) they are filled, ready to paste into MSG91.
 *
 * How the filled values follow their source: KEPT AS REGISTERED, ON PURPOSE. They are written into the HTML that MSG91
 * stores, so every email shows what was registered: the online shop's trade name, GSTIN and principal place of
 * business as on its GST certificate (REG-06), the brand's stores as in Settings › Stores (`storeLocations`, English),
 * and the permanent logo and seal files in the production bucket's `email/` folder. Nothing refreshes them: when one
 * changes, its values file is edited, the templates are built again and each changed one is saved in MSG91 as an edit
 * of the same template (same name), which MSG91 approves again before it is sent.
 */
import { checkTemplate, fillTokens } from './check.mjs';
import { storeList } from './layout.mjs';
import { TEMPLATES, render } from './templates.mjs';

/**
 * The name a template is registered under in MSG91, which is also its MSG91 id. It says "email" so it never mixes with
 * the SMS templates onboarded into MSG91 after their DLT approval, and starts with the brand because MSG91 template IDs
 * are unique across all its customers (owner, 22 Dec 2026). It has no version suffix:
 * a later change is an edit of the same MSG91 template, not a new one (owner, 22 Dec 2026).
 */
export const registeredName = (key) => `saha_textile_email_${key}`;

/** The marks filled with an address, and those filled with text (escaped for HTML). */
// No template links to the admin any more: the staff invitation's link is sent by our server (owner, 23 Dec 2026).
const ADDRESSES = ['shop_origin', 'logo_url', 'seal_url'];
const TEXTS = ['legal_name', 'gstin', 'shop_address'];
const HTTPS = /^https:\/\/[^\s"'<>]+$/;
/** The longest subject MSG91's template editor takes ("Maximum length is 255.", seen 24 Dec 2026), Handlebars included. */
export const SUBJECT_MAX = 255;
const isText = (value) => typeof value === 'string' && value.trim() !== '';
const isStore = (store) => isText(store?.name) && isText(store?.address);
const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** Whether a template uses a variable: `{{key}}`, `{{{key}}}`, `{{#if key}}`, `{{#unless key}}` or `{{#each key}}`. */
const uses = (source, key) => new RegExp(`\\{\\{\\{?(#(if|unless|each) )?${key}\\}`).test(source);

/**
 * The `[[mark]]` values of one environment, from its values file: `{ tokens, problems }`. Every address must be https;
 * the trade name, GSTIN and address are text; `stores` is a list of `{ name, address }` (empty: no store list).
 */
export function tokenValues(values) {
	const given = values !== null && typeof values === 'object' ? values : {};
	const problems = [
		...ADDRESSES.filter((key) => !(typeof given[key] === 'string' && HTTPS.test(given[key]))).map(
			(key) => `${key} must be an https address`,
		),
		...TEXTS.filter((key) => !isText(given[key])).map((key) => `${key} must be text`),
		...(Array.isArray(given.stores) && given.stores.every(isStore)
			? []
			: ['stores must be a list of { name, address }']),
	];
	if (problems.length) return { tokens: null, problems: problems.map((problem) => `values: ${problem}`) };
	return {
		tokens: {
			...Object.fromEntries(ADDRESSES.map((key) => [key, given[key]])),
			...Object.fromEntries(TEXTS.map((key) => [key, escape(given[key])])),
			store_list: storeList(given.stores, given.shop_origin),
		},
		problems: [],
	};
}

/**
 * Every template, in the brief's order (C1–C30): `files` (`saha_textile_email_<key>.html` each, then `index.json`), `index` (what
 * MSG91 is given for each: key, name, brief row, subject, the variables it uses, file and size) and `problems` (empty
 * when all pass).
 * Pass an environment's values to fill the marks; a mark left without a value is a problem.
 */
export function registrable(values) {
	const filled = values === undefined ? null : tokenValues(values);
	if (filled?.problems.length) return { files: [], index: [], problems: filled.problems };
	const built = [...TEMPLATES]
		.sort((a, b) => a.c - b.c)
		.map((template) => {
			const name = registeredName(template.name);
			const html = filled ? fillTokens(render(template), filled.tokens) : render(template);
			const unfilled = filled ? [...new Set(html.match(/\[\[[a-z_]+\]\]/g) ?? [])] : [];
			return {
				entry: {
					key: template.name,
					name,
					c: `C${template.c}`,
					subject: template.subject,
					// What MSG91 finds in the subject and HTML; our server may send more (it sends every declared one).
					variables: Object.keys(template.variables).filter((key) =>
						uses(`${template.subject} ${html}`, key),
					),
					file: `${name}.html`,
					bytes: Buffer.byteLength(html),
				},
				html,
				problems: [
					...checkTemplate(template.name, html),
					...checkTemplate(`${template.name} subject`, template.subject),
					...(template.subject.length > SUBJECT_MAX
						? [
								`${template.name} subject: ${template.subject.length} characters, more than the ${SUBJECT_MAX} MSG91 takes`,
							]
						: []),
					...unfilled.map((mark) => `${template.name}: ${mark} has no value`),
				],
			};
		});
	const index = built.map(({ entry }) => entry);
	return {
		files: [
			...built.map(({ entry, html }) => [entry.file, html]),
			['index.json', `${JSON.stringify(index, null, '\t')}\n`],
		],
		index,
		problems: built.flatMap((one) => one.problems),
	};
}
