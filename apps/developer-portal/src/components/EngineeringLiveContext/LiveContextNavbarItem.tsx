import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from '@docusaurus/Link';
import { usePluginData } from '@docusaurus/useGlobalData';
import clsx from 'clsx';

import styles from './styles.module.css';

/** The menu is as tall as its documents up to this many; from the next one on, the list scrolls inside the menu. */
const MOST_SHOWN = 10;

type LiveDocument = {
	title: string;
	path: string;
	lastVerified?: string;
};

type LiveContextData = {
	rootPath: string;
	generatedAt: string;
	documents: LiveDocument[];
};

type PortalSearchData = {
	liveContext?: LiveContextData;
};

type Props = {
	className?: string;
	label?: string;
	mobile?: boolean;
};

function displayBuildTime(value: string | undefined): string {
	if (!value) return 'Not available';
	const match = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
	return match ? `${match[1]} ${match[2]} UTC` : value;
}

/**
 * NEXT-GEN-UI: a list that is as tall as its first `MOST_SHOWN` links, and scrolls inside itself after that.
 *
 * What: the height from the top of the list to the bottom of the tenth link becomes the list's `max-height`.
 * Why measured: a long title takes two lines, so ten links have no fixed height that CSS could name.
 * With ten documents or fewer nothing is set, and the list is as tall as what it holds.
 * How the wheel behaves is in `styles.module.css`, at `.documentList`.
 */
function useFirstLinksHeight(list: React.RefObject<HTMLElement | null>, open: boolean, count: number): void {
	useLayoutEffect(() => {
		const element = list.current;
		if (!open || element === null || count <= MOST_SHOWN) return;

		function measure() {
			const last = element?.children[MOST_SHOWN - 1];
			if (!element || !last) return;
			const bottom =
				last.getBoundingClientRect().bottom - element.getBoundingClientRect().top + element.scrollTop;
			element.style.maxHeight = `${Math.ceil(bottom + parseFloat(getComputedStyle(element).paddingBottom))}px`;
		}

		measure();
		// Titles wrap differently at another width.
		window.addEventListener('resize', measure);
		return () => window.removeEventListener('resize', measure);
	}, [list, open, count]);
}

export default function LiveContextNavbarItem({ className, label = 'LIVE', mobile }: Props): React.ReactNode {
	const pluginData = usePluginData('portal-search-plugin') as PortalSearchData | undefined;
	const liveContext = pluginData?.liveContext;
	const documents = useMemo(() => liveContext?.documents ?? [], [liveContext]);
	const [open, setOpen] = useState(false);
	const containerRef = useRef<HTMLDivElement>(null);
	const listRef = useRef<HTMLElement>(null);
	const popoverId = useId();
	useFirstLinksHeight(listRef, open, documents.length);

	useEffect(() => {
		if (!open) return;

		function closeOnOutsidePointer(event: PointerEvent) {
			if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
		}

		function closeOnEscape(event: KeyboardEvent) {
			if (event.key === 'Escape') setOpen(false);
		}

		document.addEventListener('pointerdown', closeOnOutsidePointer);
		document.addEventListener('keydown', closeOnEscape);
		return () => {
			document.removeEventListener('pointerdown', closeOnOutsidePointer);
			document.removeEventListener('keydown', closeOnEscape);
		};
	}, [open]);

	return (
		<div
			ref={containerRef}
			className={clsx(styles.container, mobile && styles.mobile, className)}
		>
			<button
				type="button"
				className={styles.trigger}
				aria-label={`Open Engineering Live Context (${documents.length} canonical documents)`}
				aria-expanded={open}
				aria-controls={popoverId}
				onClick={() => setOpen((value) => !value)}
			>
				<span
					className={styles.pulse}
					aria-hidden="true"
				/>
				<span>{label}</span>
				<small>{documents.length}</small>
			</button>

			{open && (
				<section
					id={popoverId}
					className={styles.popover}
					aria-label="Engineering Live Context documents"
				>
					<header className={styles.header}>
						<div>
							<span className={styles.eyebrow}>Build-indexed source of truth</span>
							<strong>Engineering Live Context</strong>
						</div>
						<span className={styles.count}>{documents.length} files</span>
					</header>

					<nav
						ref={listRef}
						className={styles.documentList}
						aria-label="Canonical engineering documents"
					>
						{documents.length === 0 && <p className={styles.none}>No live docs</p>}
						{documents.map((document) => (
							<Link
								key={document.path}
								className={styles.documentLink}
								to={document.path}
								onClick={() => setOpen(false)}
							>
								<span>{document.title}</span>
								<small>
									{document.lastVerified
										? `Verified ${document.lastVerified}`
										: 'Verification pending'}
								</small>
							</Link>
						))}
					</nav>

					<footer className={styles.footer}>
						<span>Index built {displayBuildTime(liveContext?.generatedAt)}</span>
						<Link
							to={liveContext?.rootPath ?? '/engineering-live-context'}
							onClick={() => setOpen(false)}
						>
							Open index
						</Link>
					</footer>
				</section>
			)}
		</div>
	);
}
