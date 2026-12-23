/* The live CA questionnaire's questions (docs/engineering-live-context/questions-for-our-ca.mdx).
 *
 * A build-time plugin: it reads the round 2 and round 4 pages with the repo's questionnaire reader
 * (scripts/ca-questionnaire/live-questions.mjs) and writes one JSON module that only the questionnaire page imports
 * (`@generated/ca-questionnaire-plugin/default/live-questions.json`), so no other page carries it. The dev server
 * reloads it when a round page or the links file changes. A round page that cannot be read fails the build, as a broken
 * page should. */

const path = require('path');
const { pathToFileURL } = require('url');

module.exports = function caQuestionnairePlugin(context) {
	const root = path.resolve(context.siteDir, '../..');
	const script = path.join(root, 'scripts/ca-questionnaire/live-questions.mjs');
	return {
		name: 'ca-questionnaire-plugin',
		async loadContent() {
			const { liveQuestions } = await import(pathToFileURL(script).href);
			return liveQuestions();
		},
		async contentLoaded({ content, actions }) {
			await actions.createData('live-questions.json', JSON.stringify(content));
		},
		getPathsToWatch() {
			return [
				'docs/engineering-live-context/tax-compliance-questionnaire-round-2.mdx',
				'docs/engineering-live-context/tax-compliance-questionnaire-round-4.mdx',
				'scripts/ca-questionnaire/live-links.json',
			].map((file) => path.join(root, file));
		},
	};
};
