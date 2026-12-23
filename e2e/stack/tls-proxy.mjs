import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';

/**
 * Puts the production storefront behind https://localhost:4200, the only shop origin the API's
 * CORS list allows. Usage:
 *
 *   node e2e/stack/tls-proxy.mjs <key.pem> <cert.pem> <target port> [listen port] [config.json text]
 *
 * The listen port defaults to 4200; another one serves a second copy beside the local servers. Given the text of a
 * `config.json`, the proxy answers `/config.json` with it itself, as the edge does on a server (edge.conf.template):
 * the storefront's own server sends the built file at its built size, so it cannot be handed another.
 */
const [keyPath, certPath, targetPort, listenPort = '4200', publicConfig] = process.argv.slice(2);

https
	.createServer({ key: readFileSync(keyPath), cert: readFileSync(certPath) }, (request, response) => {
		if (publicConfig && request.url?.split('?')[0] === '/config.json') {
			const body = Buffer.from(publicConfig);
			response.writeHead(200, {
				'content-type': 'application/json',
				'content-length': body.length,
				'cache-control': 'no-cache',
			});
			response.end(request.method === 'HEAD' ? undefined : body);
			return;
		}
		const upstream = http.request(
			{
				host: '127.0.0.1',
				port: Number(targetPort),
				path: request.url,
				method: request.method,
				headers: { ...request.headers, host: `localhost:${listenPort}`, 'x-forwarded-proto': 'https' },
			},
			(answer) => {
				response.writeHead(answer.statusCode ?? 502, answer.headers);
				answer.pipe(response);
			},
		);
		// A reply that breaks after its headers went out can only be cut off; a second set of
		// headers would throw and take the proxy, and every later test, down with it.
		upstream.on('error', () => {
			if (response.headersSent) response.destroy();
			else response.writeHead(502).end();
		});
		response.on('error', () => upstream.destroy());
		request.pipe(upstream);
	})
	.listen(Number(listenPort), '127.0.0.1');
