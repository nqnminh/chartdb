import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ServerConfig } from './config.ts';
import type { Database } from './db.ts';
import { transaction } from './db.ts';
import {
    AttemptLimiter,
    SESSION_COOKIE,
    burnPasswordCheck,
    createSession,
    deleteSession,
    deleteUserSessions,
    findSessionUser,
    generateTemporaryPassword,
    hashPassword,
    isAllowedDomain,
    isValidEmail,
    newId,
    normalizeEmail,
    passwordProblem,
    toPublicUser,
    verifyPassword,
    type UserRow,
} from './auth.ts';
import {
    HttpError,
    asObject,
    badRequest,
    clientIp,
    parseCookies,
    readJsonBody,
    requireString,
    sendJson,
    sendNoContent,
    serializeCookie,
} from './http.ts';

interface Ctx {
    req: IncomingMessage;
    res: ServerResponse;
    params: Record<string, string>;
    db: Database;
    config: ServerConfig;
    token?: string;
    user?: UserRow;
}

type Handler = (ctx: Ctx) => Promise<void> | void;

interface Route {
    method: string;
    pattern: RegExp;
    keys: string[];
    auth: 'public' | 'user' | 'admin';
    // Routes still reachable while a password change is pending.
    allowPendingPasswordChange?: boolean;
    handler: Handler;
}

const routes: Route[] = [];

const route = (
    method: string,
    path: string,
    auth: Route['auth'],
    handler: Handler,
    options: { allowPendingPasswordChange?: boolean } = {}
) => {
    const keys: string[] = [];
    const pattern = new RegExp(
        '^' +
            path.replace(/:([a-zA-Z]+)/g, (_, key: string) => {
                keys.push(key);
                return '([^/]+)';
            }) +
            '$'
    );
    routes.push({ method, pattern, keys, auth, handler, ...options });
};

const loginLimiter = new AttemptLimiter(10, 15 * 60 * 1000);

const sessionCookie = (ctx: Ctx, token: string) =>
    serializeCookie(SESSION_COOKIE, token, {
        maxAgeSeconds: Math.floor(ctx.config.sessionTtlMs / 1000),
        secure: ctx.config.cookieSecure,
    });

const clearSessionCookie = (ctx: Ctx) =>
    serializeCookie(SESSION_COOKIE, '', {
        maxAgeSeconds: 0,
        secure: ctx.config.cookieSecure,
    });

const body = async (ctx: Ctx) =>
    asObject(await readJsonBody(ctx.req, ctx.config.maxBodyBytes));

const getUserById = (db: Database, id: string) =>
    db.prepare('SELECT * FROM users WHERE id = ?').get(id) as
        | UserRow
        | undefined;

// ---------------------------------------------------------------- Auth

route('GET', '/api/auth/config', 'public', (ctx) => {
    sendJson(ctx.res, 200, {
        allowedEmailDomains: ctx.config.allowedEmailDomains,
    });
});

route('POST', '/api/auth/register', 'public', async (ctx) => {
    const input = await body(ctx);
    const email = normalizeEmail(requireString(input, 'email', { max: 254 }));
    if (!isValidEmail(email)) {
        throw badRequest('Please enter a valid email address.');
    }
    if (!isAllowedDomain(email, ctx.config.allowedEmailDomains)) {
        throw new HttpError(
            400,
            'EMAIL_DOMAIN_NOT_ALLOWED',
            `Only ${ctx.config.allowedEmailDomains.map((d) => '@' + d).join(', ')} email addresses can register.`
        );
    }
    const problem = passwordProblem(input.password);
    if (problem) throw badRequest(problem);

    const exists = ctx.db
        .prepare('SELECT id FROM users WHERE email = ?')
        .get(email);
    if (exists) {
        throw new HttpError(
            409,
            'EMAIL_TAKEN',
            'This email is already registered.'
        );
    }

    const now = Date.now();
    ctx.db
        .prepare(
            `INSERT INTO users (id, email, password_hash, role, status, must_change_password, created_at, updated_at)
             VALUES (?, ?, ?, 'user', 'pending', 0, ?, ?)`
        )
        .run(
            newId(),
            email,
            await hashPassword(input.password as string),
            now,
            now
        );

    sendJson(ctx.res, 201, {
        status: 'pending',
        message:
            'Account created. An administrator must approve it before you can sign in.',
    });
});

