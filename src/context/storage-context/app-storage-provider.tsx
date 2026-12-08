import React from 'react';
import { StorageProvider } from './storage-provider';
import { ServerSyncStorageProvider } from '@/context/server-sync-context/server-sync-storage-provider';
import { SERVER_MODE } from '@/lib/env';

// Local IndexedDB storage, plus server sync when running against the self-hosted backend.
export const AppStorageProvider: React.FC<React.PropsWithChildren> = ({
    children,
}) => (
    <StorageProvider>
        {SERVER_MODE ? (
            <ServerSyncStorageProvider>{children}</ServerSyncStorageProvider>
        ) : (
            children
        )}
    </StorageProvider>
);
