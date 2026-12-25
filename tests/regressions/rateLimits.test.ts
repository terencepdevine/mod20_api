import { send } from '../helpers';

/**
 * Prompt 4: tries per email address per 15 minutes. Its own test file, so
 * the limits (kept in the app's memory) start from zero.
 */

jest.mock('../../utils/email', () => jest.fn());

it('allows 5 failed logins per email address, then refuses with a JSON 429', async () => {
  const statuses: number[] = [];
  let last: { message?: string } = {};
  for (let i = 0; i < 6; i++) {
    const res = await send('post', '/users/login', null, { email: 'target@example.test', password: 'wrong' });
    statuses.push(res.status);
    last = res.body;
  }
  expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  expect(last.message).toMatch(/Too many failed logins for this email/);
});

it('allows 3 password reset requests per email address', async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 4; i++) statuses.push((await send('post', '/users/forgotPassword', null, { email: 'reset@example.test' })).status);
  expect(statuses).toEqual([200, 200, 200, 429]);
});
