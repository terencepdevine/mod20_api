import crypto from 'crypto';
import mongoose from 'mongoose';

/**
 * Each test file gets its own database on the in-memory replica set, dropped
 * when the file is done. Anything but the in-memory server is refused.
 */
const uri = process.env.MOD20_TEST_MONGO_URI;

/** This test file's database, as a connection string (scripts run against it) */
export const testDatabaseUri = (): string => {
  if (!uri) throw new Error('The in-memory database is not running (tests/setup/globalSetup.ts)');
  const url = new URL(uri);
  url.pathname = `/${mongoose.connection.name}`;
  return url.toString();
};

beforeAll(async () => {
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\//.test(uri)) {
    throw new Error('Tests only run against the in-memory database');
  }
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri, { dbName: `test-${crypto.randomBytes(6).toString('hex')}` });
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});
