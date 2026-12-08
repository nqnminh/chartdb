import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { Database } from './db.ts';

const scrypt = promisify(crypto.scrypt) as (
    password: crypto.BinaryLike,
    salt: crypto.BinaryLike,
    keylen: number,
    options: crypto.ScryptOptions
) => Promise<Buffer>;

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export const SESSION_COOKIE = 'chartdb_session';
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 256;

export type UserRole = 'admin' | 'user';
export type UserStatus = 'pending' | 'active' | 'disabled';

export interface UserRow {
    id: string;
    email: string;
    password_hash: string;
    role: UserRole;
    status: UserStatus;
    must_change_password: number;
    created_at: number;
    updated_at: number;
}

export interface PublicUser {
    id: string;
    email: string;
    role: UserRole;
    status: UserStatus;
    mustChangePassword: boolean;
    createdAt: number;
}

export const toPublicUser = (row: UserRow): PublicUser => ({
    id: row.id,
    email: row.email,
    role: row.role,
    status: row.status,
    mustChangePassword: row.must_change_password === 1,
    createdAt: row.created_at,
});

export const newId = () => crypto.randomUUID();

export const hashPassword = async (password: string): Promise<string> => {
    const salt = crypto.randomBytes(16);
    const hash = await scrypt(password, salt, SCRYPT.keylen, {
        N: SCRYPT.N,
        r: SCRYPT.r,
        p: SCRYPT.p,
    });
    return [
        'scrypt',
        SCRYPT.N,
        SCRYPT.r,
        SCRYPT.p,
        salt.toString('base64'),
        hash.toString('base64'),
    ].join('$');
};

export const verifyPassword = async (
    password: string,
    stored: string
): Promise<boolean> => {
    const [algo, n, r, p, saltB64, hashB64] = stored.split('$');
    if (algo !== 'scrypt' || !saltB64 || !hashB64) {
        return false;
    }
    const expected = Buffer.from(hashB64, 'base64');
    const actual = await scrypt(
        password,
        Buffer.from(saltB64, 'base64'),
        expected.length,
        { N: Number(n), r: Number(r), p: Number(p) }
    );
    return crypto.timingSafeEqual(expected, actual);
};

// Used when the email is unknown so login timing does not reveal which accounts exist.
let dummyHash: Promise<string> | undefined;
export const burnPasswordCheck = async (password: string) => {
    dummyHash ??= hashPassword('chartdb-dummy-password');
    await verifyPassword(password, await dummyHash);
};

export const generateTemporaryPassword = () =>
    crypto.randomBytes(12).toString('base64url');

const hashToken = (token: string) =>
    crypto.createHash('sha256').update(token).digest('hex');

export const createSession = (
    db: Database,
    userId: string,
    ttlMs: number
): string => {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    db.prepare(
        'INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
    ).run(hashToken(token), userId, now, now + ttlMs);
    return token;
};

export const findSessionUser = (
    db: Database,
    token: string | undefined
): UserRow | undefined => {
    if (!token) return undefined;
    return db
        .prepare(
            `SELECT u.* FROM sessions s
             JOIN users u ON u.id = s.user_id
             WHERE s.id = ? AND s.expires_at > ? AND u.status = 'active'`
        )
        .get(hashToken(token), Date.now()) as UserRow | undefined;
};

export const deleteSession = (db: Database, token: string | undefined) => {
    if (!token) return;
    db.prepare('DELETE FROM sessions WHERE id = ?').run(hashToken(token));
};

export const deleteUserSessions = (
    db: Database,
    userId: string,
    exceptToken?: string
) => {
    if (exceptToken) {
        db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(
            userId,
            hashToken(exceptToken)
        );
    } else {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    }
};

export const purgeExpiredSessions = (db: Database) => {
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
};

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const isValidEmail = (email: string) =>
    email.length <= 254 && EMAIL_PATTERN.test(email);

export const isAllowedDomain = (email: string, allowedDomains: string[]) => {
    if (allowedDomains.length === 0) return true;
    const domain = email.split('@').pop() ?? '';
    return allowedDomains.includes(domain);
};

export const passwordProblem = (password: unknown): string | undefined => {
    if (typeof password !== 'string') return 'Password is required.';
    if (password.length < MIN_PASSWORD_LENGTH)
        return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
    if (password.length > MAX_PASSWORD_LENGTH)
        return `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`;
    return undefined;
};

/**
 * Creates the bootstrap admin from ADMIN_EMAIL / ADMIN_PASSWORD when no active admin exists.
 * Never overwrites an existing account's password.
 */
export const ensureBootstrapAdmin = async (
    db: Database,
    email: string | undefined,
    password: string | undefined,
    log: (message: string) => void
) => {
    const admin = db
        .prepare(
            "SELECT id FROM users WHERE role = 'admin' AND status = 'active' LIMIT 1"
        )
        .get();
    if (admin) return;

    if (!email || !password) {
        log(
            'WARNING: no active admin exists. Set ADMIN_EMAIL and ADMIN_PASSWORD to create one.'
        );
        return;
    }

    const problem = passwordProblem(password);
    if (problem) {
        throw new Error(`ADMIN_PASSWORD is invalid: ${problem}`);
    }

    const now = Date.now();
    const existing = db
        .prepare('SELECT id FROM users WHERE email = ?')
        .get(email) as { id: string } | undefined;

    if (existing) {
        db.prepare(
            "UPDATE users SET role = 'admin', status = 'active', updated_at = ? WHERE id = ?"
        ).run(now, existing.id);
        log(`Promoted existing user ${email} to admin.`);
        return;
    }

    db.prepare(
        `INSERT INTO users (id, email, password_hash, role, status, must_change_password, created_at, updated_at)
         VALUES (?, ?, ?, 'admin', 'active', 0, ?, ?)`
    ).run(newId(), email, await hashPassword(password), now, now);
    log(`Created admin account ${email}.`);
};

/** Fixed-window limiter for login attempts, kept in memory (single instance deployment). */
export class AttemptLimiter {
    private readonly attempts = new Map<
        string,
        { count: number; resetAt: number }
    >();
    private readonly max: number;
    private readonly windowMs: number;

    constructor(max: number, windowMs: number) {
        this.max = max;
        this.windowMs = windowMs;
    }

    isBlocked(key: string): boolean {
        const entry = this.attempts.get(key);
        if (!entry) return false;
        if (entry.resetAt <= Date.now()) {
            this.attempts.delete(key);
            return false;
        }
        return entry.count >= this.max;
    }

    fail(key: string) {
        const now = Date.now();
        const entry = this.attempts.get(key);
        if (!entry || entry.resetAt <= now) {
            this.attempts.set(key, { count: 1, resetAt: now + this.windowMs });
        } else {
            entry.count++;
        }
    }

    reset(key: string) {
        this.attempts.delete(key);
    }
}
