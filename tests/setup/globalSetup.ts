import { MongoMemoryReplSet } from 'mongodb-memory-server';

/**
 * Starts one in-memory MongoDB replica set for the whole run (transactions
 * need a replica set). Each test file uses its own database on it.
 */
export default async function globalSetup(): Promise<void> {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  (globalThis as { __MONGO_REPL_SET__?: MongoMemoryReplSet }).__MONGO_REPL_SET__ = replSet;
  // Read by tests/setup/database.ts in each test worker
  process.env.MOD20_TEST_MONGO_URI = replSet.getUri();
}
