import React, { useEffect, useState } from 'react';
import ChartDBLogo from '@/assets/logo-light.png';
import ChartDBDarkLogo from '@/assets/logo-dark.png';
import { Button } from '@/components/button/button';
import { Input } from '@/components/input/input';
import { Label } from '@/components/label/label';
import {
    Card,
    CardContent,
    CardDescription,
    CardFooter,
    CardHeader,
    CardTitle,
} from '@/components/card/card';
import { Alert, AlertDescription } from '@/components/alert/alert';
import { useAuth } from '@/hooks/use-auth';
import { useTheme } from '@/hooks/use-theme';
import { api, ApiError } from '@/lib/server/api-client';

const errorMessage = (error: unknown) =>
    error instanceof ApiError
        ? error.message
        : 'Cannot reach the server. Please try again.';

const AuthLayout: React.FC<
    React.PropsWithChildren<{ title: string; description: string }>
> = ({ title, description, children }) => {
    const { effectiveTheme } = useTheme();
    return (
        <div className="flex min-h-dvh w-full items-center justify-center bg-background p-4">
            <div className="flex w-full max-w-sm flex-col items-center gap-6">
                <img
                    src={
                        effectiveTheme === 'light'
                            ? ChartDBLogo
                            : ChartDBDarkLogo
                    }
                    alt="ChartDB"
                    className="h-6"
                />
                <Card className="w-full">
                    <CardHeader>
                        <CardTitle>{title}</CardTitle>
                        <CardDescription>{description}</CardDescription>
                    </CardHeader>
                    {children}
                </Card>
            </div>
        </div>
    );
};

export const LoginPage: React.FC = () => {
    const { login, register } = useAuth();
    const [mode, setMode] = useState<'login' | 'register'>('login');
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [confirm, setConfirm] = useState('');
    const [error, setError] = useState<string>();
    const [notice, setNotice] = useState<string>();
    const [submitting, setSubmitting] = useState(false);
    const [domains, setDomains] = useState<string[]>([]);

    useEffect(() => {
        api.authConfig()
            .then(({ allowedEmailDomains }) => setDomains(allowedEmailDomains))
            .catch(() => {});
    }, []);

    const switchMode = (next: 'login' | 'register') => {
        setMode(next);
        setError(undefined);
        setNotice(undefined);
        setPassword('');
        setConfirm('');
    };

    const onSubmit = async (event: React.FormEvent) => {
        event.preventDefault();
        setError(undefined);
        setNotice(undefined);

        if (mode === 'register' && password !== confirm) {
            setError('Passwords do not match.');
            return;
        }

        setSubmitting(true);
        try {
            if (mode === 'login') {
                await login(email, password);
            } else {
                const message = await register(email, password);
                switchMode('login');
                setNotice(message);
            }
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setSubmitting(false);
        }
    };

    const domainHint =
        domains.length > 0
            ? `Use your ${domains.map((d) => '@' + d).join(' or ')} email address.`
            : undefined;

    return (
        <AuthLayout
            title={mode === 'login' ? 'Sign in' : 'Create an account'}
            description={
                mode === 'login'
                    ? 'Sign in to access your team diagrams.'
                    : 'New accounts must be approved by an administrator.'
            }
        >
            <form onSubmit={onSubmit}>
                <CardContent className="flex flex-col gap-4">
                    {notice ? (
                        <Alert>
                            <AlertDescription>{notice}</AlertDescription>
                        </Alert>
                    ) : null}
                    {error ? (
                        <Alert variant="destructive">
                            <AlertDescription>{error}</AlertDescription>
                        </Alert>
                    ) : null}
                    <div className="flex flex-col gap-2">
                        <Label htmlFor="auth-email">Email</Label>
                        <Input
                            id="auth-email"
                            type="email"
                            autoComplete="email"
                            required
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder={
                                domains[0] ? `name@${domains[0]}` : undefined
                            }
                        />
                        {mode === 'register' && domainHint ? (
                            <p className="text-xs text-muted-foreground">
                                {domainHint}
                            </p>
                        ) : null}
                    </div>
                    <div className="flex flex-col gap-2">
                        <Label htmlFor="auth-password">Password</Label>
                        <Input
                            id="auth-password"
                            type="password"
                            autoComplete={
                                mode === 'login'
                                    ? 'current-password'
                                    : 'new-password'
                            }
                            required
                            minLength={mode === 'register' ? 8 : undefined}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                        />
                    </div>
                    {mode === 'register' ? (
                        <div className="flex flex-col gap-2">
                            <Label htmlFor="auth-confirm">
                                Confirm password
                            </Label>
                            <Input
                                id="auth-confirm"
                                type="password"
                                autoComplete="new-password"
                                required
                                value={confirm}
                                onChange={(e) => setConfirm(e.target.value)}
                            />
                        </div>
                    ) : null}
                </CardContent>
                <CardFooter className="flex flex-col gap-3">
                    <Button
                        type="submit"
                        className="w-full"
                        disabled={submitting}
                    >
                        {mode === 'login' ? 'Sign in' : 'Create account'}
                    </Button>
                    <Button
                        type="button"
                        variant="link"
                        className="h-auto p-0 text-xs"
                        onClick={() =>
                            switchMode(mode === 'login' ? 'register' : 'login')
                        }
                    >
                        {mode === 'login'
                            ? "Don't have an account? Register"
                            : 'Already have an account? Sign in'}
                    </Button>
                    {mode === 'login' ? (
                        <p className="text-center text-xs text-muted-foreground">
                            Forgot your password? Ask an administrator to reset
                            it.
                        </p>
                    ) : null}
                </CardFooter>
            </form>
        </AuthLayout>
    );
};

