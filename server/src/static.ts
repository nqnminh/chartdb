import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ServerConfig } from './config.ts';

const CONTENT_TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.txt': 'text/plain; charset=utf-8',
    '.xml': 'application/xml',
    '.webmanifest': 'application/manifest+json',
};

export const serveConfigJs = (res: ServerResponse, config: ServerConfig) => {
    res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
    });
    res.end(`window.env = ${JSON.stringify(config.publicEnv)};`);
};

const sendFile = (
    req: IncomingMessage,
    res: ServerResponse,
    file: string,
    cacheControl: string
) => {
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
        'Content-Type': CONTENT_TYPES[ext] ?? 'application/octet-stream',
        'Cache-Control': cacheControl,
    });
    if (req.method === 'HEAD') {
        res.end();
        return;
    }
    fs.createReadStream(file).pipe(res);
};

const isFile = (file: string) => {
    try {
        return fs.statSync(file).isFile();
    } catch {
        return false;
    }
};

export const serveStatic = (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    config: ServerConfig
) => {
    const root = config.staticDir;
    let decoded: string;
    try {
        decoded = decodeURIComponent(pathname);
    } catch {
        decoded = '/';
    }

    const candidate = path.resolve(root, '.' + decoded);
    const insideRoot =
        candidate === root || candidate.startsWith(root + path.sep);

    if (insideRoot && isFile(candidate)) {
        const immutable =
            decoded.startsWith('/assets/') && /-[\w-]{8,}\./.test(decoded);
        sendFile(
            req,
            res,
            candidate,
            immutable ? 'public, max-age=31536000, immutable' : 'no-cache'
        );
        return;
    }

    // Unknown asset-like paths are real 404s; everything else is a client-side route.
    if (path.extname(decoded)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
    }

    const index = path.join(root, 'index.html');
    if (!isFile(index)) {
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Frontend build not found. Run "npm run build" first.');
        return;
    }
    sendFile(req, res, index, 'no-cache');
};
