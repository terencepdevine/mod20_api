import { createAdmin, createSystem, send, TestSystem, TestUser } from '../helpers';
import { queryParser, removeUnsafeKeys } from '../../utils/requestSanitizer';

/**
 * What hpp, express-mongo-sanitize and helmet's defaults did, now done by
 * utils/requestSanitizer.ts and helmet 9: query strings and bodies can't
 * carry MongoDB operators, a repeated query key keeps its last value, and
 * uploads can be shown by the client on another origin.
 */

let admin: TestUser;
let system: TestSystem;

beforeAll(async () => {
  admin = await createAdmin();
  system = await createSystem(admin, 'Hardening');
});

describe('the query parser', () => {
  it('keeps the last value of a repeated key, drops operator and dotted keys, and parses flat', () => {
    expect(queryParser('search=a&search=b&$where=1&a.b=2&tier[$gt]=1&limit=5')).toEqual({
      search: 'b',
      'tier[$gt]': '1',
      limit: '5'
    });
  });

  it('answers a repeated list key with its last value, as hpp did', async () => {
    const res = await send('get', `/systems/${system.slug}/lists/conditions?limit=200&limit=2`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
  });

  it('ignores an operator in a query string', async () => {
    const res = await send('get', `/systems/${system.slug}/lists/conditions?$where=sleep(1000)`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(15);
  });
});

describe('the body', () => {
  it('loses operator and dotted keys at every depth', () => {
    const body = { email: { $gt: '' }, name: 'A', nested: [{ 'a.b': 1, ok: { $ne: null, keep: true } }] };
    removeUnsafeKeys(body);
    expect(body).toEqual({ email: {}, name: 'A', nested: [{ ok: { keep: true } }] });
  });

  it("can't log in with an operator for the email", async () => {
    const res = await send('post', '/users/login', null, { email: { $gt: '' }, password: 'anything' });
    expect(res.status).toBe(400);
  });
});

describe('security headers', () => {
  it('lets the client on another origin load uploads, and sets helmet 9 defaults', async () => {
    const res = await send('get', `/systems/${system.slug}`);
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
