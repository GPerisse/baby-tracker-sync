import { LATEST_SCHEMA_VERSION, migration001Initial, type Migration } from './001_initial';

export { LATEST_SCHEMA_VERSION };
export type { Migration };

export const ALL_MIGRATIONS: Migration[] = [migration001Initial];
