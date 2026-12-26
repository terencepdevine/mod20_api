import request from 'supertest';
import app from '../../app';

const jwt = require('jsonwebtoken');
const User = require('../../models/userModel');

export const API = '/api/v1';

export interface TestUser {
  id: string;
  role: 'user' | 'admin';
  token: string;
}

let userCount = 0;

/** A user with a login token. Users live in the test file's own database. */
export const createUser = async (role: 'user' | 'admin' = 'user'): Promise<TestUser> => {
  userCount++;
  const user = await User.create({
    name: `Test ${role} ${userCount}`,
    email: `test-${role}-${userCount}@example.test`,
    password: 'test-password-123',
    passwordConfirm: 'test-password-123',
    role
  });
  const token = jwt.sign({ id: user._id.toString() }, process.env.JWT_SECRET, { expiresIn: '1h' });
  return { id: user._id.toString(), role, token };
};

export const createAdmin = (): Promise<TestUser> => createUser('admin');

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';

/**
 * A request to the app as a user (null: signed out). Paths start after
 * /api/v1, e.g. send('post', '/systems', admin, { name }).
 */
export const send = (method: Method, path: string, as: TestUser | null = null, body?: unknown): request.Test => {
  let req = request(app)[method](`${API}${path}`);
  if (as) req = req.set('Authorization', `Bearer ${as.token}`);
  return body === undefined ? req : req.send(body as object);
};

export interface TestSystem {
  id: string;
  slug: string;
  name: string;
  gameplay: {
    maxLevel: number;
    hitDice: number[];
    hitPoints: { firstLevel: string; perLevel: string; perLevelFixed?: number };
    abilities: Array<{ id: string; name: string }>;
    skills: Array<{ id: string; name: string; relatedAbility?: { id: string } }>;
    languages: Array<{ id: string; name: string }>;
  };
  // Anything else the response has
  [key: string]: unknown;
}

let systemCount = 0;

/** A new system, seeded like any other (lists, abilities, skills, languages, Spellcasting) */
export const createSystem = async (admin: TestUser, name?: string): Promise<TestSystem> => {
  systemCount++;
  const res = await send('post', '/systems', admin, { name: name ?? `Test System ${systemCount}` });
  if (res.status !== 201) throw new Error(`Creating a system failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
};

/** The ids of a system's list items, by name */
export const listItems = async (system: TestSystem, kind: string): Promise<Array<{ id: string; name: string }>> => {
  const res = await send('get', `/systems/${system.slug}/lists/${kind}`);
  return res.body.data;
};

export const listItemId = async (system: TestSystem, kind: string, name?: string): Promise<string> => {
  const items = await listItems(system, kind);
  const item = name ? items.find((entry) => entry.name === name) : items[0];
  if (!item) throw new Error(`No ${name ?? 'item'} in the ${kind} list`);
  return item.id;
};

export const abilityId = (system: TestSystem, name: string): string => {
  const ability = system.gameplay.abilities.find((entry) => entry.name === name);
  if (!ability) throw new Error(`No ability ${name}`);
  return ability.id;
};

/** The system's Spellcasting power system, as the API returns it */
export const spellcasting = async (system: TestSystem) => {
  const res = await send('get', `/systems/${system.slug}/power-systems`);
  return res.body.data[0];
};

/** A multipart upload as a user: one file in `field`, plus text fields */
export const sendFile = (
  path: string,
  as: TestUser | null,
  file: { field: string; content: Buffer; filename: string; contentType?: string },
  fields: Record<string, string> = {}
): request.Test => {
  let req = request(app).post(`${API}${path}`);
  if (as) req = req.set('Authorization', `Bearer ${as.token}`);
  for (const [name, value] of Object.entries(fields)) req = req.field(name, value);
  return req.attach(file.field, file.content, { filename: file.filename, contentType: file.contentType ?? 'application/octet-stream' });
};

/** A GET of a path outside the API (static files) */
export const getPath = (path: string): request.Test => request(app).get(path);
