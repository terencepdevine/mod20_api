import path from 'path';

// The public folder: PUBLIC_DIR when set, else public/ in the working
// directory the server starts in (__dirname would point at dist/ in the
// compiled build). Resolved once: uploads are written here and app.ts serves
// it, so the two always agree.
export const PUBLIC_DIR = path.resolve(process.env.PUBLIC_DIR || 'public');
