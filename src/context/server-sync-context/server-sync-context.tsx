import { createContext } from 'react';
import type {
    DiagramVisibility,
    ServerDiagramMeta,
} from '@/lib/server/api-client';

export type SyncState =
    | 'synced'
    | 'pending'
    | 'saving'
    | 'offline'
    | 'conflict'
    | 'error'
    | 'local-only';

export interface SyncStatus {
    state: SyncState;
    message?: string;
}

export interface ServerSyncContext {
    enabled: boolean;
    metas: Record<string, ServerDiagramMeta>;
    statuses: Record<string, SyncStatus>;
    setVisibility: (id: string, visibility: DiagramVisibility) => Promise<void>;
    // 'discard-local' drops unsynced local changes; the caller should reload the diagram afterwards.
    resolveConflict: (
        id: string,
        strategy: 'discard-local' | 'overwrite-server'
    ) => Promise<void>;
}

export const serverSyncContext = createContext<ServerSyncContext>({
    enabled: false,
    metas: {},
    statuses: {},
    setVisibility: async () => {},
    resolveConflict: async () => {},
});
