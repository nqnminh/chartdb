import React, { useCallback, useEffect, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { ArrowLeft, Copy } from 'lucide-react';
import { Badge } from '@/components/badge/badge';
import { Button } from '@/components/button/button';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/table/table';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import { Alert, AlertDescription } from '@/components/alert/alert';
import { Input } from '@/components/input/input';
import { Spinner } from '@/components/spinner/spinner';
import { Toaster } from '@/components/toast/toaster';
import { toast } from '@/components/toast/use-toast';
import { LocalConfigProvider } from '@/context/local-config-context/local-config-provider';
import { ThemeProvider } from '@/context/theme-context/theme-provider';
import { useAuth } from '@/hooks/use-auth';
import {
    api,
    ApiError,
    type AdminUser,
    type UserRole,
    type UserStatus,
} from '@/lib/server/api-client';

const STATUS_BADGE: Record<
    UserStatus,
    'default' | 'secondary' | 'destructive' | 'outline'
> = {
    pending: 'default',
    active: 'secondary',
    disabled: 'destructive',
};

const describeError = (error: unknown) =>
    error instanceof ApiError ? error.message : 'Server unreachable.';

const AdminPageComponent: React.FC = () => {
    const { user, enabled } = useAuth();
    const [users, setUsers] = useState<AdminUser[]>();
    const [error, setError] = useState<string>();
    const [busyId, setBusyId] = useState<string>();
    const [resetResult, setResetResult] = useState<{
        email: string;
        password: string;
    }>();
    const [filter, setFilter] = useState('');

    const load = useCallback(async () => {
        try {
            setUsers((await api.listUsers()).users);
            setError(undefined);
        } catch (err) {
            setError(describeError(err));
        }
    }, []);

    useEffect(() => {
        if (enabled && user?.role === 'admin') load();
    }, [enabled, user?.role, load]);

    const run = useCallback(
        async (id: string, action: () => Promise<unknown>) => {
            setBusyId(id);
            try {
                await action();
                await load();
            } catch (err) {
                toast({
                    title: 'Action failed',
                    description: describeError(err),
                    variant: 'destructive',
                });
            } finally {
                setBusyId(undefined);
            }
        },
        [load]
    );

    const update = (
        target: AdminUser,
        changes: { status?: UserStatus; role?: UserRole }
    ) => run(target.id, () => api.updateUser(target.id, changes));

    const resetPassword = (target: AdminUser) =>
        run(target.id, async () => {
            if (
                !window.confirm(
                    `Reset the password for ${target.email}? They will be signed out everywhere.`
                )
            ) {
                return;
            }
            const { temporaryPassword } = await api.resetUserPassword(
                target.id
            );
            setResetResult({
                email: target.email,
                password: temporaryPassword,
            });
        });

    if (!enabled) {
        return (
            <div className="p-8 text-sm">
                User management is only available on the self-hosted server.
            </div>
        );
    }

    if (user?.role !== 'admin') {
        return (
            <div className="p-8 text-sm">
                You need administrator access to view this page.
            </div>
        );
    }

    const visibleUsers = (users ?? []).filter((u) =>
        u.email.includes(filter.trim().toLowerCase())
    );
    const pendingCount = (users ?? []).filter(
        (u) => u.status === 'pending'
    ).length;

    return (
        <div className="min-h-dvh bg-background">
            <Helmet>
                <title>ChartDB - Users</title>
            </Helmet>
            <nav className="flex h-12 items-center gap-3 border-b px-4">
                <Button variant="ghost" size="sm" asChild>
                    <a href="/">
                        <ArrowLeft />
                        Back to diagrams
                    </a>
                </Button>
                <span className="text-sm font-medium">User management</span>
            </nav>
            <main className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
                {pendingCount > 0 ? (
                    <Alert>
                        <AlertDescription>
                            {pendingCount} account
                            {pendingCount > 1 ? 's are' : ' is'} waiting for
                            approval.
                        </AlertDescription>
                    </Alert>
                ) : null}
                {error ? (
                    <Alert variant="destructive">
                        <AlertDescription>{error}</AlertDescription>
                    </Alert>
                ) : null}
                <Input
                    placeholder="Filter by email"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    className="max-w-xs"
                />
                {!users && !error ? (
                    <Spinner size="large" />
                ) : (
                    <div className="rounded-md border">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Email</TableHead>
                                    <TableHead>Status</TableHead>
                                    <TableHead>Role</TableHead>
                                    <TableHead className="text-center">
                                        Diagrams
                                    </TableHead>
                                    <TableHead>Registered</TableHead>
                                    <TableHead className="text-right">
                                        Actions
                                    </TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {visibleUsers.map((u) => {
                                    const isSelf = u.id === user.id;
                                    const busy = busyId === u.id;
                                    return (
                                        <TableRow key={u.id}>
                                            <TableCell className="font-medium">
                                                {u.email}
                                                {isSelf ? (
                                                    <span className="ml-1 text-xs text-muted-foreground">
                                                        (you)
                                                    </span>
                                                ) : null}
                                            </TableCell>
                                            <TableCell>
                                                <Badge
                                                    variant={
                                                        STATUS_BADGE[u.status]
                                                    }
                                                    className="capitalize"
                                                >
                                                    {u.status}
                                                </Badge>
                                            </TableCell>
                                            <TableCell className="capitalize">
                                                {u.role}
                                            </TableCell>
                                            <TableCell className="text-center">
                                                {u.diagramCount}
                                            </TableCell>
                                            <TableCell>
                                                {new Date(
                                                    u.createdAt
                                                ).toLocaleDateString()}
                                            </TableCell>
                                            <TableCell>
                                                {isSelf ? null : (
                                                    <div className="flex justify-end gap-2">
                                                        {u.status !==
                                                        'active' ? (
                                                            <Button
                                                                size="sm"
                                                                disabled={busy}
                                                                onClick={() =>
                                                                    update(u, {
                                                                        status: 'active',
                                                                    })
                                                                }
                                                            >
                                                                {u.status ===
                                                                'pending'
                                                                    ? 'Approve'
                                                                    : 'Enable'}
                                                            </Button>
                                                        ) : (
                                                            <Button
                                                                size="sm"
                                                                variant="outline"
                                                                disabled={busy}
                                                                onClick={() =>
                                                                    update(u, {
                                                                        status: 'disabled',
                                                                    })
                                                                }
                                                            >
                                                                Disable
                                                            </Button>
                                                        )}
                                                        <Button
                                                            size="sm"
                                                            variant="outline"
                                                            disabled={busy}
                                                            onClick={() =>
                                                                update(u, {
                                                                    role:
                                                                        u.role ===
                                                                        'admin'
                                                                            ? 'user'
                                                                            : 'admin',
                                                                })
                                                            }
                                                        >
                                                            {u.role === 'admin'
                                                                ? 'Remove admin'
                                                                : 'Make admin'}
                                                        </Button>
                                                        <Button
                                                            size="sm"
                                                            variant="outline"
                                                            disabled={busy}
                                                            onClick={() =>
                                                                resetPassword(u)
                                                            }
                                                        >
                                                            Reset password
                                                        </Button>
                                                    </div>
                                                )}
                                            </TableCell>
                                        </TableRow>
                                    );
                                })}
                            </TableBody>
                        </Table>
                    </div>
                )}
            </main>

            <Dialog
                open={!!resetResult}
                onOpenChange={(open) => !open && setResetResult(undefined)}
            >
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>Temporary password</DialogTitle>
                        <DialogDescription>
                            Send this password to {resetResult?.email}. It is
                            shown only once, and they must change it after
                            signing in.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="flex items-center gap-2">
                        <Input
                            readOnly
                            value={resetResult?.password ?? ''}
                            className="font-mono"
                        />
                        <Button
                            variant="outline"
                            size="icon"
                            aria-label="Copy password"
                            onClick={() => {
                                navigator.clipboard
                                    ?.writeText(resetResult?.password ?? '')
                                    .then(() => toast({ title: 'Copied' }));
                            }}
                        >
                            <Copy />
                        </Button>
                    </div>
                    <DialogFooter>
                        <Button onClick={() => setResetResult(undefined)}>
                            Done
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Toaster />
        </div>
    );
};

export const AdminPage: React.FC = () => (
    <LocalConfigProvider>
        <ThemeProvider>
            <AdminPageComponent />
        </ThemeProvider>
    </LocalConfigProvider>
);
