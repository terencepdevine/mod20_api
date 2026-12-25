const nodemailer = require('nodemailer');

export interface EmailOptions {
  email: string; // Recipient
  subject: string;
  message: string; // Plain text
}

/**
 * Sends a plain text email through the EMAIL_* SMTP settings, from
 * EMAIL_FROM (e.g. "Mod20 <no-reply@example.com>")
 */
const sendEmail = async ({ email, subject, message }: EmailOptions): Promise<void> => {
  const from = process.env.EMAIL_FROM;
  if (!from) throw new Error('EMAIL_FROM is not set');

  const transporter = nodemailer.createTransport({
    host: process.env.EMAIL_HOST,
    port: Number(process.env.EMAIL_PORT),
    auth: {
      user: process.env.EMAIL_USERNAME,
      pass: process.env.EMAIL_PASSWORD
    }
  });

  await transporter.sendMail({ from, to: email, subject, text: message });
};

module.exports = sendEmail;
