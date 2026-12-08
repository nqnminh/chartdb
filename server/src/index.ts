import { loadConfig } from './config.ts';
import { openDatabase } from './db.ts';
import { ensureBootstrapAdmin, purgeExpiredSessions } from './auth.ts';
import { createApp } from './app.ts';

const log = (message: string) =>
    console.log(`[${new Date().toISOString()}] ${message}`);

const config = loadConfig();
const db = openDatabase(config.dbFile);

await ensureBootstrapAdmin(db, config.adminEmail, config.adminPassword, log);

if (config.allowedEmailDomains.length === 0) {
    log(
        'WARNING: ALLOWED_EMAIL_DOMAINS is empty, so any email address can register (accounts still need admin approval).'
    );
}

purgeExpiredSessions(db);
const purgeTimer = setInterval(() => purgeExpiredSessions(db), 60 * 60 * 1000);
purgeTimer.unref();

const server = createApp(db, config, log);
server.listen(config.port, config.host, () => {
    log(`ChartDB server listening on http://${config.host}:${config.port}`);
    log(`Database: ${config.dbFile}`);
    log(`Static files: ${config.staticDir}`);
});

const shutdown = (signal: string) => {
    log(`Received ${signal}, shutting down.`);
    server.close(() => {
        db.close();
        process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
