import { describe, expect, it } from 'vitest';
import { compose, termsUrlFor, type VoucherEmail } from './voucher-mailer.js';

const email: VoucherEmail = {
  role: 'purchaser',
  to: 'dilan@example.com',
  toFirstName: 'Dilan',
  purchaserName: 'Dilan Jayawardena',
  recipientName: 'Anushka Wijesinghe',
  message: 'Happy <anniversary>',
  code: 'NYNE-AB2C-D3EF',
  amount: 'LKR 25,000',
  validUntil: '31 December 2027',
  pdf: new Uint8Array(),
  fileName: 'x.pdf',
};

const TERMS = 'https://offers.example.com/voucher-terms';

describe('compose', () => {
  it('thanks the purchaser, without their own message', () => {
    const { subject, text } = compose(email, TERMS);
    expect(subject).toBe('Your Nyne Hotels gift voucher for Anushka Wijesinghe');
    expect(text).toContain('Dear Dilan,');
    expect(text).toContain('Voucher code: NYNE-AB2C-D3EF');
    expect(text).not.toContain('Happy');
  });

  it('gives the recipient the message, escaped in the HTML', () => {
    const { subject, text, html } = compose({ ...email, role: 'recipient', toFirstName: null }, TERMS);
    expect(subject).toBe('A gift for you from Dilan Jayawardena');
    expect(text).toContain('Hello,');
    expect(text).toContain('“Happy <anniversary>”');
    expect(html).toContain('Happy &lt;anniversary&gt;');
    expect(html).not.toContain('<anniversary>');
  });

  it('links to the terms and conditions', () => {
    const { text, html } = compose(email, TERMS);
    expect(text).toContain(`Terms and conditions apply: ${TERMS}`);
    expect(html).toContain(`href="${TERMS}"`);
    expect(html).toContain('src="cid:nyne-logo"');
  });
});

describe('termsUrlFor', () => {
  it('is /voucher-terms on the first campaign site address', () => {
    expect(termsUrlFor('https://offers.example.com/, https://other.example.com')).toBe(TERMS);
    expect(termsUrlFor(undefined)).toBe('http://localhost:5174/voucher-terms');
  });
});
