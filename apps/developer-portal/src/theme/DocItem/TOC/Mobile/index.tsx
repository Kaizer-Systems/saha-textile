/**
 * Docusaurus theme-classic 3.10.2's DocItem/TOC/Mobile (MIT), with one change: a page that sets its own sections
 * (the live CA questionnaire, src/components/CaQuestionnaire/toc.ts) shows those instead of its Markdown headings.
 */
import React, { type ReactNode } from 'react';
import clsx from 'clsx';
import { ThemeClassNames } from '@docusaurus/theme-common';
import { useDoc } from '@docusaurus/plugin-content-docs/client';
import TOCCollapsible from '@theme/TOCCollapsible';

import { usePageToc } from '@site/src/components/CaQuestionnaire/toc';

import styles from './styles.module.css';

export default function DocItemTOCMobile(): ReactNode {
	const { toc, frontMatter } = useDoc();
	const own = usePageToc();
	return (
		<TOCCollapsible
			toc={own ?? toc}
			minHeadingLevel={frontMatter.toc_min_heading_level}
			maxHeadingLevel={frontMatter.toc_max_heading_level}
			className={clsx(ThemeClassNames.docs.docTocMobile, styles.tocMobile)}
		/>
	);
}
