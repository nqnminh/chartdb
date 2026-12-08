import http from 'node:http';
import type { ServerConfig } from './config.ts';
import type { Database } from './db.ts';
import { handleApi } from './api.ts';
import { HttpError, sendError } from './http.ts';
import { serveConfigJs, serveStatic } from './static.ts';

const SECURITY_HEADERS: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'SAMEORIGIN',
};

export const createApp = (
    db: Database,
    config: ServerConfig,
    log: (message: string) => void = console.log
) =>
    http.createServer(async (req, res) => {
        for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
            res.setHeader(key, value);
        }

        const url = new URL(req.url ?? '/', 'http://localhost');
        const pathname = url.pathname;

        try {
            if (pathname === '/api' || pathname.startsWith('/api/')) {
                await handleApi(req, res, pathname, db, config);
                return;
            }

            if (req.method !== 'GET' && req.method !== 'HEAD') {
                throw new HttpError(
                    405,
                    'METHOD_NOT_ALLOWED',
                    'Method not allowed.'
                );
            }

            if (pathname === '/config.js') {
                serveConfigJs(res, config);
                return;
            }
            if (pathname === '/healthz') {
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end('ok');
                return;
            }

            serveStatic(req, res, pathname, config);
        } catch (error) {
            if (res.headersSent) {
                res.destroy();
                return;
            }
            if (error instanceof HttpError) {
                sendError(res, error);
                return;
            }
            log(
                `Unhandled error on ${req.method} ${pathname}: ${
                    error instanceof Error
                        ? (error.stack ?? error.message)
                        : String(error)
                }`
            );
            sendError(
                res,
                new HttpError(500, 'INTERNAL_ERROR', 'Something went wrong.')
            );
        }
    });
