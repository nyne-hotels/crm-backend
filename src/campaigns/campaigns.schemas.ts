import { z } from 'zod';
import { CAMPAIGN_FORM_KINDS, GIFT_FOR, GIFT_OCCASIONS } from '../db/schema/index.js';
import { emailValue } from '../guests/guests.schemas.js';
import { RESERVED_SLUGS, SLUG_LENGTH } from './campaign-rules.js';

const trimmed = z.string().trim();
const name = trimmed.min(1, 'Enter a name').max(80);
const id = z.number().int().positive();
const notificationEmails = z
  .array(z.email('Enter a valid notification email').trim().toLowerCase())
  .max(50, 'Use 50 notification emails or fewer')
  .transform((emails) => [...new Set(emails)]);

// ---------- in the CRM ----------
// The slug is made from the name; renaming keeps it, so sent links still work.
// formKind: the enquiry form, or the gift voucher form (see CampaignFormService).
const formKind = z.enum(CAMPAIGN_FORM_KINDS);
export const createCampaignSchema = z.object({ name, ownerId: id, formKind: formKind.default('enquiry') });
export type CreateCampaign = z.infer<typeof createCampaignSchema>;

// the form's address, /<slug>, when someone types it in
const slug = trimmed
  .toLowerCase()
  .min(1, 'Enter the link')
  .max(SLUG_LENGTH, `Keep the link to ${SLUG_LENGTH} characters or fewer`)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use only letters, numbers and single dashes, e.g. halloween-2026')
  .refine((s) => !RESERVED_SLUGS.includes(s), 'That link is used by a page of the campaign site: choose another');

// a Mailchimp campaign id, e.g. 'd610b94234'
export const mailchimpId = trimmed.toLowerCase().regex(/^[a-z0-9]{1,20}$/, 'Choose a Mailchimp email');

// rename, change the link (links already sent then stop working), hand the
// leads to someone else, link its Mailchimp email (null unlinks), or close /
// reopen with isActive
export const updateCampaignSchema = z
  .object({ name, slug, ownerId: id, isActive: z.boolean(), mailchimpCampaignId: mailchimpId.nullable(), notificationEmails, formKind })
  .partial();
export type UpdateCampaign = z.infer<typeof updateCampaignSchema>;

// the report page's Refresh button: ?fresh=1
export const reportQuerySchema = z.object({ fresh: z.enum(['1']).optional() });
export type ReportQuery = z.infer<typeof reportQuerySchema>;

// the report's people list
export const PEOPLE_SHOW = ['all', 'opened', 'clicked', 'not_opened', 'unsubscribed', 'bounced', 'added', 'booked'] as const;
export const peopleQuerySchema = z.object({
  show: z.enum(PEOPLE_SHOW).default('all'),
  q: trimmed.max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
});
export type PeopleQuery = z.infer<typeof peopleQuerySchema>;

// ---------- the public form ----------
export const campaignSlugSchema = trimmed.toLowerCase().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Campaign not found').max(80);

// What a guest sends from campaigns/. The phone needs its country code: the
// form doesn't ask for a country. `website` is a field people never see;
// bots that fill every field fill it in (see CampaignFormService.submit()).
// `turnstileToken` is from the Cloudflare bot check (see turnstile.ts).
export const campaignResponseSchema = z.object({
  firstName: trimmed.min(1, 'Enter your first name').max(100),
  lastName: trimmed.max(100).transform((v) => v || null).nullish(),
  email: emailValue,
  phone: trimmed.max(40).transform((v) => v || null).nullish(),
  comments: trimmed.max(2000, 'Keep your comments under 2,000 characters').transform((v) => v || null).nullish(),
  optIn: z.boolean().default(false),
  website: z.string().max(200).optional(),
  turnstileToken: z.string().max(2048).optional(),
});
export type CampaignResponse = z.infer<typeof campaignResponseSchema>;

// What a guest sends from a voucher campaign's form (the "Nyne Cash Vouchers"
// page): a full name, a phone with its country code, and optionally an email,
// who the gift is for, the occasion and roughly how much, and the same
// marketing email opt-in as the enquiry form (which needs the email).
export const voucherResponseSchema = z
  .object({
    fullName: trimmed.min(1, 'Enter your full name').max(200),
    phone: trimmed.min(1, 'Enter your contact number').max(40),
    email: z
      .string()
      .trim()
      .transform((v) => v || null)
      .pipe(emailValue.nullable())
      .nullish(),
    giftFor: z.enum(GIFT_FOR).nullish(),
    occasion: z.enum(GIFT_OCCASIONS).nullish(),
    intendedValue: z
      .number('Enter the amount in numbers')
      .int('Enter a whole amount in LKR')
      .min(1, 'Enter an amount above zero')
      .max(100_000_000, 'Enter a smaller amount')
      .nullish(),
    optIn: z.boolean().default(false),
    website: z.string().max(200).optional(),
    turnstileToken: z.string().max(2048).optional(),
  })
  .refine((v) => !v.optIn || v.email, {
    path: ['email'],
    message: 'Enter your email to get our offers by email',
  });
export type VoucherResponse = z.infer<typeof voucherResponseSchema>;
