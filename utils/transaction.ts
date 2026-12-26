import mongoose, { ClientSession } from 'mongoose';

/**
 * Runs work in a transaction: every write it makes with the session is saved
 * together, or none is. The driver retries work on a transient error, so it
 * must only change the database through the session. Operations inside run
 * one at a time (a transaction can't run them in parallel). Returns what
 * work returns.
 */
export const inTransaction = async <T>(work: (session: ClientSession) => Promise<T>): Promise<T> => {
  const session = await mongoose.startSession();
  try {
    let result: T | undefined;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result as T;
  } finally {
    await session.endSession();
  }
};
