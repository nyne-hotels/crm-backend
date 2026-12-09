import { randomInt } from 'node:crypto';
import type { GIFT_FOR, GIFT_OCCASIONS, VOUCHER_PAYMENT_METHODS, VOUCHER_STATUSES } from '../db/schema/index.js';
import { optInLine, type OptInOutcome } from '../campaigns/campaign-rules.js';

export type VoucherStatus = (typeof VOUCHER_STATUSES)[number];
export type GiftFor = (typeof GIFT_FOR)[number];
export type GiftOccasion = (typeof GIFT_OCCASIONS)[number];
export type PaymentMethod = (typeof VOUCHER_PAYMENT_METHODS)[number];

// ---------------------------------------------------------------------
// Codes: NYNE-XXXX-XXXX. Eight random characters with no look-alikes
// (no 0/O, 1/I/L), so a code read out over the phone or typed from a
// printed voucher is hard to get wrong: 31^8 ≈ 850 billion codes.
// ---------------------------------------------------------------------
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function newVoucherCode(pick: (max: number) => number = randomInt): string {
  let chars = '';
  for (let i = 0; i < 8; i++) chars += CODE_ALPHABET[pick(CODE_ALPHABET.length)];
  return `NYNE-${chars.slice(0, 4)}-${chars.slice(4)}`;
}

// What staff type into the search box, as a code if it looks like one:
// "nyne ab2c d3ef", "AB2CD3EF" and "NYNE-AB2C-D3EF" all find NYNE-AB2C-D3EF.
export function codeFromSearch(q: string): string | null {
  let chars = q.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (chars.startsWith('NYNE') && chars.length === 12) chars = chars.slice(4);
  if (!/^[A-Z0-9]{8}$/.test(chars)) return null;
  return `NYNE-${chars.slice(0, 4)}-${chars.slice(4)}`;
}

// ---------------------------------------------------------------------
// Labels, as the form shows them and the CRM and PDF repeat them.
// ---------------------------------------------------------------------
export const GIFT_FOR_LABELS: Record<GiftFor, string> = {
  partner: 'Partner or spouse',
  family: 'Family member',
  friend: 'Friend',
  colleague: 'Colleague',
  client: 'Client or business contact',
  myself: 'Myself',
  other: 'Someone else',
};

export const OCCASION_LABELS: Record<GiftOccasion, string> = {
  birthday: 'Birthday',
  anniversary: 'Anniversary',
  wedding: 'Wedding or honeymoon',
  festive: 'Festive season',
  thank_you: 'Thank you',
  congratulations: 'Congratulations',
  just_because: 'Just because',
  other: 'Another occasion',
};

export const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  bank_transfer: 'Bank transfer',
  card: 'Card',
  cash: 'Cash',
  online: 'Online payment',
  other: 'Other',
};

// 'LKR 25,000' (cents only when there are some: 'LKR 25,000.50')
export function formatAmount(amount: string | number, currency = 'LKR'): string {
  return `${currency} ${amountDigits(amount)}`;
}

// As the voucher prints it: '25,000 LKR'.
export function printedAmount(amount: string | number, currency = 'LKR'): string {
  return `${amountDigits(amount)} ${currency}`;
}

function amountDigits(amount: string | number): string {
  const value = Number(amount);
  const cents = Math.round(value * 100) % 100 !== 0;
  return value.toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 });
}

// ---------------------------------------------------------------------
// Issuing: what the voucher still needs before Generate is allowed.
// The expiry has to be after today: a voucher that's already expired, or
// expires the day it's given, is a mistake.
// ---------------------------------------------------------------------
export interface IssueCheck {
  recipientContactId: number | null;
  amount: string | null;
  validUntil: string | null; // 'YYYY-MM-DD'
  paymentMethod: PaymentMethod | null;
  paymentReference: string | null;
}

export function missingToIssue(v: IssueCheck, today: string): string[] {
  const missing: string[] = [];
  if (!v.recipientContactId) missing.push('the recipient');
  if (!v.amount || Number(v.amount) <= 0) missing.push('the amount');
  if (!v.validUntil) missing.push('the expiry date');
  else if (v.validUntil <= today) missing.push('an expiry date after today');
  if (!v.paymentMethod) missing.push('how it was paid');
  if (!v.paymentReference?.trim()) missing.push('the payment reference');
  return missing;
}

// "Add the recipient, the amount and how it was paid first"
export function missingMessage(missing: string[]): string {
  const list = missing.length > 1 ? `${missing.slice(0, -1).join(', ')} and ${missing.at(-1)}` : missing[0];
  return `Add ${list} first`;
}

// Which moves a voucher can make. A redemption recorded by mistake can be
// undone; a cancelled voucher stays cancelled (issue a new one instead).
const MOVES: Record<VoucherStatus, VoucherStatus[]> = {
  draft: ['issued', 'cancelled'],
  issued: ['redeemed', 'cancelled'],
  redeemed: ['issued'],
  cancelled: [],
};

export const canMoveVoucher = (from: VoucherStatus, to: VoucherStatus) => MOVES[from].includes(to);

// ---------------------------------------------------------------------
// The note on the lead when the voucher form is sent (the form never
// changes a person already in the CRM, so what they typed is kept here).
// ---------------------------------------------------------------------
export interface VoucherFormNote {
  campaignName: string;
  again: boolean;
  matchedBy: 'new' | 'email' | 'phone';
  fullName: string;
  phone: string;
  email: string | null;
  giftFor: GiftFor | null;
  occasion: GiftOccasion | null;
  intendedValue: number | null;
  optIn: OptInOutcome;
  optedOutOn: string | null; // '12 Mar 2026', when optIn is 'opted_out'
}

export function voucherFormNote(n: VoucherFormNote): string {
  return [
    `${n.again ? 'Sent the gift voucher form again' : 'Sent the gift voucher form'} for ${n.campaignName}.`,
    `Name: ${n.fullName}`,
    `Phone: ${n.phone}`,
    ...(n.email ? [`Email: ${n.email}`] : []),
    `Gift for: ${n.giftFor ? GIFT_FOR_LABELS[n.giftFor] : 'Not said'}`,
    `Occasion: ${n.occasion ? OCCASION_LABELS[n.occasion] : 'Not said'}`,
    `Intended value: ${n.intendedValue ? formatAmount(n.intendedValue) : 'Not said'}`,
    ...(n.matchedBy === 'phone' && n.email ? ['Matched by phone: this email isn’t on their record.'] : []),
    ...(n.matchedBy === 'email' ? ['Matched by email.'] : []),
    optInLine(n.optIn, n.optedOutOn),
  ].join('\n');
}
