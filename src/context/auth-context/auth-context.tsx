import { createContext } from 'react';
import type { ServerUser } from '@/lib/server/api-client';

export interface AuthContext {
    // Always false when the app runs without the self-hosted server.
    enabled: boolean;
    loading: boolean;
    user: ServerUser | null;
    login: (email: string, password: string) => Promise<void>;
    register: (email: string, password: string) => Promise<string>;
    logout: () => Promise<void>;
    changePassword: (
        currentPassword: string,
        newPassword: string
    ) => Promise<void>;
}

export const authContext = createContext<AuthContext>({
    enabled: false,
    loading: false,
    user: null,
    login: async () => {},
    register: async () => '',
    logout: async () => {},
    changePassword: async () => {},
});
