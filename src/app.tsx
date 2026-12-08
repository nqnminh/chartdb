import React from 'react';
import { RouterProvider } from 'react-router-dom';
import { router } from './router';
import { TooltipProvider } from './components/tooltip/tooltip';
import { HelmetData } from './helmet/helmet-data';
import { HelmetProvider } from 'react-helmet-async';
import { AuthProvider } from './context/auth-context/auth-provider';
import { useAuth } from './hooks/use-auth';
import { LocalConfigProvider } from './context/local-config-context/local-config-provider';
import { ThemeProvider } from './context/theme-context/theme-provider';
import { Spinner } from './components/spinner/spinner';
import {
    LoginPage,
    RequiredPasswordChangePage,
} from './pages/auth-page/auth-page';

// In server mode, nothing renders until the user is signed in.
const AuthGate: React.FC<React.PropsWithChildren> = ({ children }) => {
    const { enabled, loading, user } = useAuth();

    if (!enabled) {
        return <>{children}</>;
    }

    if (loading) {
        return (
            <div className="flex h-dvh w-full items-center justify-center">
                <Spinner size="large" />
            </div>
        );
    }

    if (!user || user.mustChangePassword) {
        return (
            <LocalConfigProvider>
                <ThemeProvider>
                    {user ? <RequiredPasswordChangePage /> : <LoginPage />}
                </ThemeProvider>
            </LocalConfigProvider>
        );
    }

    return <>{children}</>;
};

export const App = () => {
    return (
        <HelmetProvider>
            <HelmetData />
            <TooltipProvider>
                <AuthProvider>
                    <AuthGate>
                        <RouterProvider router={router} />
                    </AuthGate>
                </AuthProvider>
            </TooltipProvider>
        </HelmetProvider>
    );
};
