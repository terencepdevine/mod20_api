const mongoose = require('mongoose');
const dotenv = require('dotenv');

/**
 * Connect to the same database the API server uses (config.env).
 * Run scripts from the mod20_api folder: node scripts/<script>.js
 * A DATABASE already set in the environment wins, and then config.env isn't
 * read at all (the tests point scripts at their in-memory database this way).
 */
async function connectDB() {
  if (!process.env.DATABASE) dotenv.config({ path: './config.env', quiet: true });

  const { DATABASE, DATABASE_PASSWORD } = process.env;
  if (!DATABASE) throw new Error('DATABASE is not set in config.env');
  if (DATABASE.includes('<PASSWORD>') && !DATABASE_PASSWORD) {
    throw new Error('DATABASE_PASSWORD is not set in config.env');
  }

  const DB = DATABASE.replace('<PASSWORD>', DATABASE_PASSWORD ?? '');
  // Same query behavior as the server (server.ts)
  mongoose.set('strictQuery', true);
  await mongoose.connect(DB);
  console.log('Connected to MongoDB');

  return mongoose.connection.db;
}

module.exports = connectDB;
