import { AsyncLocalStorage } from 'node:async_hooks';

export const queuedTripStorage = new AsyncLocalStorage<boolean>();