export const ChangePasswordForm: React.FC<{
    required?: boolean;
    onDone?: () => void;
}> = ({ required, onDone }) => {
    const { changePassword, logout } = useAuth();
    const [current, setCurrent] = useState('');
    const [next, setNext] = useState('');
    const [confirm, setConfirm] = useState('');
    const [error, setError] = useState<string>();
    const [submitting, setSubmitting] = useState(false);

    const onSubmit = async (event: React.FormEvent) => {
        event.preventDefault();
        setError(undefined);
        if (next !== confirm) {
            setError('New passwords do not match.');
            return;
        }
        setSubmitting(true);
        try {
            await changePassword(current, next);
            onDone?.();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <form onSubmit={onSubmit}>
            <CardContent className="flex flex-col gap-4">
                {error ? (
                    <Alert variant="destructive">
                        <AlertDescription>{error}</AlertDescription>
                    </Alert>
                ) : null}
                <div className="flex flex-col gap-2">
                    <Label htmlFor="pw-current">
                        {required ? 'Temporary password' : 'Current password'}
                    </Label>
                    <Input
                        id="pw-current"
                        type="password"
                        autoComplete="current-password"
                        required
                        value={current}
                        onChange={(e) => setCurrent(e.target.value)}
                    />
                </div>
                <div className="flex flex-col gap-2">
                    <Label htmlFor="pw-new">New password</Label>
                    <Input
                        id="pw-new"
                        type="password"
                        autoComplete="new-password"
                        required
                        minLength={8}
                        value={next}
                        onChange={(e) => setNext(e.target.value)}
                    />
                </div>
                <div className="flex flex-col gap-2">
                    <Label htmlFor="pw-confirm">Confirm new password</Label>
                    <Input
                        id="pw-confirm"
                        type="password"
                        autoComplete="new-password"
                        required
                        value={confirm}
                        onChange={(e) => setConfirm(e.target.value)}
                    />
                </div>
            </CardContent>
            <CardFooter className="flex flex-col gap-3">
                <Button type="submit" className="w-full" disabled={submitting}>
                    Change password
                </Button>
                {required ? (
                    <Button
                        type="button"
                        variant="link"
                        className="h-auto p-0 text-xs"
                        onClick={() => logout()}
                    >
                        Sign out
                    </Button>
                ) : null}
            </CardFooter>
        </form>
    );
};

export const RequiredPasswordChangePage: React.FC = () => (
    <AuthLayout
        title="Change your password"
        description="An administrator reset your password. Choose a new one to continue."
    >
        <ChangePasswordForm required />
    </AuthLayout>
);