route('POST', '/api/auth/login', 'public', async (ctx) => {
    const input = await body(ctx);
    const email = normalizeEmail(requireString(input, 'email', { max: 254 }));
    const password = requireString(input, 'password', { max: 256 });
    const limiterKey = `${clientIp(ctx.req)}|${email}`;

    if (loginLimiter.isBlocked(limiterKey)) {
        throw new HttpError(
            429,
            'TOO_MANY_ATTEMPTS',
            'Too many failed sign-in attempts. Please try again in 15 minutes.'
        );
    }

    const user = ctx.db
        .prepare('SELECT * FROM users WHERE email = ?')
        .get(email) as UserRow | undefined;

    const valid = user
        ? await verifyPassword(password, user.password_hash)
        : (await burnPasswordCheck(password), false);

    if (!user || !valid) {
        loginLimiter.fail(limiterKey);
        throw new HttpError(
            401,
            'INVALID_CREDENTIALS',
            'Incorrect email or password.'
        );
    }
    loginLimiter.reset(limiterKey);

    if (user.status === 'pending') {
        throw new HttpError(
            403,
            'ACCOUNT_PENDING',
            'Your account is waiting for administrator approval.'
        );
    }
    if (user.status === 'disabled') {
        throw new HttpError(
            403,
            'ACCOUNT_DISABLED',
            'Your account has been disabled. Please contact an administrator.'
        );
    }

    const token = createSession(ctx.db, user.id, ctx.config.sessionTtlMs);
    sendJson(
        ctx.res,
        200,
        { user: toPublicUser(user) },
        { 'Set-Cookie': sessionCookie(ctx, token) }
    );
});

route(
    'POST',
    '/api/auth/logout',
    'public',
    (ctx) => {
        deleteSession(ctx.db, ctx.token);
        sendNoContent(ctx.res, { 'Set-Cookie': clearSessionCookie(ctx) });
    },
    { allowPendingPasswordChange: true }
);

route(
    'GET',
    '/api/auth/me',
    'user',
    (ctx) => {
        sendJson(ctx.res, 200, { user: toPublicUser(ctx.user!) });
    },
    { allowPendingPasswordChange: true }
);

route(
    'POST',
    '/api/auth/change-password',
    'user',
    async (ctx) => {
        const input = await body(ctx);
        const current = requireString(input, 'currentPassword', { max: 256 });
        const problem = passwordProblem(input.newPassword);
        if (problem) throw badRequest(problem);
        if (input.newPassword === current) {
            throw badRequest(
                'New password must be different from the current password.'
            );
        }

        const user = ctx.user!;
        if (!(await verifyPassword(current, user.password_hash))) {
            throw new HttpError(
                400,
                'INVALID_PASSWORD',
                'Current password is incorrect.'
            );
        }

        const now = Date.now();
        ctx.db
            .prepare(
                'UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?'
            )
            .run(await hashPassword(input.newPassword as string), now, user.id);
        deleteUserSessions(ctx.db, user.id, ctx.token);

        sendJson(ctx.res, 200, {
            user: toPublicUser(getUserById(ctx.db, user.id)!),
        });
    },
    { allowPendingPasswordChange: true }
);

// ---------------------------------------------------------------- Admin

route('GET', '/api/admin/users', 'admin', (ctx) => {
    const rows = ctx.db
        .prepare(
            `SELECT u.*, (SELECT COUNT(*) FROM diagrams d WHERE d.owner_id = u.id) AS diagram_count
             FROM users u
             ORDER BY CASE u.status WHEN 'pending' THEN 0 ELSE 1 END, u.created_at DESC`
        )
        .all() as unknown as (UserRow & { diagram_count: number })[];

    sendJson(ctx.res, 200, {
        users: rows.map((row) => ({
            ...toPublicUser(row),
            diagramCount: row.diagram_count,
        })),
    });
});

route('PATCH', '/api/admin/users/:id', 'admin', async (ctx) => {
    const input = await body(ctx);
    const target = getUserById(ctx.db, ctx.params.id);
    if (!target) throw new HttpError(404, 'NOT_FOUND', 'User not found.');
    if (target.id === ctx.user!.id) {
        throw badRequest('You cannot change your own role or status.');
    }

    const status = input.status;
    const role = input.role;
    if (
        status !== undefined &&
        status !== 'active' &&
        status !== 'disabled' &&
        status !== 'pending'
    ) {
        throw badRequest('Status must be "active", "disabled" or "pending".');
    }
    if (role !== undefined && role !== 'admin' && role !== 'user') {
        throw badRequest('Role must be "admin" or "user".');
    }

    const nextStatus = (status ?? target.status) as UserRow['status'];
    const nextRole = (role ?? target.role) as UserRow['role'];

    transaction(ctx.db, () => {
        ctx.db
            .prepare(
                'UPDATE users SET status = ?, role = ?, updated_at = ? WHERE id = ?'
            )
            .run(nextStatus, nextRole, Date.now(), target.id);
        if (nextStatus !== 'active') {
            deleteUserSessions(ctx.db, target.id);
        }
    });

    sendJson(ctx.res, 200, {
        user: toPublicUser(getUserById(ctx.db, target.id)!),
    });
});

