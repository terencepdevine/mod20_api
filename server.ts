const mongoose = require('mongoose');
const dotenv = require('dotenv');

process.on('uncaughtException', err => {
  console.log(err.name, err.message);
  process.exit(1);
});

dotenv.config({ path: './config.env', quiet: true });

import app from './app';
import { mediaStorageProblems } from './utils/mediaStorage';

// Settings the API can't run without. Only their names are printed, never values.
const missing = [
  !process.env.DATABASE && 'DATABASE',
  process.env.DATABASE?.includes('<PASSWORD>') && !process.env.DATABASE_PASSWORD && 'DATABASE_PASSWORD',
  !process.env.JWT_SECRET && 'JWT_SECRET'
].filter(Boolean);
if (missing.length) {
  console.error(`Can't start: ${missing.join(', ')} not set. Add them to config.env (see config.env.example).`);
  process.exit(1);
}
// Media storage: an unknown MEDIA_STORAGE, or R2 without every setting it needs
const storageProblems = mediaStorageProblems();
if (storageProblems.length) {
  console.error(`Can't start: ${storageProblems.join('; ')}. Add them to config.env (see config.env.example).`);
  process.exit(1);
}
// Password reset emails need these; everything else works without them
const missingEmail = ['EMAIL_FROM', 'CLIENT_URL'].filter((name) => !process.env[name]);
if (missingEmail.length) {
  console.warn(`Password reset emails are off until ${missingEmail.join(' and ')} are set in config.env.`);
}

const DB = (process.env.DATABASE as string).replace('<PASSWORD>', process.env.DATABASE_PASSWORD ?? '');

// Filters drop fields the schema doesn't define. This is Mongoose 6's default;
// Mongoose 7 changes it, so it's set explicitly.
mongoose.set('strictQuery', true);

mongoose
  .connect(DB)
  .then(() => console.log('DB connection successful!'));

const port = process.env.PORT || 3000;
const server = app.listen(port, () => {
  console.log(`App running on port ${port}...`);
});

process.on('unhandledRejection', err => {
  console.log('UNHANDLED REJECTION! Shutting down...');

  if (err instanceof Error) {
    console.log(err.name, err.message);
  } else {
    console.log('Unknown error', err);
  }

  server.close(() => {
    process.exit(1);
  });
});
