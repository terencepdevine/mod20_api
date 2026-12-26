import { send } from '../helpers';

/** Prompt 4: accounts and password resets */

// Emails are captured, never sent
jest.mock('../../utils/email', () => jest.fn());
const sendEmail = require('../../utils/email') as jest.Mock;
const User = require('../../models/userModel');

const EMAIL = 'reset-me@example.test';
const PASSWORD = 'first-password-1';

beforeAll(async () => {
  await User.create({ name: 'Reset Me', email: EMAIL, password: PASSWORD, passwordConfirm: PASSWORD });
});

beforeEach(() => sendEmail.mockReset());

it('forgot password gives the same answer whether or not the email has an account', async () => {
  const known = await send('post', '/users/forgotPassword', null, { email: EMAIL });
  const unknown = await send('post', '/users/forgotPassword', null, { email: 'nobody@example.test' });
  expect(known.status).toBe(200);
  expect(unknown.status).toBe(200);
  expect(known.body).toEqual(unknown.body);
  expect(sendEmail).toHaveBeenCalledTimes(1);
});

it('emails a link to the client page, never logs the token, and the link resets the password', async () => {
  const logs: string[] = [];
  const spies = (['log', 'info', 'warn', 'error'] as const).map((level) =>
    jest.spyOn(console, level).mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(' ')))
  );
  await send('post', '/users/forgotPassword', null, { email: EMAIL });
  spies.forEach((spy) => spy.mockRestore());

  const { email, message } = sendEmail.mock.calls[0][0];
  expect(email).toBe(EMAIL);
  const link = message.match(/http:\/\/client\.test\/reset-password\/([0-9a-f]{64})/);
  expect(link).toBeTruthy();
  expect(message).not.toMatch(/PATCH|api\/v1/);
  expect(logs.some((line) => line.includes(link[1]))).toBe(false);

  const NEW_PASSWORD = 'second-password-2';
  const reset = await send('patch', `/users/resetPassword/${link[1]}`, null, { password: NEW_PASSWORD, passwordConfirm: NEW_PASSWORD });
  expect(reset.status).toBe(200);
  expect((await send('patch', `/users/resetPassword/${link[1]}`, null, { password: NEW_PASSWORD, passwordConfirm: NEW_PASSWORD })).status).toBe(400);

  const login = await send('post', '/users/login', null, { email: EMAIL, password: NEW_PASSWORD });
  expect(login.status).toBe(200);
  expect(login.body.data).not.toHaveProperty('passwordResetToken');
  expect(login.body.data).not.toHaveProperty('password');
});

it('a failed email is a 500 AppError and clears the token', async () => {
  sendEmail.mockRejectedValueOnce(new Error('SMTP down'));
  const res = await send('post', '/users/forgotPassword', null, { email: EMAIL });
  expect(res.status).toBe(500);
  expect(res.body.message).toMatch(/error sending the email/);
  const user = await User.findOne({ email: EMAIL }).select('+passwordResetToken');
  expect(user.passwordResetToken).toBeUndefined();
});

it('only user and admin are roles', async () => {
  const user = new User({ name: 'X', email: 'x@example.test', password: PASSWORD, passwordConfirm: PASSWORD, role: 'lead-guide' });
  await expect(user.validate()).rejects.toMatchObject({ errors: { role: expect.anything() } });
});
