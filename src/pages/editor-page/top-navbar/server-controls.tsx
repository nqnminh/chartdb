import React, { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    AlertTriangle,
    Check,
    CloudOff,
    Copy,
    Globe,
    HardDrive,
    Loader2,
    Lock,
    LogOut,
    KeyRound,
    Shield,
    User,
} from 'lucide-react';
import { Badge } from '@/components/badge/badge';
import { Button } from '@/components/button/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/dropdown-menu/dropdown-menu';
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from '@/components/popover/popover';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/dialog/dialog';
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from '@/components/tooltip/tooltip';
import { toast } from '@/components/toast/use-toast';
import { useAuth } from '@/hooks/use-auth';
import { useServerSync } from '@/hooks/use-server-sync';
import { useChartDB } from '@/hooks/use-chartdb';
import { useStorage } from '@/hooks/use-storage';
import { cloneDiagram } from '@/lib/clone';
import { ApiError } from '@/lib/server/api-client';
import { ChangePasswordForm } from '@/pages/auth-page/auth-page';
import type { SyncState } from '@/context/server-sync-context/server-sync-context';

const STATUS_VIEW: Record<
    SyncState,
    { label: string; icon: React.ReactNode; destructive?: boolean }
> = {
    synced: { label: 'Saved to server', icon: <Check size={14} /> },
    pending: { label: 'Unsaved changes', icon: <Loader2 size={14} /> },
    saving: {
        label: 'Saving…',
        icon: <Loader2 size={14} className="animate-spin" />,
    },
    offline: { label: 'Offline', icon: <CloudOff size={14} /> },
    'local-only': { label: 'Uploading…', icon: <HardDrive size={14} /> },
    conflict: {
        label: 'Conflict',
        icon: <AlertTriangle size={14} />,
        destructive: true,
    },
    error: {
        label: 'Not saved',
        icon: <AlertTriangle size={14} />,
        destructive: true,
    },
};

const SyncBadge: React.FC = () => {
    const { diagramId, loadDiagram } = useChartDB();
    const { statuses, resolveConflict } = useServerSync();
    const [busy, setBusy] = useState(false);
    const status = statuses[diagramId];

    const resolve = useCallback(
        async (strategy: 'discard-local' | 'overwrite-server') => {
            setBusy(true);
            try {
                await resolveConflict(diagramId, strategy);
                if (strategy === 'discard-local') {
                    await loadDiagram(diagramId);
                }
            } finally {
                setBusy(false);
            }
        },
        [diagramId, loadDiagram, resolveConflict]
    );

    if (!status) return null;
    const view = STATUS_VIEW[status.state];

    const badge = (
        <Badge
            variant={view.destructive ? 'destructive' : 'secondary'}
            className="flex cursor-default gap-1.5 whitespace-nowrap"
        >
            {view.icon}
            {view.label}
        </Badge>
    );

    if (status.state === 'conflict') {
        return (
            <Popover>
                <PopoverTrigger asChild>
                    <button type="button">{badge}</button>
                </PopoverTrigger>
                <PopoverContent className="flex w-80 flex-col gap-3 text-sm">
                    <p className="font-medium">
                        This diagram was changed in another tab or device.
                    </p>
                    <p className="text-muted-foreground">
                        Choose which version to keep. The other one will be
                        lost.
                    </p>
                    <div className="flex flex-col gap-2">
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => resolve('discard-local')}
                        >
                            Load the server version
                        </Button>
                        <Button
                            size="sm"
                            variant="destructive"
                            disabled={busy}
                            onClick={() => resolve('overwrite-server')}
                        >
                            Overwrite with my version
                        </Button>
                    </div>
                </PopoverContent>
            </Popover>
        );
    }

    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <span>{badge}</span>
            </TooltipTrigger>
            {status.message ? (
                <TooltipContent>{status.message}</TooltipContent>
            ) : null}
        </Tooltip>
    );
};

