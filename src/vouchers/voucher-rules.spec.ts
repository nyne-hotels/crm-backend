import { describe, expect, it } from 'vitest';
import {
  canMoveVoucher,
  CODE_ALPHABET,
  codeFromSearch,
  formatAmount,
  missingMessage,
  missingToIssue,
  newVoucherCode,
  voucherFormNote,
} from './voucher-rules.js';

describe('newVoucherCode', () => {
  it('makes NYNE-XXXX-XXXX from the alphabet', () => {
    for (let i = 0; i < 200; i++) {
      const code = newVoucherCode();
      expect(code).toMatch(/^NYNE-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      for (const c of code.slice(5).replace('-', '')) expect(CODE_ALPHABET).toContain(c);
    }
  });

  it('has no look-alike characters', () => {
    for (const c of '01OIL') expect(CODE_ALPHABET).not.toContain(c);
  });

  it('uses the random source it is given', () => {
    expect(newVoucherCode(() => 0)).toBe('NYNE-AAAA-AAAA');
  });
});

describe('codeFromSearch', () => {
  it('reads a code however it is typed', () => {
    expect(codeFromSearch('NYNE-AB2C-D3EF')).toBe('NYNE-AB2C-D3EF');
    expect(codeFromSearch('nyne ab2c d3ef')).toBe('NYNE-AB2C-D3EF');
    expect(codeFromSearch('ab2cd3ef')).toBe('NYNE-AB2C-D3EF');
  });

  it('is null for a name or a part of a code', () => {
    expect(codeFromSearch('Perera')).toBeNull();
    expect(codeFromSearch('AB2C')).toBeNull();
  });
});

describe('formatAmount', () => {
  it('groups thousands and drops zero cents', () => {
    expect(formatAmount('25000.00')).toBe('LKR 25,000');
    expect(formatAmount(10000)).toBe('LKR 10,000');
    expect(formatAmount('25000.5')).toBe('LKR 25,000.50');
  });
});

describe('missingToIssue', () => {
  const ready = {
    recipientContactId: 4,
    amount: '25000',
    validUntil: '2027-12-31',
    paymentMethod: 'card' as const,
    paymentReference: 'TX-1',
  };

  it('is empty when everything is there', () => {
    expect(missingToIssue(ready, '2026-12-07')).toEqual([]);
  });

  it('lists what is missing', () => {
    expect(
      missingToIssue(
        { recipientContactId: null, amount: null, validUntil: null, paymentMethod: null, paymentReference: ' ' },
        '2026-12-07',
      ),
    ).toEqual(['the recipient', 'the amount', 'the expiry date', 'how it was paid', 'the payment reference']);
  });

  it('wants an expiry after today', () => {
    expect(missingToIssue({ ...ready, validUntil: '2026-12-07' }, '2026-12-07')).toEqual(['an expiry date after today']);
  });

  it('says it in words', () => {
    expect(missingMessage(['the recipient'])).toBe('Add the recipient first');
    expect(missingMessage(['the recipient', 'the amount', 'how it was paid'])).toBe(
      'Add the recipient, the amount and how it was paid first',
    );
  });
});

describe('canMoveVoucher', () => {
  it('issues, redeems and cancels in order', () => {
    expect(canMoveVoucher('draft', 'issued')).toBe(true);
    expect(canMoveVoucher('issued', 'redeemed')).toBe(true);
    expect(canMoveVoucher('redeemed', 'issued')).toBe(true); // undo
    expect(canMoveVoucher('draft', 'redeemed')).toBe(false);
    expect(canMoveVoucher('cancelled', 'issued')).toBe(false);
  });
});

describe('voucherFormNote', () => {
  it('keeps what they typed', () => {
    expect(
      voucherFormNote({
        campaignName: 'Nyne Cash Vouchers',
        again: false,
        matchedBy: 'new',
        fullName: 'Jane Perera',
        phone: '+94 77 123 4567',
        email: null,
        giftFor: 'partner',
        occasion: null,
        intendedValue: 25000,
      }),
    ).toBe(
      [
        'Sent the gift voucher form for Nyne Cash Vouchers.',
        'Name: Jane Perera',
        'Phone: +94 77 123 4567',
        'Gift for: Partner or spouse',
        'Occasion: Not said',
        'Intended value: LKR 25,000',
      ].join('\n'),
    );
  });
});