route('POST', '/api/admin/users/:id/reset-password', 'admin', async (ctx) => {
    const target = getUserById(ctx.db, ctx.params.id);
    if (!target) throw new HttpError(404, 'NOT_FOUND', 'User not found.');
    if (target.id === ctx.user!.id) {
        throw badRequest('Use "Change password" to change your own password.');
    }

    const temporaryPassword = generateTemporaryPassword();
    const hash = await hashPassword(temporaryPassword);
    transaction(ctx.db, () => {
        ctx.db
            .prepare(
                'UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?'
            )
            .run(hash, Date.now(), target.id);
        deleteUserSessions(ctx.db, target.id);
    });

    sendJson(ctx.res, 200, { temporaryPassword });
});

// ---------------------------------------------------------------- Diagrams

interface DiagramRow {
    id: string;
    owner_id: string;
    owner_email: string;
    name: string;
    database_type: string;
    database_edition: string | null;
    visibility: 'public' | 'private';
    table_count: number;
    version: number;
    created_at: number;
    updated_at: number;
    data?: string;
}

const DIAGRAM_COLUMNS = `d.id, d.owner_id, u.email AS owner_email, d.name, d.database_type, d.database_edition,
    d.visibility, d.table_count, d.version, d.created_at, d.updated_at`;

const toDiagramMeta = (row: DiagramRow, viewer: UserRow) => ({
    id: row.id,
    name: row.name,
    databaseType: row.database_type,
    databaseEdition: row.database_edition ?? undefined,
    visibility: row.visibility,
    tableCount: row.table_count,
    ownerEmail: row.owner_email,
    isOwner: row.owner_id === viewer.id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
});

const findDiagram = (db: Database, id: string, withData = false) =>
    db
        .prepare(
            `SELECT ${DIAGRAM_COLUMNS}${withData ? ', d.data' : ''}
             FROM diagrams d JOIN users u ON u.id = d.owner_id
             WHERE d.id = ?`
        )
        .get(id) as DiagramRow | undefined;

const canView = (row: DiagramRow, user: UserRow) =>
    row.visibility === 'public' || row.owner_id === user.id;

const diagramNotFound = () =>
    new HttpError(404, 'NOT_FOUND', 'Diagram not found.');

const toTimestamp = (value: unknown, fallback: number) => {
    const time =
        typeof value === 'string' || typeof value === 'number'
            ? new Date(value).getTime()
            : NaN;
    return Number.isFinite(time) ? time : fallback;
};

route('GET', '/api/diagrams', 'user', (ctx) => {
    const rows = ctx.db
        .prepare(
            `SELECT ${DIAGRAM_COLUMNS}
             FROM diagrams d JOIN users u ON u.id = d.owner_id
             WHERE d.visibility = 'public' OR d.owner_id = ?
             ORDER BY d.updated_at DESC`
        )
        .all(ctx.user!.id) as unknown as DiagramRow[];

    sendJson(ctx.res, 200, {
        diagrams: rows.map((row) => toDiagramMeta(row, ctx.user!)),
    });
});

route('GET', '/api/diagrams/:id', 'user', (ctx) => {
    const row = findDiagram(ctx.db, ctx.params.id, true);
    if (!row || !canView(row, ctx.user!)) throw diagramNotFound();

    sendJson(ctx.res, 200, {
        diagram: toDiagramMeta(row, ctx.user!),
        data: JSON.parse(row.data!),
    });
});