const DiagramAccess: React.FC = () => {
    const { diagramId } = useChartDB();
    const { metas, setVisibility } = useServerSync();
    const { getDiagram, addDiagram } = useStorage();
    const navigate = useNavigate();
    const meta = metas[diagramId];

    const changeVisibility = useCallback(
        async (visibility: 'public' | 'private') => {
            try {
                await setVisibility(diagramId, visibility);
            } catch (error) {
                toast({
                    title: 'Could not change visibility',
                    description:
                        error instanceof ApiError
                            ? error.message
                            : 'Server unreachable.',
                    variant: 'destructive',
                });
            }
        },
        [diagramId, setVisibility]
    );

    const makeCopy = useCallback(async () => {
        const source = await getDiagram(diagramId, {
            includeTables: true,
            includeRelationships: true,
            includeDependencies: true,
            includeAreas: true,
            includeCustomTypes: true,
            includeNotes: true,
        });
        if (!source) return;
        const { diagram } = cloneDiagram(source);
        const now = new Date();
        await addDiagram({
            diagram: {
                ...diagram,
                name: `${source.name} (Copy)`,
                createdAt: now,
                updatedAt: now,
            },
        });
        navigate(`/diagrams/${diagram.id}`);
    }, [addDiagram, diagramId, getDiagram, navigate]);

    if (!meta) return null;

    if (!meta.isOwner) {
        return (
            <div className="flex items-center gap-2">
                <Tooltip>
                    <TooltipTrigger asChild>
                        <span>
                            <Badge
                                variant="outline"
                                className="flex gap-1.5 whitespace-nowrap"
                            >
                                <Lock size={14} />
                                Read-only
                            </Badge>
                        </span>
                    </TooltipTrigger>
                    <TooltipContent>Owned by {meta.ownerEmail}</TooltipContent>
                </Tooltip>
                <Button
                    size="sm"
                    variant="outline"
                    className="h-7"
                    onClick={makeCopy}
                >
                    <Copy />
                    Make a copy
                </Button>
            </div>
        );
    }

    const isPublic = meta.visibility === 'public';
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline" className="h-7">
                    {isPublic ? <Globe /> : <Lock />}
                    {isPublic ? 'Team' : 'Private'}
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuItem
                    onClick={() => changeVisibility('public')}
                    className="flex items-start gap-2"
                >
                    <Globe className="mt-0.5 size-4" />
                    <div>
                        <div className="font-medium">Team</div>
                        <div className="text-xs text-muted-foreground">
                            Everyone in the company can view. Only you can edit.
                        </div>
                    </div>
                </DropdownMenuItem>
                <DropdownMenuItem
                    onClick={() => changeVisibility('private')}
                    className="flex items-start gap-2"
                >
                    <Lock className="mt-0.5 size-4" />
                    <div>
                        <div className="font-medium">Private</div>
                        <div className="text-xs text-muted-foreground">
                            Only you can see this diagram.
                        </div>
                    </div>
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
};

const AccountMenu: React.FC = () => {
    const { user, logout } = useAuth();
    const [changingPassword, setChangingPassword] = useState(false);

    if (!user) return null;

    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        aria-label="Account"
                    >
                        <User />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <DropdownMenuLabel className="font-normal">
                        <div className="text-sm font-medium">{user.email}</div>
                        <div className="text-xs capitalize text-muted-foreground">
                            {user.role}
                        </div>
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {user.role === 'admin' ? (
                        <DropdownMenuItem
                            onClick={() => window.open('/admin', '_blank')}
                            className="gap-2"
                        >
                            <Shield className="size-4" />
                            Manage users
                        </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem
                        onClick={() => setChangingPassword(true)}
                        className="gap-2"
                    >
                        <KeyRound className="size-4" />
                        Change password
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                        onClick={() => logout()}
                        className="gap-2"
                    >
                        <LogOut className="size-4" />
                        Sign out
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            <Dialog open={changingPassword} onOpenChange={setChangingPassword}>
                <DialogContent className="max-w-sm p-0">
                    <DialogHeader className="px-6 pt-6">
                        <DialogTitle>Change password</DialogTitle>
                        <DialogDescription>
                            Other signed-in sessions will be signed out.
                        </DialogDescription>
                    </DialogHeader>
                    <ChangePasswordForm
                        onDone={() => {
                            setChangingPassword(false);
                            toast({ title: 'Password changed' });
                        }}
                    />
                </DialogContent>
            </Dialog>
        </>
    );
};

export const ServerControls: React.FC = () => {
    const { enabled } = useServerSync();
    if (!enabled) return null;

    return (
        <div className="flex items-center gap-2">
            <SyncBadge />
            <DiagramAccess />
            <AccountMenu />
        </div>
    );
};
