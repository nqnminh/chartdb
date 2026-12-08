import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { authContext, type AuthContext } from './auth-context';
import {
    api,
    ApiError,
    onAuthEvent,
    type ServerUser,
} from '@/lib/server/api-client';
import { SERVER_MODE } from '@/lib/env';

export const AuthProvider: React.FC<React.PropsWithChildren> = ({
    children,
}) => {
    const [user, setUser] = useState<ServerUser | null>(null);
    const [loading, setLoading] = useState(SERVER_MODE);

    const refresh = useCallback(async () => {
        try {
            const { user } = await api.me();
            setUser(user);
        } catch (error) {
            if (error instanceof ApiError && error.status === 401) {
                setUser(null);
            } else {
                // Server unreachable: keep whatever we had; requests will retry.
                console.error('Failed to load session', error);
            }
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        if (!SERVER_MODE) return;
        refresh();
        return onAuthEvent((code) => {
            if (code === 'UNAUTHENTICATED') {
                setUser(null);
            } else {
                refresh();
            }
        });
    }, [refresh]);

    const login = useCallback<AuthContext['login']>(async (email, password) => {
        const { user } = await api.login(email, password);
        setUser(user);
    }, []);

    const register = useCallback<AuthContext['register']>(
        async (email, password) => {
            const { message } = await api.register(email, password);
            return message;
        },
        []
    );

    const logout = useCallback<AuthContext['logout']>(async () => {
        try {
            await api.logout();
        } finally {
            setUser(null);
        }
    }, []);

    const changePassword = useCallback<AuthContext['changePassword']>(
        async (currentPassword, newPassword) => {
            const { user } = await api.changePassword(
                currentPassword,
                newPassword
            );
            setUser(user);
        },
        []
    );

    const value = useMemo<AuthContext>(
        () => ({
            enabled: SERVER_MODE,
            loading,
            user,
            login,
            register,
            logout,
            changePassword,
        }),
        [loading, user, login, register, logout, changePassword]
    );

    return (
        <authContext.Provider value={value}>{children}</authContext.Provider>
    );
};
