import { migration001Initial, type Migration } from './001_initial';
import { migration002Sync } from './002_sync';

export type { Migration };

export const LATEST_SCHEMA_VERSION = 2;

export const ALL_MIGRATIONS: Migration[] = [migration001Initial, migration002Sync];
