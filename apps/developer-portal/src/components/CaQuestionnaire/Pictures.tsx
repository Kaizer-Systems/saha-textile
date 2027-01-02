/**
 * A row of pictures in a question (developer, 26 Dec 2026: "so that owner and ca can visualise better"): one at a time,
 * with Back and Next picture or a swipe, so that the question's options stay near. The card is as narrow as a tablet,
 * so it shows the tablet picture, and a phone gets the phone picture: their words can be read without opening them. A
 * picture opens at full size: the desktop one, or on a phone the phone one.
 */
import React, { type ReactNode, useRef, useState } from 'react';

import { type Picture, inline, pictureFor } from './logic';
import styles from './styles.module.css';

const PHONE = '(max-width: 600px)';

export default function Pictures({ row }: { row: Picture[] }): ReactNode {
	const slides = useRef<HTMLDivElement>(null);
	const [at, setAt] = useState(0);
	const go = (to: number) => slides.current?.scrollTo({ left: to * slides.current.clientWidth, behavior: 'instant' });
	return (
		<div className={styles.pictures}>
			<div className={styles.picturesBar}>
				<span className={styles.meta}>
					{row.length > 1 ? `Showing ${at + 1} of ${row.length} pictures. ` : ''}Open a picture to see it at
					full size.
				</span>
				{row.length > 1 ? (
					<div className={styles.actions}>
						<button
							className="portalButton portalButton--secondary"
							type="button"
							disabled={at === 0}
							onClick={() => go(at - 1)}
						>
							Back
						</button>
						<button
							className="portalButton portalButton--secondary"
							type="button"
							disabled={at === row.length - 1}
							onClick={() => go(at + 1)}
						>
							Next picture
						</button>
					</div>
				) : null}
			</div>
			<div
				ref={slides}
				className={styles.slides}
				onScroll={({ currentTarget: { scrollLeft, clientWidth } }) =>
					setAt(Math.round(scrollLeft / clientWidth))
				}
			>
				{row.map((picture) => (
					<figure key={picture.src}>
						<a
							href={picture.src}
							target="_blank"
							rel="noreferrer"
							title="Open at full size"
							onClick={(event) => {
								if (window.matchMedia(PHONE).matches)
									event.currentTarget.href = pictureFor('phone', picture.src);
							}}
						>
							<picture>
								<source
									media={PHONE}
									srcSet={pictureFor('phone', picture.src)}
								/>
								<img
									src={pictureFor('tablet', picture.src)}
									alt={picture.alt}
									loading="lazy"
								/>
							</picture>
						</a>
						<figcaption dangerouslySetInnerHTML={{ __html: inline(picture.text) }} />
					</figure>
				))}
			</div>
		</div>
	);
}
