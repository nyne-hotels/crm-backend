import { sql } from 'drizzle-orm';
import { bigint, char, check, date, index, numeric, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { notDeleted, oneOf } from './_helpers.js';
import { auditColumns, createdColumns, id, staffRef } from './core.js';
import { contacts } from './contacts.js';
import { campaigns } from './marketing.js';
import { leads } from './sales.js';

// =====================================================================
// 29. VOUCHERS – Nyne cash vouchers (gift vouchers), redeemable against any
//     bill at Nyne Hotels or Table by Nyne.
//     A voucher campaign's form (campaigns/, form_kind 'voucher') starts a
//     draft with the purchaser and what they told the form (gift_for,
//     occasion, intended_value). Staff phone the purchaser, add the recipient,
//     amount, expiry and payment, then issue it: that gives it its code
//     (NYNE-XXXX-XXXX), and from then on it's fixed: the PDF is drawn from it.
//     An issued voucher is later redeemed or cancelled.
//     merge_contacts() moves the purchaser and recipient (migration 0028).
// =====================================================================
export const VOUCHER_STATUSES = ['draft', 'issued', 'redeemed', 'cancelled'] as const;
export const VOUCHER_PAYMENT_METHODS = ['bank_transfer', 'card', 'cash', 'online', 'other'] as const;
// the form's "Who is the gift for?" and "What's the occasion?"
export const GIFT_FOR = ['partner', 'family', 'friend', 'colleague', 'client', 'myself', 'other'] as const;
export const GIFT_OCCASIONS = [
  'birthday',
  'anniversary',
  'wedding',
  'festive',
  'thank_you',
  'congratulations',
  'just_because',
  'other',
] as const;

export const vouchers = pgTable(
  'vouchers',
  {
    id: id(),
    // the lead it came from (a voucher campaign's form, or one staff added)
    leadId: bigint('lead_id', { mode: 'number' }).references(() => leads.id),
    campaignId: bigint('campaign_id', { mode: 'number' }).references(() => campaigns.id),
    purchaserContactId: bigint('purchaser_contact_id', { mode: 'number' })
      .notNull()
      .references(() => contacts.id),
    recipientContactId: bigint('recipient_contact_id', { mode: 'number' }).references(() => contacts.id),
    // what the purchaser told the form; the amount staff agree may differ
    giftFor: text('gift_for', { enum: GIFT_FOR }),
    occasion: text('occasion', { enum: GIFT_OCCASIONS }),
    intendedValue: numeric('intended_value', { precision: 12, scale: 2 }),
    // printed on the voucher
    amount: numeric('amount', { precision: 12, scale: 2 }),
    currency: char('currency', { length: 3 }).notNull().default('LKR'),
    validUntil: date('valid_until'),
    message: text('message'), // a personal message from the purchaser
    paymentMethod: text('payment_method', { enum: VOUCHER_PAYMENT_METHODS }),
    paymentReference: text('payment_reference'),
    status: text('status', { enum: VOUCHER_STATUSES }).notNull().default('draft'),
    code: text('code'), // given when issued
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    issuedBy: staffRef('issued_by'),
    // redeemed: the day it was used, where, and who recorded it
    redeemedOn: date('redeemed_on'),
    redeemedPlace: text('redeemed_place'), // a hotel's name, or Table by Nyne
    redeemedNote: text('redeemed_note'), // e.g. the bill number
    redeemedBy: staffRef('redeemed_by'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: staffRef('cancelled_by'),
    cancelReason: text('cancel_reason'),
    ...auditColumns(),
  },
  (t) => [
    check('vouchers_status_check', oneOf(t.status, VOUCHER_STATUSES)),
    check('vouchers_payment_method_check', oneOf(t.paymentMethod, VOUCHER_PAYMENT_METHODS)),
    check('vouchers_gift_for_check', oneOf(t.giftFor, GIFT_FOR)),
    check('vouchers_occasion_check', oneOf(t.occasion, GIFT_OCCASIONS)),
    check('vouchers_amount_check', sql`${t.amount} IS NULL OR ${t.amount} > 0`),
    check('vouchers_code_check', sql`${t.code} ~ '^NYNE-[A-Z0-9]{4}-[A-Z0-9]{4}$'`),
    // once issued, everything printed on it is there (a draft can be cancelled before that)
    check(
      'vouchers_issued_check',
      sql`${t.status} NOT IN ('issued', 'redeemed') OR (${t.code} IS NOT NULL AND ${t.amount} IS NOT NULL AND ${t.validUntil} IS NOT NULL
        AND ${t.recipientContactId} IS NOT NULL AND ${t.paymentMethod} IS NOT NULL AND ${t.issuedAt} IS NOT NULL)`,
    ),
    check('vouchers_draft_check', sql`${t.status} <> 'draft' OR ${t.code} IS NULL`),
    check('vouchers_redeemed_check', sql`${t.status} <> 'redeemed' OR ${t.redeemedOn} IS NOT NULL`),
    check('vouchers_cancelled_check', sql`${t.status} <> 'cancelled' OR ${t.cancelReason} IS NOT NULL`),
    uniqueIndex('vouchers_code_uq').on(t.code),
    index('vouchers_status_idx').on(t.status, t.createdAt).where(notDeleted(t.deletedAt)),
    index('vouchers_lead_idx').on(t.leadId),
    index('vouchers_purchaser_idx').on(t.purchaserContactId),
    index('vouchers_recipient_idx').on(t.recipientContactId),
  ],
);

// Each time a voucher's PDF is emailed: to whom, and Resend's id for it.
export const VOUCHER_EMAIL_ROLES = ['purchaser', 'recipient'] as const;

export const voucherEmails = pgTable(
  'voucher_emails',
  {
    id: id(),
    voucherId: bigint('voucher_id', { mode: 'number' })
      .notNull()
      .references(() => vouchers.id, { onDelete: 'cascade' }),
    role: text('role', { enum: VOUCHER_EMAIL_ROLES }).notNull(),
    email: text('email').notNull(),
    resendId: text('resend_id'),
    ...createdColumns(),
  },
  (t) => [
    check('voucher_emails_role_check', oneOf(t.role, VOUCHER_EMAIL_ROLES)),
    index('voucher_emails_voucher_idx').on(t.voucherId),
  ],
);
