/**
 * Docusaurus theme-classic 3.10.2's DocItem/TOC/Desktop (MIT), with one change: a page that sets its own sections
 * (the live CA questionnaire, src/components/CaQuestionnaire/toc.ts) shows those instead of its Markdown headings.
 */
import React, { type ReactNode } from 'react';
import { ThemeClassNames } from '@docusaurus/theme-common';
import { useDoc } from '@docusaurus/plugin-content-docs/client';
import TOC from '@theme/TOC';

import { usePageToc } from '@site/src/components/CaQuestionnaire/toc';

export default function DocItemTOCDesktop(): ReactNode {
	const { toc, frontMatter } = useDoc();
	const own = usePageToc();
	return (
		<TOC
			toc={own ?? toc}
			minHeadingLevel={frontMatter.toc_min_heading_level}
			maxHeadingLevel={frontMatter.toc_max_heading_level}
			className={ThemeClassNames.docs.docTocDesktop}
		/>
	);
}