// Create or replace the full diagram snapshot (optimistic concurrency via baseVersion).
route('PUT', '/api/diagrams/:id', 'user', async (ctx) => {
    const input = await body(ctx);
    const data = asObject(input.data);
    const id = ctx.params.id;

    if (data.id !== id) {
        throw badRequest('Diagram id in the body does not match the URL.');
    }
    const name = requireString(data, 'name', { max: 500 });
    const databaseType = requireString(data, 'databaseType', { max: 100 });
    const databaseEdition =
        typeof data.databaseEdition === 'string' ? data.databaseEdition : null;
    const tableCount = Array.isArray(data.tables) ? data.tables.length : 0;
    const baseVersion = input.baseVersion;
    const force = input.force === true;

    if (
        baseVersion !== null &&
        baseVersion !== undefined &&
        !Number.isInteger(baseVersion)
    ) {
        throw badRequest('baseVersion must be an integer or null.');
    }

    const user = ctx.user!;
    const now = Date.now();
    const serialized = JSON.stringify(data);

    const result = transaction(ctx.db, () => {
        const existing = findDiagram(ctx.db, id);

        if (!existing) {
            ctx.db
                .prepare(
                    `INSERT INTO diagrams (id, owner_id, name, database_type, database_edition, visibility,
                        table_count, data, version, created_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, 'public', ?, ?, 1, ?, ?)`
                )
                .run(
                    id,
                    user.id,
                    name,
                    databaseType,
                    databaseEdition,
                    tableCount,
                    serialized,
                    toTimestamp(data.createdAt, now),
                    now
                );
            return { status: 201 };
        }

        if (existing.owner_id !== user.id) {
            if (!canView(existing, user)) throw diagramNotFound();
            throw new HttpError(
                403,
                'NOT_OWNER',
                'Only the owner can modify this diagram.'
            );
        }

        if (!force && baseVersion !== existing.version) {
            throw new HttpError(
                409,
                'VERSION_CONFLICT',
                'This diagram was changed somewhere else.',
                {
                    currentVersion: existing.version,
                    updatedAt: existing.updated_at,
                }
            );
        }

        ctx.db
            .prepare(
                `UPDATE diagrams SET name = ?, database_type = ?, database_edition = ?, table_count = ?,
                    data = ?, version = version + 1, updated_at = ?
                 WHERE id = ?`
            )
            .run(
                name,
                databaseType,
                databaseEdition,
                tableCount,
                serialized,
                now,
                id
            );
        return { status: 200 };
    });

    sendJson(ctx.res, result.status, {
        diagram: toDiagramMeta(findDiagram(ctx.db, id)!, user),
    });
});

route('PATCH', '/api/diagrams/:id', 'user', async (ctx) => {
    const input = await body(ctx);
    const visibility = input.visibility;
    if (visibility !== 'public' && visibility !== 'private') {
        throw badRequest('Visibility must be "public" or "private".');
    }

    const row = findDiagram(ctx.db, ctx.params.id);
    if (!row || !canView(row, ctx.user!)) throw diagramNotFound();
    if (row.owner_id !== ctx.user!.id) {
        throw new HttpError(
            403,
            'NOT_OWNER',
            'Only the owner can change visibility.'
        );
    }

    ctx.db
        .prepare('UPDATE diagrams SET visibility = ? WHERE id = ?')
        .run(visibility, row.id);

    sendJson(ctx.res, 200, {
        diagram: toDiagramMeta(findDiagram(ctx.db, row.id)!, ctx.user!),
    });
});

route('DELETE', '/api/diagrams/:id', 'user', (ctx) => {
    const row = findDiagram(ctx.db, ctx.params.id);
    if (!row || !canView(row, ctx.user!)) throw diagramNotFound();
    if (row.owner_id !== ctx.user!.id && ctx.user!.role !== 'admin') {
        throw new HttpError(
            403,
            'NOT_OWNER',
            'Only the owner can delete this diagram.'
        );
    }

    ctx.db.prepare('DELETE FROM diagrams WHERE id = ?').run(row.id);
    sendNoContent(ctx.res);
});

// ---------------------------------------------------------------- Dispatcher

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export const handleApi = async (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    db: Database,
    config: ServerConfig
) => {
    const method = req.method ?? 'GET';
    let matched: { route: Route; params: Record<string, string> } | undefined;
    let pathMatched = false;

    for (const candidate of routes) {
        const match = candidate.pattern.exec(pathname);
        if (!match) continue;
        pathMatched = true;
        if (candidate.method !== method) continue;
        const params: Record<string, string> = {};
        candidate.keys.forEach((key, index) => {
            params[key] = decodeURIComponent(match[index + 1]);
        });
        matched = { route: candidate, params };
        break;
    }

    if (!matched) {
        throw pathMatched
            ? new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.')
            : new HttpError(404, 'NOT_FOUND', 'Endpoint not found.');
    }

    // CSRF defence: browsers cannot attach this custom header to cross-site requests
    // without a CORS preflight, which this server never approves.
    if (MUTATING.has(method) && req.headers['x-requested-with'] !== 'chartdb') {
        throw new HttpError(
            403,
            'CSRF_CHECK_FAILED',
            'Missing X-Requested-With header.'
        );
    }

    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    const ctx: Ctx = { req, res, db, config, params: matched.params, token };

    if (matched.route.auth !== 'public') {
        ctx.user = findSessionUser(db, token);
        if (!ctx.user) {
            throw new HttpError(401, 'UNAUTHENTICATED', 'Please sign in.');
        }
        if (
            ctx.user.must_change_password === 1 &&
            !matched.route.allowPendingPasswordChange
        ) {
            throw new HttpError(
                403,
                'PASSWORD_CHANGE_REQUIRED',
                'You must change your password before continuing.'
            );
        }
        if (matched.route.auth === 'admin' && ctx.user.role !== 'admin') {
            throw new HttpError(
                403,
                'FORBIDDEN',
                'Administrator access is required.'
            );
        }
    }

    await matched.route.handler(ctx);
};
