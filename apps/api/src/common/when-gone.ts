import type { ServerResponse } from 'node:http';

/** Aborted when whoever asked closes the connection before the answer has been sent, such as by closing the page. */
export function whenGone(response: Pick<ServerResponse, 'once' | 'writableFinished'>): AbortSignal {
	const gone = new AbortController();
	response.once('close', () => {
		if (!response.writableFinished) gone.abort();
	});
	return gone.signal;
}
