import type { Diagram } from '@/lib/domain/diagram';

export type UserRole = 'admin' | 'user';
export type UserStatus = 'pending' | 'active' | 'disabled';
export type DiagramVisibility = 'public' | 'private';

export interface ServerUser {
    id: string;
    email: string;
    role: UserRole;
    status: UserStatus;
    mustChangePassword: boolean;
    createdAt: number;
}

export interface AdminUser extends ServerUser {
    diagramCount: number;
}

export interface ServerDiagramMeta {
    id: string;
    name: string;
    databaseType: string;
    databaseEdition?: string;
    visibility: DiagramVisibility;
    tableCount: number;
    ownerEmail: string;
    isOwner: boolean;
    version: number;
    createdAt: number;
    updatedAt: number;
}

export class ApiError extends Error {
    readonly status: number;
    readonly code: string;
    readonly body: Record<string, unknown>;

    constructor(
        status: number,
        code: string,
        message: string,
        body: Record<string, unknown> = {}
    ) {
        super(message);
        this.status = status;
        this.code = code;
        this.body = body;
    }
}

export const isNetworkError = (error: unknown) => !(error instanceof ApiError);

// Listeners notified when the session is gone (401) or a password change is required.
type AuthEventListener = (
    code: 'UNAUTHENTICATED' | 'PASSWORD_CHANGE_REQUIRED'
) => void;
const authListeners = new Set<AuthEventListener>();
export const onAuthEvent = (listener: AuthEventListener) => {
    authListeners.add(listener);
    return () => {
        authListeners.delete(listener);
    };
};

const request = async <T>(
    method: string,
    path: string,
    body?: unknown,
    { notifyAuth = true }: { notifyAuth?: boolean } = {}
): Promise<T> => {
    const headers: Record<string, string> = { 'X-Requested-With': 'chartdb' };
    if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
    }

    const response = await fetch(path, {
        method,
        headers,
        credentials: 'same-origin',
        // Lets a delete finish even if the page navigates away right after it.
        keepalive: method === 'DELETE',
        body: body === undefined ? undefined : JSON.stringify(body),
    });

    if (response.status === 204) {
        return undefined as T;
    }

    let payload: Record<string, unknown> = {};
    try {
        payload = await response.json();
    } catch {
        // Non-JSON response (e.g. proxy error page).
    }

    if (!response.ok) {
        const error = (payload.error ?? {}) as Record<string, unknown>;
        const code = String(error.code ?? 'HTTP_' + response.status);
        const apiError = new ApiError(
            response.status,
            code,
            String(error.message ?? `Request failed (${response.status}).`),
            error
        );
        if (
            notifyAuth &&
            (code === 'UNAUTHENTICATED' || code === 'PASSWORD_CHANGE_REQUIRED')
        ) {
            authListeners.forEach((listener) => listener(code));
        }
        throw apiError;
    }

    return payload as T;
};

const diagramPath = (id: string) => `/api/diagrams/${encodeURIComponent(id)}`;

// Only Diagram.createdAt/updatedAt are Date objects; everything nested uses numbers.
export const reviveDiagram = (data: Diagram): Diagram => ({
    ...data,
    createdAt: new Date(data.createdAt),
    updatedAt: new Date(data.updatedAt),
});

export const api = {
    authConfig: () =>
        request<{ allowedEmailDomains: string[] }>('GET', '/api/auth/config'),
    me: () =>
        request<{ user: ServerUser }>('GET', '/api/auth/me', undefined, {
            notifyAuth: false,
        }),
    login: (email: string, password: string) =>
        request<{ user: ServerUser }>(
            'POST',
            '/api/auth/login',
            { email, password },
            { notifyAuth: false }
        ),
    register: (email: string, password: string) =>
        request<{ status: string; message: string }>(
            'POST',
            '/api/auth/register',
            { email, password },
            { notifyAuth: false }
        ),
    logout: () => request<void>('POST', '/api/auth/logout'),
    changePassword: (currentPassword: string, newPassword: string) =>
        request<{ user: ServerUser }>('POST', '/api/auth/change-password', {
            currentPassword,
            newPassword,
        }),

    listUsers: () => request<{ users: AdminUser[] }>('GET', '/api/admin/users'),
    updateUser: (
        id: string,
        changes: { status?: UserStatus; role?: UserRole }
    ) =>
        request<{ user: ServerUser }>(
            'PATCH',
            `/api/admin/users/${encodeURIComponent(id)}`,
            changes
        ),
    resetUserPassword: (id: string) =>
        request<{ temporaryPassword: string }>(
            'POST',
            `/api/admin/users/${encodeURIComponent(id)}/reset-password`
        ),

    listDiagrams: () =>
        request<{ diagrams: ServerDiagramMeta[] }>('GET', '/api/diagrams'),
    getDiagram: async (id: string) => {
        const result = await request<{
            diagram: ServerDiagramMeta;
            data: Diagram;
        }>('GET', diagramPath(id));
        return { meta: result.diagram, data: reviveDiagram(result.data) };
    },
    putDiagram: (diagram: Diagram, baseVersion: number | null, force = false) =>
        request<{ diagram: ServerDiagramMeta }>(
            'PUT',
            diagramPath(diagram.id),
            {
                data: diagram,
                baseVersion,
                force,
            }
        ),
    setVisibility: (id: string, visibility: DiagramVisibility) =>
        request<{ diagram: ServerDiagramMeta }>('PATCH', diagramPath(id), {
            visibility,
        }),
    deleteDiagram: (id: string) => request<void>('DELETE', diagramPath(id)),
};
