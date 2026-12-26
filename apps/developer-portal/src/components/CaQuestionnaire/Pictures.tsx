/**
 * A row of pictures in a question (developer, 26 Dec 2026: "so that owner and ca can visualise better"): one at a time,
 * with Back and Next, a swipe or the arrow keys, so that the question's options stay near. A phone gets the phone
 * picture, and each opens at full size.
 */
import React, { type ReactNode, useRef, useState } from 'react';

import { type Picture, inline, pictureFor } from './logic';
import styles from './styles.module.css';

export default function Pictures({ row }: { row: Picture[] }): ReactNode {
	const strip = useRef<HTMLUListElement>(null);
	const [at, setAt] = useState(0);
	const go = (to: number) => strip.current?.scrollTo({ left: to * strip.current.clientWidth, behavior: 'instant' });
	return (
		<div className={styles.pictures}>
			<div className={styles.picturesBar}>
				<span className={styles.meta}>
					{row.length > 1 ? `Picture ${at + 1} of ${row.length} here. ` : ''}Open a picture to see it at full
					size.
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
			<ul
				ref={strip}
				className={styles.strip}
				onScroll={(event) =>
					setAt(Math.round(event.currentTarget.scrollLeft / event.currentTarget.clientWidth))
				}
			>
				{row.map((picture) => (
					<li key={picture.src}>
						<a
							href={picture.src}
							target="_blank"
							rel="noreferrer"
							title="Open at full size"
							onClick={(event) => {
								// The size on this screen, which the browser chose from the sources below.
								event.currentTarget.href =
									event.currentTarget.querySelector('img')?.currentSrc || picture.src;
							}}
						>
							<picture>
								<source
									media="(max-width: 600px)"
									srcSet={pictureFor('phone', picture.src)}
								/>
								<source
									media="(max-width: 996px)"
									srcSet={pictureFor('tablet', picture.src)}
								/>
								<img
									src={picture.src}
									alt={picture.alt}
									loading="lazy"
								/>
							</picture>
						</a>
						<p dangerouslySetInnerHTML={{ __html: inline(picture.text) }} />
					</li>
				))}
			</ul>
		</div>
	);
}
