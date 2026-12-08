import React, {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from 'react';
import {
    storageContext,
    type StorageContext,
} from '@/context/storage-context/storage-context';
import { useStorage } from '@/hooks/use-storage';
import {
    serverSyncContext,
    type ServerSyncContext,
    type SyncStatus,
} from './server-sync-context';
import { api, ApiError, type ServerDiagramMeta } from '@/lib/server/api-client';
import type { Diagram } from '@/lib/domain/diagram';
import type { DatabaseType } from '@/lib/domain/database-type';
import type { DatabaseEdition } from '@/lib/domain/database-edition';
import { toast } from '@/components/toast/use-toast';

const SAVE_DEBOUNCE_MS = 1500;
const DELETE_DEBOUNCE_MS = 400;
const OFFLINE_RETRY_MS = 10_000;

const FULL_DIAGRAM = {
    includeTables: true,
    includeRelationships: true,
    includeDependencies: true,
    includeAreas: true,
    includeCustomTypes: true,
    includeNotes: true,
} as const;

// Persisted so unsynced edits survive a reload and remote deletions can be detected.
const DIRTY_KEY = 'chartdb.server.dirty';
const KNOWN_KEY = 'chartdb.server.known';

const readSet = (key: string) => {
    try {
        return new Set<string>(JSON.parse(localStorage.getItem(key) ?? '[]'));
    } catch {
        return new Set<string>();
    }
};

const writeSet = (key: string, set: Set<string>) => {
    try {
        localStorage.setItem(key, JSON.stringify([...set]));
    } catch {
        // Storage full or unavailable; sync still works for this session.
    }
};

const metaToDiagram = (meta: ServerDiagramMeta): Diagram => ({
    id: meta.id,
    name: meta.name,
    databaseType: meta.databaseType as DatabaseType,
    databaseEdition: meta.databaseEdition as DatabaseEdition | undefined,
    createdAt: new Date(meta.createdAt),
    updatedAt: new Date(meta.updatedAt),
});

type PendingOp = 'put' | 'delete';

/**
 * Wraps the Dexie StorageProvider: every write still goes to IndexedDB (used as a local cache),
 * and the whole diagram is pushed to the server as one JSON snapshot after a short debounce.
 * Reads of a diagram pull the latest server snapshot into IndexedDB first.
 */
export const ServerSyncStorageProvider: React.FC<React.PropsWithChildren> = ({
    children,
}) => {
    const inner = useStorage();
    const innerRef = useRef(inner);
    innerRef.current = inner;

    const [metas, setMetas] = useState<Record<string, ServerDiagramMeta>>({});
    const [statuses, setStatuses] = useState<Record<string, SyncStatus>>({});
    const metasRef = useRef(new Map<string, ServerDiagramMeta>());
    const statusesRef = useRef(new Map<string, SyncStatus>());
    const dirtyRef = useRef(readSet(DIRTY_KEY));
    const knownRef = useRef(readSet(KNOWN_KEY));
    const pendingRef = useRef(new Map<string, PendingOp>());
    const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
    const inFlightRef = useRef(new Map<string, Promise<void>>());
    // Diagram currently open in the editor; used for writes that only carry an entity id.
    const activeDiagramIdRef = useRef<string>();
    // `push` retries through `schedule`, which is declared after it.
    const scheduleRef =
        useRef<(id: string, op: PendingOp, delay: number) => void>();

    // ------------------------------------------------------------ bookkeeping

    const setStatus = useCallback((id: string, status: SyncStatus) => {
        statusesRef.current.set(id, status);
        setStatuses((prev) => ({ ...prev, [id]: status }));
    }, []);

    const setMeta = useCallback((meta: ServerDiagramMeta) => {
        metasRef.current.set(meta.id, meta);
        setMetas((prev) => ({ ...prev, [meta.id]: meta }));
        if (!knownRef.current.has(meta.id)) {
            knownRef.current.add(meta.id);
            writeSet(KNOWN_KEY, knownRef.current);
        }
    }, []);

    const forget = useCallback((id: string) => {
        metasRef.current.delete(id);
        setMetas((prev) => {
            const next = { ...prev };
            delete next[id];
            return next;
        });
        if (knownRef.current.delete(id)) writeSet(KNOWN_KEY, knownRef.current);
        if (dirtyRef.current.delete(id)) writeSet(DIRTY_KEY, dirtyRef.current);
    }, []);

    const setDirty = useCallback((id: string, dirty: boolean) => {
        const changed = dirty
            ? !dirtyRef.current.has(id) && !!dirtyRef.current.add(id)
            : dirtyRef.current.delete(id);
        if (changed) writeSet(DIRTY_KEY, dirtyRef.current);
    }, []);

    // ------------------------------------------------------------ push / delete

    const push = useCallback(
        async (id: string, force = false) => {
            const meta = metasRef.current.get(id);
            if (meta && !meta.isOwner) {
                // Read-only copy of someone else's diagram: never push.
                setDirty(id, false);
                return;
            }

            const diagram = await innerRef.current.getDiagram(id, FULL_DIAGRAM);
            if (!diagram) {
                setDirty(id, false);
                return;
            }

            setStatus(id, { state: 'saving' });
            try {
                const { diagram: saved } = await api.putDiagram(
                    diagram,
                    meta?.version ?? null,
                    force
                );
                setMeta(saved);
                if (pendingRef.current.has(id)) {
                    setStatus(id, { state: 'pending' });
                } else {
                    setDirty(id, false);
                    setStatus(id, { state: 'synced' });
                }
            } catch (error) {
                if (!(error instanceof ApiError)) {
                    setStatus(id, {
                        state: 'offline',
                        message:
                            'Server unreachable. Changes are kept locally.',
                    });
                    if (!pendingRef.current.has(id)) {
                        scheduleRef.current?.(id, 'put', OFFLINE_RETRY_MS);
                    }
                    return;
                }
                if (error.code === 'VERSION_CONFLICT') {
                    setStatus(id, {
                        state: 'conflict',
                        message: error.message,
                    });
                    return;
                }
                if (error.code === 'NOT_OWNER' || error.status === 404) {
                    setDirty(id, false);
                }
                setStatus(id, { state: 'error', message: error.message });
            }
        },
        [setDirty, setMeta, setStatus]
    );

    const remove = useCallback(
        async (id: string) => {
            try {
                await api.deleteDiagram(id);
                forget(id);
            } catch (error) {
                if (error instanceof ApiError && error.status === 404) {
                    forget(id);
                    return;
                }
                toast({
                    title: 'Could not delete the diagram on the server',
                    description:
                        error instanceof ApiError
                            ? error.message
                            : 'Server unreachable. Please try again later.',
                    variant: 'destructive',
                });
            }
        },
        [forget]
    );

    const flush = useCallback(
        async (id: string): Promise<void> => {
            const running = inFlightRef.current.get(id);
            if (running) await running;

            const op = pendingRef.current.get(id);
            if (!op) return;
            pendingRef.current.delete(id);
            clearTimeout(timersRef.current.get(id));
            timersRef.current.delete(id);

            const task = (op === 'put' ? push(id) : remove(id)).finally(() =>
                inFlightRef.current.delete(id)
            );
            inFlightRef.current.set(id, task);
            await task;
        },
        [push, remove]
    );

    const schedule = useCallback(
        (id: string, op: PendingOp, delay: number) => {
            if (op === 'put') {
                const meta = metasRef.current.get(id);
                if (meta && !meta.isOwner) return;
                setDirty(id, true);
                // Do not hide an unresolved conflict behind a "pending" status.
                if (statusesRef.current.get(id)?.state === 'conflict') return;
                setStatus(id, { state: 'pending' });
            }
            pendingRef.current.set(id, op);
            clearTimeout(timersRef.current.get(id));
            timersRef.current.set(
                id,
                setTimeout(() => void flush(id), delay)
            );
        },
        [flush, setDirty, setStatus]
    );
    scheduleRef.current = schedule;

    // ------------------------------------------------------------ reads

    const getDiagram = useCallback<StorageContext['getDiagram']>(
        async (id, options) => {
            const local = innerRef.current;
            if (options?.includeTables) {
                activeDiagramIdRef.current = id;
            }

            // Push unsynced local edits before pulling, so they are not overwritten.
            if (dirtyRef.current.has(id) && !pendingRef.current.has(id)) {
                pendingRef.current.set(id, 'put');
            }
            if (pendingRef.current.has(id)) {
                await flush(id);
            }

            if (
                dirtyRef.current.has(id) ||
                statusesRef.current.get(id)?.state === 'conflict'
            ) {
                // Still unsynced (offline or conflict): keep working on the local copy.
                return local.getDiagram(id, options);
            }

            try {
                const { meta, data } = await api.getDiagram(id);
                await local.deleteDiagram(id);
                await local.addDiagram({ diagram: data });
                setMeta(meta);
                setStatus(id, { state: 'synced' });
            } catch (error) {
                if (error instanceof ApiError && error.status === 404) {
                    if (knownRef.current.has(id)) {
                        // Deleted on the server or made private by its owner.
                        await local.deleteDiagram(id);
                        forget(id);
                        return undefined;
                    }
                    // A diagram that only exists in this browser: upload it now.
                    const existing = await local.getDiagram(id, options);
                    if (existing) {
                        setStatus(id, { state: 'local-only' });
                        schedule(id, 'put', 0);
                    }
                    return existing;
                }
                if (error instanceof ApiError) {
                    throw error;
                }
                // Network error: fall back to the cached copy.
                setStatus(id, {
                    state: 'offline',
                    message: 'Server unreachable. Showing the cached copy.',
                });
            }

            return local.getDiagram(id, options);
        },
        [flush, forget, schedule, setMeta, setStatus]
    );

    const listDiagrams = useCallback<StorageContext['listDiagrams']>(
        async (options) => {
            const local = innerRef.current;
            let serverMetas: ServerDiagramMeta[];
            try {
                serverMetas = (await api.listDiagrams()).diagrams;
            } catch (error) {
                if (error instanceof ApiError) throw error;
                return local.listDiagrams(options);
            }

            // Hide diagrams whose deletion has not reached the server yet.
            serverMetas = serverMetas.filter(
                (meta) => pendingRef.current.get(meta.id) !== 'delete'
            );
            serverMetas.forEach(setMeta);
            const serverIds = new Set(serverMetas.map((m) => m.id));
            const cached = await local.listDiagrams(options);

            const localOnly: Diagram[] = [];
            for (const diagram of cached) {
                if (serverIds.has(diagram.id)) continue;
                if (knownRef.current.has(diagram.id)) {
                    // Gone from the server (deleted or private): drop the stale cache.
                    if (!dirtyRef.current.has(diagram.id)) {
                        await local.deleteDiagram(diagram.id);
                        forget(diagram.id);
                    }
                    continue;
                }
                localOnly.push(diagram);
                setStatus(diagram.id, {
                    state: 'local-only',
                    message: 'Only in this browser. Open it to upload.',
                });
            }

            return [...serverMetas.map(metaToDiagram), ...localOnly];
        },
        [forget, setMeta, setStatus]
    );

    // ------------------------------------------------------------ storage value

    const storage = useMemo<StorageContext>(() => {
        const call = <K extends keyof StorageContext>(key: K) =>
            ((...args: unknown[]) =>
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (innerRef.current[key] as any)(...args)) as StorageContext[K];

        // Writes that know their diagram id.
        const byDiagram =
            <P extends { diagramId: string }>(
                fn: (params: P) => Promise<void>
            ) =>
            async (params: P) => {
                await fn(params);
                schedule(params.diagramId, 'put', SAVE_DEBOUNCE_MS);
            };

        const byDiagramId =
            (fn: (diagramId: string) => Promise<void>) =>
            async (diagramId: string) => {
                await fn(diagramId);
                schedule(diagramId, 'put', SAVE_DEBOUNCE_MS);
            };

        // Writes that only carry the entity id: attribute them to the open diagram.
        const byActive =
            <P,>(fn: (params: P) => Promise<void>) =>
            async (params: P) => {
                await fn(params);
                const id = activeDiagramIdRef.current;
                if (id) schedule(id, 'put', SAVE_DEBOUNCE_MS);
            };

        return {
            // Per-browser settings stay local.
            getConfig: call('getConfig'),
            updateConfig: call('updateConfig'),
            getDiagramFilter: call('getDiagramFilter'),
            updateDiagramFilter: call('updateDiagramFilter'),
            deleteDiagramFilter: call('deleteDiagramFilter'),

            listDiagrams,
            getDiagram,
            addDiagram: async (params) => {
                await innerRef.current.addDiagram(params);
                schedule(params.diagram.id, 'put', 0);
            },
            updateDiagram: async (params) => {
                await innerRef.current.updateDiagram(params);
                schedule(
                    params.attributes.id ?? params.id,
                    'put',
                    SAVE_DEBOUNCE_MS
                );
            },
            deleteDiagram: async (id) => {
                await innerRef.current.deleteDiagram(id);
                // Debounced so delete-then-add (used to replace a diagram) becomes an update.
                schedule(id, 'delete', DELETE_DEBOUNCE_MS);
            },

            addTable: byDiagram(call('addTable')),
            getTable: call('getTable'),
            updateTable: byActive(call('updateTable')),
            putTable: byDiagram(call('putTable')),
            deleteTable: byDiagram(call('deleteTable')),
            listTables: call('listTables'),
            deleteDiagramTables: byDiagramId(call('deleteDiagramTables')),

            addRelationship: byDiagram(call('addRelationship')),
            getRelationship: call('getRelationship'),
            updateRelationship: byActive(call('updateRelationship')),
            deleteRelationship: byDiagram(call('deleteRelationship')),
            listRelationships: call('listRelationships'),
            deleteDiagramRelationships: byDiagramId(
                call('deleteDiagramRelationships')
            ),

            addDependency: byDiagram(call('addDependency')),
            getDependency: call('getDependency'),
            updateDependency: byActive(call('updateDependency')),
            deleteDependency: byDiagram(call('deleteDependency')),
            listDependencies: call('listDependencies'),
            deleteDiagramDependencies: byDiagramId(
                call('deleteDiagramDependencies')
            ),

            addArea: byDiagram(call('addArea')),
            getArea: call('getArea'),
            updateArea: byActive(call('updateArea')),
            deleteArea: byDiagram(call('deleteArea')),
            listAreas: call('listAreas'),
            deleteDiagramAreas: byDiagramId(call('deleteDiagramAreas')),

            addCustomType: byDiagram(call('addCustomType')),
            getCustomType: call('getCustomType'),
            updateCustomType: byActive(call('updateCustomType')),
            deleteCustomType: byDiagram(call('deleteCustomType')),
            listCustomTypes: call('listCustomTypes'),
            deleteDiagramCustomTypes: byDiagramId(
                call('deleteDiagramCustomTypes')
            ),

            addNote: byDiagram(call('addNote')),
            getNote: call('getNote'),
            updateNote: byActive(call('updateNote')),
            deleteNote: byDiagram(call('deleteNote')),
            listNotes: call('listNotes'),
            deleteDiagramNotes: byDiagramId(call('deleteDiagramNotes')),
        };
    }, [getDiagram, listDiagrams, schedule]);

    // ------------------------------------------------------------ lifecycle

    useEffect(() => {
        const flushAll = () => {
            for (const id of [...pendingRef.current.keys()]) void flush(id);
        };
        const onVisibility = () => {
            if (document.visibilityState === 'hidden') flushAll();
        };
        const onBeforeUnload = (event: BeforeUnloadEvent) => {
            const unsavedEdits =
                [...pendingRef.current.values()].includes('put') ||
                inFlightRef.current.size > 0;
            // Pending deletes are sent with keepalive, so they need no prompt.
            flushAll();
            if (unsavedEdits) {
                event.preventDefault();
            }
        };
        const timers = timersRef.current;

        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => {
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('beforeunload', onBeforeUnload);
            flushAll();
            timers.forEach(clearTimeout);
        };
    }, [flush]);

    // ------------------------------------------------------------ sync context

    const setVisibility = useCallback<ServerSyncContext['setVisibility']>(
        async (id, visibility) => {
            const { diagram } = await api.setVisibility(id, visibility);
            setMeta(diagram);
        },
        [setMeta]
    );

    const resolveConflict = useCallback<ServerSyncContext['resolveConflict']>(
        async (id, strategy) => {
            clearTimeout(timersRef.current.get(id));
            timersRef.current.delete(id);
            pendingRef.current.delete(id);

            if (strategy === 'discard-local') {
                setDirty(id, false);
                setStatus(id, { state: 'synced' });
                return;
            }

            await inFlightRef.current.get(id);
            setStatus(id, { state: 'saving' });
            await push(id, true);
        },
        [push, setDirty, setStatus]
    );

    const syncValue = useMemo<ServerSyncContext>(
        () => ({
            enabled: true,
            metas,
            statuses,
            setVisibility,
            resolveConflict,
        }),
        [metas, statuses, setVisibility, resolveConflict]
    );

    return (
        <serverSyncContext.Provider value={syncValue}>
            <storageContext.Provider value={storage}>
                {children}
            </storageContext.Provider>
        </serverSyncContext.Provider>
    );
};
