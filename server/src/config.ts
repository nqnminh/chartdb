import path from 'node:path';

const list = (value: string | undefined): string[] =>
    (value ?? '')
        .split(',')
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean);

const int = (value: string | undefined, fallback: number): number => {
    const parsed = Number.parseInt(value ?? '', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export interface ServerConfig {
    port: number;
    host: string;
    dataDir: string;
    dbFile: string;
    staticDir: string;
    allowedEmailDomains: string[];
    adminEmail?: string;
    adminPassword?: string;
    cookieSecure: boolean;
    sessionTtlMs: number;
    maxBodyBytes: number;
    // Values exposed to the browser through /config.js (same keys as the nginx image).
    publicEnv: Record<string, string>;
}

export const loadConfig = (env = process.env): ServerConfig => {
    const dataDir = path.resolve(env.DATA_DIR ?? './data');

    return {
        port: int(env.PORT, 3000),
        host: env.HOST ?? '0.0.0.0',
        dataDir,
        dbFile: env.DB_FILE ?? path.join(dataDir, 'chartdb.sqlite'),
        staticDir: path.resolve(env.STATIC_DIR ?? './dist'),
        allowedEmailDomains: list(env.ALLOWED_EMAIL_DOMAINS),
        adminEmail: env.ADMIN_EMAIL?.trim().toLowerCase() || undefined,
        adminPassword: env.ADMIN_PASSWORD || undefined,
        cookieSecure: env.COOKIE_SECURE === 'true',
        sessionTtlMs: int(env.SESSION_TTL_DAYS, 30) * 24 * 60 * 60 * 1000,
        maxBodyBytes: int(env.MAX_BODY_MB, 20) * 1024 * 1024,
        publicEnv: {
            SERVER_MODE: 'true',
            OPENAI_API_KEY: env.OPENAI_API_KEY ?? '',
            OPENAI_API_ENDPOINT: env.OPENAI_API_ENDPOINT ?? '',
            LLM_MODEL_NAME: env.LLM_MODEL_NAME ?? '',
            HIDE_CHARTDB_CLOUD: env.HIDE_CHARTDB_CLOUD ?? 'true',
            DISABLE_ANALYTICS: env.DISABLE_ANALYTICS ?? 'true',
        },
    };
};
