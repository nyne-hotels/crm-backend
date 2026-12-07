import { z } from 'zod';
import { GIFT_FOR, GIFT_OCCASIONS, VOUCHER_EMAIL_ROLES, VOUCHER_PAYMENT_METHODS } from '../db/schema/index.js';
import { emailValue } from '../guests/guests.schemas.js';

const trimmed = z.string().trim();
const optionalText = (max: number, message: string) =>
  trimmed
    .max(max, message)
    .transform((v) => v || null)
    .nullish();
const id = z.number().int().positive();
const day = z.iso.date('Enter a date');

// ---------- the list ----------
// "To issue" = drafts. Search finds a code (however it's typed), a name, an email or a phone.
export const VOUCHER_SHOW = ['to_issue', 'issued', 'redeemed', 'cancelled', 'all'] as const;
export const VOUCHER_PAGE_SIZE = 50;
export const listVouchersSchema = z.object({
  show: z.enum(VOUCHER_SHOW).default('all'),
  q: trimmed.max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
});
export type ListVouchers = z.infer<typeof listVouchersSchema>;

// A person added from the voucher pages: a recipient, or the purchaser of a
// voucher added by hand. A voucher may be posted, so an address is enough on
// its own; an email or a phone does too.
const newPersonSchema = z
  .object({
    firstName: trimmed.min(1, 'Enter their first name').max(100),
    lastName: optionalText(100, 'Keep the last name to 100 characters or fewer'),
    email: emailValue.nullish(),
    phone: z
      .object({
        value: trimmed.min(1, 'Enter a phone number').max(40),
        country: trimmed.toUpperCase().regex(/^[A-Z]{2}$/).nullish(), // the picked country code
      })
      .nullish(),
    address: optionalText(500, 'Keep the address to 500 characters or fewer'),
  })
  .refine((v) => v.email || v.phone || v.address, {
    path: ['email'],
    message: 'Enter an email, a phone or a postal address',
  });
export type NewPerson = z.infer<typeof newPersonSchema>;

// ---------- a new draft ----------
// On a lead (its person is the purchaser), or added by hand with no lead or
// campaign: for someone who phones or walks in. The purchaser is picked
// (purchaserContactId) or added (newPurchaser, who becomes a contact).
export const createVoucherSchema = z
  .object({ leadId: id, purchaserContactId: id, newPurchaser: newPersonSchema })
  .partial()
  .refine((v) => [v.leadId, v.purchaserContactId, v.newPurchaser].filter(Boolean).length === 1, {
    path: ['purchaserContactId'],
    message: 'Choose who is buying the voucher',
  });
export type CreateVoucher = z.infer<typeof createVoucherSchema>;

// ---------- the draft's details ----------
// The recipient is picked (recipientContactId) or added on the same form
// (newRecipient, who becomes a contact of type lead). Only a draft can be
// changed: an issued voucher is fixed, since it's been printed or sent.
export const updateVoucherSchema = z
  .object({
    purchaserContactId: id,
    recipientContactId: id.nullable(),
    newRecipient: newPersonSchema,
    giftFor: z.enum(GIFT_FOR).nullable(),
    occasion: z.enum(GIFT_OCCASIONS).nullable(),
    amount: z
      .number('Enter the amount')
      .positive('Enter an amount above zero')
      .max(100_000_000, 'Enter a smaller amount')
      .multipleOf(0.01, 'Use at most 2 decimal places')
      .nullable(),
    validUntil: day.nullable(),
    message: optionalText(300, 'Keep the message to 300 characters or fewer'),
    paymentMethod: z.enum(VOUCHER_PAYMENT_METHODS).nullable(),
    paymentReference: optionalText(120, 'Keep the reference to 120 characters or fewer'),
  })
  .partial()
  .refine((v) => !(v.recipientContactId && v.newRecipient), {
    path: ['recipientContactId'],
    message: 'Choose a recipient or add a new one, not both',
  });
export type UpdateVoucher = z.infer<typeof updateVoucherSchema>;

// ---------- after it's issued ----------
export const redeemVoucherSchema = z.object({
  redeemedOn: day,
  place: trimmed.min(1, 'Choose where it was used').max(100),
  note: optionalText(500, 'Keep the note to 500 characters or fewer'),
});
export type RedeemVoucher = z.infer<typeof redeemVoucherSchema>;

export const cancelVoucherSchema = z.object({
  reason: trimmed.min(1, 'Say why it is cancelled').max(500, 'Keep the reason to 500 characters or fewer'),
});
export type CancelVoucher = z.infer<typeof cancelVoucherSchema>;

// Email the PDF to the purchaser, the recipient, or both.
export const emailVoucherSchema = z.object({
  to: z
    .array(z.enum(VOUCHER_EMAIL_ROLES))
    .min(1, 'Choose who to email')
    .transform((roles) => [...new Set(roles)]),
});
export type EmailVoucher = z.infer<typeof emailVoucherSchema>;
