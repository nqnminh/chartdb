import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { loadConfig } from '../src/config.ts';
import { openDatabase, type Database } from '../src/db.ts';
import { ensureBootstrapAdmin } from '../src/auth.ts';
import { createApp } from '../src/app.ts';

const ADMIN = { email: 'admin@acme.test', password: 'admin-password-1' };

let server: Server;
let db: Database;
let baseUrl: string;

class Client {
    cookie = '';

    async call(
        method: string,
        path: string,
        body?: unknown,
        { csrf = true }: { csrf?: boolean } = {}
    ) {
        const headers: Record<string, string> = {};
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        if (csrf) headers['X-Requested-With'] = 'chartdb';
        if (this.cookie) headers.Cookie = this.cookie;

        const res = await fetch(baseUrl + path, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        return {
            status: res.status,
            body: text ? JSON.parse(text) : undefined,
        };
    }
}

const login = async (email: string, password: string) => {
    const client = new Client();
    const res = await client.call('POST', '/api/auth/login', {
        email,
        password,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return client;
};

const registerAndApprove = async (admin: Client, email: string) => {
    const anon = new Client();
    const reg = await anon.call('POST', '/api/auth/register', {
        email,
        password: 'user-password-1',
    });
    assert.equal(reg.status, 201);
    const users = await admin.call('GET', '/api/admin/users');
    const user = users.body.users.find(
        (u: { email: string }) => u.email === email
    );
    const approve = await admin.call('PATCH', `/api/admin/users/${user.id}`, {
        status: 'active',
    });
    assert.equal(approve.status, 200);
    return {
        id: user.id as string,
        client: await login(email, 'user-password-1'),
    };
};

const diagram = (id: string, name = 'Shop', tables = 2) => ({
    id,
    name,
    databaseType: 'postgresql',
    tables: Array.from({ length: tables }, (_, i) => ({
        id: `t${i}`,
        name: `t${i}`,
    })),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
});

before(async () => {
    const config = {
        ...loadConfig({}),
        allowedEmailDomains: ['acme.test'],
        staticDir: '/nonexistent',
    };
    db = openDatabase(':memory:');
    await ensureBootstrapAdmin(db, ADMIN.email, ADMIN.password, () => {});
    server = createApp(db, config, () => {});
    await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve)
    );
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
    server.close();
    db.close();
});

describe('auth', () => {
    test('rejects registration outside the allowed domain', async () => {
        const res = await new Client().call('POST', '/api/auth/register', {
            email: 'bob@gmail.com',
            password: 'whatever-123',
        });
        assert.equal(res.status, 400);
        assert.equal(res.body.error.code, 'EMAIL_DOMAIN_NOT_ALLOWED');
    });

    test('pending accounts cannot sign in until approved', async () => {
        const anon = new Client();
        await anon.call('POST', '/api/auth/register', {
            email: 'pending@acme.test',
            password: 'pending-pass-1',
        });
        const res = await anon.call('POST', '/api/auth/login', {
            email: 'pending@acme.test',
            password: 'pending-pass-1',
        });
        assert.equal(res.status, 403);
        assert.equal(res.body.error.code, 'ACCOUNT_PENDING');
    });

    test('duplicate registration is rejected', async () => {
        const res = await new Client().call('POST', '/api/auth/register', {
            email: 'PENDING@acme.test',
            password: 'pending-pass-1',
        });
        assert.equal(res.status, 409);
    });

    test('wrong password is rejected', async () => {
        const res = await new Client().call('POST', '/api/auth/login', {
            email: ADMIN.email,
            password: 'nope-nope-nope',
        });
        assert.equal(res.status, 401);
    });

    test('mutations without the CSRF header are rejected', async () => {
        const res = await new Client().call('POST', '/api/auth/login', ADMIN, {
            csrf: false,
        });
        assert.equal(res.status, 403);
        assert.equal(res.body.error.code, 'CSRF_CHECK_FAILED');
    });

    test('unauthenticated requests get 401', async () => {
        const res = await new Client().call('GET', '/api/diagrams');
        assert.equal(res.status, 401);
    });

    test('non-admins cannot use admin endpoints', async () => {
        const admin = await login(ADMIN.email, ADMIN.password);
        const { client } = await registerAndApprove(admin, 'plain@acme.test');
        const res = await client.call('GET', '/api/admin/users');
        assert.equal(res.status, 403);
    });

    test('admin password reset forces a password change', async () => {
        const admin = await login(ADMIN.email, ADMIN.password);
        const { id, client: oldSession } = await registerAndApprove(
            admin,
            'reset@acme.test'
        );

        const reset = await admin.call(
            'POST',
            `/api/admin/users/${id}/reset-password`
        );
        assert.equal(reset.status, 200);
        const temp = reset.body.temporaryPassword as string;

        // Existing sessions are revoked.
        assert.equal(
            (await oldSession.call('GET', '/api/auth/me')).status,
            401
        );

        const user = await login('reset@acme.test', temp);
        const me = await user.call('GET', '/api/auth/me');
        assert.equal(me.body.user.mustChangePassword, true);

        const blocked = await user.call('GET', '/api/diagrams');
        assert.equal(blocked.body.error.code, 'PASSWORD_CHANGE_REQUIRED');

        const change = await user.call('POST', '/api/auth/change-password', {
            currentPassword: temp,
            newPassword: 'brand-new-pass-1',
        });
        assert.equal(change.status, 200);
        assert.equal((await user.call('GET', '/api/diagrams')).status, 200);
    });

    test('disabling a user revokes their sessions', async () => {
        const admin = await login(ADMIN.email, ADMIN.password);
        const { id, client } = await registerAndApprove(
            admin,
            'gone@acme.test'
        );
        await admin.call('PATCH', `/api/admin/users/${id}`, {
            status: 'disabled',
        });
        assert.equal((await client.call('GET', '/api/auth/me')).status, 401);
    });
});

describe('diagrams', () => {
    let alice: Client;
    let bob: Client;
    let admin: Client;

    before(async () => {
        admin = await login(ADMIN.email, ADMIN.password);
        alice = (await registerAndApprove(admin, 'alice@acme.test')).client;
        bob = (await registerAndApprove(admin, 'bob@acme.test')).client;
    });

    test('create, update with version check, and conflict', async () => {
        const created = await alice.call('PUT', '/api/diagrams/d1', {
            data: diagram('d1'),
            baseVersion: null,
        });
        assert.equal(created.status, 201);
        assert.equal(created.body.diagram.version, 1);
        assert.equal(created.body.diagram.tableCount, 2);
        assert.equal(created.body.diagram.visibility, 'public');

        const updated = await alice.call('PUT', '/api/diagrams/d1', {
            data: diagram('d1', 'Shop v2', 3),
            baseVersion: 1,
        });
        assert.equal(updated.status, 200);
        assert.equal(updated.body.diagram.version, 2);

        const stale = await alice.call('PUT', '/api/diagrams/d1', {
            data: diagram('d1', 'Stale'),
            baseVersion: 1,
        });
        assert.equal(stale.status, 409);
        assert.equal(stale.body.error.currentVersion, 2);

        const forced = await alice.call('PUT', '/api/diagrams/d1', {
            data: diagram('d1', 'Forced'),
            baseVersion: 1,
            force: true,
        });
        assert.equal(forced.status, 200);
        assert.equal(forced.body.diagram.version, 3);
    });

    test('rejects mismatched ids', async () => {
        const res = await alice.call('PUT', '/api/diagrams/x', {
            data: diagram('y'),
            baseVersion: null,
        });
        assert.equal(res.status, 400);
    });

    test('public diagrams are readable but not writable by others', async () => {
        const list = await bob.call('GET', '/api/diagrams');
        const d1 = list.body.diagrams.find(
            (d: { id: string }) => d.id === 'd1'
        );
        assert.equal(d1.isOwner, false);
        assert.equal(d1.ownerEmail, 'alice@acme.test');

        const read = await bob.call('GET', '/api/diagrams/d1');
        assert.equal(read.status, 200);
        assert.equal(read.body.data.name, 'Forced');

        const write = await bob.call('PUT', '/api/diagrams/d1', {
            data: diagram('d1', 'Hijack'),
            baseVersion: 3,
            force: true,
        });
        assert.equal(write.status, 403);

        const visibility = await bob.call('PATCH', '/api/diagrams/d1', {
            visibility: 'private',
        });
        assert.equal(visibility.status, 403);

        const del = await bob.call('DELETE', '/api/diagrams/d1');
        assert.equal(del.status, 403);
    });

    test('private diagrams are hidden from others', async () => {
        const res = await alice.call('PATCH', '/api/diagrams/d1', {
            visibility: 'private',
        });
        assert.equal(res.status, 200);

        const list = await bob.call('GET', '/api/diagrams');
        assert.equal(
            list.body.diagrams.some((d: { id: string }) => d.id === 'd1'),
            false
        );
        assert.equal((await bob.call('GET', '/api/diagrams/d1')).status, 404);
        const write = await bob.call('PUT', '/api/diagrams/d1', {
            data: diagram('d1'),
            baseVersion: null,
        });
        assert.equal(write.status, 404);

        // The owner still sees it.
        assert.equal((await alice.call('GET', '/api/diagrams/d1')).status, 200);
    });

    test('owner can delete', async () => {
        assert.equal(
            (await alice.call('DELETE', '/api/diagrams/d1')).status,
            204
        );
        assert.equal((await alice.call('GET', '/api/diagrams/d1')).status, 404);
    });

    test('oversized bodies are rejected', async () => {
        const huge = {
            ...diagram('big'),
            filler: 'x'.repeat(21 * 1024 * 1024),
        };
        const res = await alice.call('PUT', '/api/diagrams/big', {
            data: huge,
            baseVersion: null,
        });
        assert.equal(res.status, 413);
    });
});
