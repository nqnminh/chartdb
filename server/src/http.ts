import type { IncomingMessage, ServerResponse } from 'node:http';

export class HttpError extends Error {
    readonly status: number;
    readonly code: string;
    readonly details?: Record<string, unknown>;

    constructor(
        status: number,
        code: string,
        message: string,
        details?: Record<string, unknown>
    ) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

export const badRequest = (message: string) =>
    new HttpError(400, 'BAD_REQUEST', message);

export const sendJson = (
    res: ServerResponse,
    status: number,
    body: unknown,
    headers: Record<string, string | string[]> = {}
) => {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...headers,
    });
    res.end(payload);
};

export const sendNoContent = (
    res: ServerResponse,
    headers: Record<string, string | string[]> = {}
) => {
    res.writeHead(204, { 'Cache-Control': 'no-store', ...headers });
    res.end();
};

export const sendError = (res: ServerResponse, error: HttpError) => {
    sendJson(res, error.status, {
        error: {
            code: error.code,
            message: error.message,
            ...(error.details ?? {}),
        },
    });
};

export const readJsonBody = async (
    req: IncomingMessage,
    maxBytes: number
): Promise<unknown> => {
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > maxBytes) {
        throw new HttpError(
            413,
            'PAYLOAD_TOO_LARGE',
            'Request body is too large.'
        );
    }

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > maxBytes) {
            throw new HttpError(
                413,
                'PAYLOAD_TOO_LARGE',
                'Request body is too large.'
            );
        }
        chunks.push(chunk as Buffer);
    }

    if (size === 0) {
        return {};
    }

    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        throw badRequest('Request body must be valid JSON.');
    }
};

export const parseCookies = (header: string | undefined) => {
    const cookies: Record<string, string> = {};
    for (const part of (header ?? '').split(';')) {
        const index = part.indexOf('=');
        if (index === -1) continue;
        const key = part.slice(0, index).trim();
        const value = part.slice(index + 1).trim();
        if (!key) continue;
        try {
            cookies[key] = decodeURIComponent(value);
        } catch {
            cookies[key] = value;
        }
    }
    return cookies;
};

export const serializeCookie = (
    name: string,
    value: string,
    options: { maxAgeSeconds: number; secure: boolean }
) =>
    [
        `${name}=${encodeURIComponent(value)}`,
        'Path=/',
        'HttpOnly',
        'SameSite=Lax',
        `Max-Age=${options.maxAgeSeconds}`,
        options.secure ? 'Secure' : '',
    ]
        .filter(Boolean)
        .join('; ');

export const clientIp = (req: IncomingMessage) =>
    req.socket.remoteAddress ?? 'unknown';

// Narrowing helpers for untrusted JSON.
export const asObject = (value: unknown): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw badRequest('Request body must be a JSON object.');
    }
    return value as Record<string, unknown>;
};

export const requireString = (
    body: Record<string, unknown>,
    key: string,
    { min = 1, max = 1000 }: { min?: number; max?: number } = {}
): string => {
    const value = body[key];
    if (typeof value !== 'string' || value.length < min || value.length > max) {
        throw badRequest(
            `Field "${key}" must be a string between ${min} and ${max} characters.`
        );
    }
    return value;
};
