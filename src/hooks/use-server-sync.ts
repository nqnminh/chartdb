import { useContext } from 'react';
import { serverSyncContext } from '@/context/server-sync-context/server-sync-context';

export const useServerSync = () => useContext(serverSyncContext);
