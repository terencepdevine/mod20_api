const mongoose = require('mongoose');
const dotenv = require('dotenv');

/**
 * Connect to the same database the API server uses (config.env).
 * Run scripts from the mod20_api folder: node scripts/<script>.js
 */
async function connectDB() {
  dotenv.config({ path: './config.env' });

  if (!process.env.DATABASE || !process.env.DATABASE_PASSWORD) {
    throw new Error('DATABASE or DATABASE_PASSWORD is not set in config.env');
  }

  const DB = process.env.DATABASE.replace('<PASSWORD>', process.env.DATABASE_PASSWORD);
  // Same query behavior as the server (server.ts)
  mongoose.set('strictQuery', true);
  await mongoose.connect(DB);
  console.log('Connected to MongoDB');

  return mongoose.connection.db;
}

module.exports = connectDB;
