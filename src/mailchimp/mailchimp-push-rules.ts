import { createHash } from 'node:crypto';

// ---------------------------------------------------------------------
// The CRM's email list (marketing_email_list), kept in step in the
// Mailchimp audience (MailchimpPushService). Pure, so they're tested alone.
//
//   On the list          → subscribed in Mailchimp, with first name, last
//                          name and birthday. Someone Mailchimp has as
//                          unsubscribed or cleaned stays that way: only they
//                          can subscribe again (their details still update).
//   Opted out in the CRM → unsubscribed in Mailchimp (do not contact opts
//                          out too). Not added if Mailchimp doesn't have them.
//   Off the list for any other reason (deleted, email changed or bounced,
//   consent back to unknown) → archived in Mailchimp, if the CRM had put
//   them there. Archiving keeps their history and doesn't count as an
//   unsubscribe, so it doesn't come back to the CRM as one.
//   In Mailchimp but not in the CRM → left alone.
// ---------------------------------------------------------------------
const MINUTE = 60_000;
export const PUSH_TICK_MS = 5 * MINUTE; // how often the scheduler looks for changes
export const RETRY_AFTER_MS = 7 * 24 * 60 * MINUTE; // a member Mailchimp refused is tried again after a week
export const PUSH_AT_ONCE = 4; // requests at once: Mailchimp allows 10 per account, and reports and the sync share them
// The daily check skips unsubscribes the push made itself, from a little before it made them.
export const OWN_UNSUBSCRIBE_SLACK_MS = 60 * MINUTE;

// Mailchimp's statuses that still get marketing email, or could be sent it
export const RECEIVING = ['subscribed', 'pending', 'transactional'];

// One address as the push sees it: the CRM's list, what was last pushed, and opt-outs.
export interface PushCandidate {
  email: string; // lower case
  wanted: boolean; // on the CRM's email list now
  optedOut: boolean; // a guest with this personal email is opted out of email
  contactId: number | null; // the guest on the list (the oldest, if two share the address)
  firstName: string | null;
  lastName: string | null;
  birthdayMonth: number | null;
  birthdayDay: number | null;
  fieldsHash: string | null; // of the values above, worked out by the query
  known: boolean; // pushed or checked before
  onList: boolean | null;
  action: string | null; // the CRM's last action in Mailchimp
}

// Mailchimp's id for a member: the MD5 of the lower-case address
export const subscriberHash = (email: string) => createHash('md5').update(email.trim().toLowerCase()).digest('hex');

const text = (v: string | null) => (v?.trim() ? v.trim().slice(0, 255) : null);
const two = (n: number) => String(n).padStart(2, '0');

// The merge fields sent. Empty ones are left out, so a name Mailchimp has
// (from an earlier import) is never wiped by a blank in the CRM.
export function mergeFields(c: Pick<PushCandidate, 'firstName' | 'lastName' | 'birthdayMonth' | 'birthdayDay'>) {
  const fields: Record<string, string> = {};
  const first = text(c.firstName);
  const last = text(c.lastName);
  if (first) fields.FNAME = first;
  if (last) fields.LNAME = last;
  if (c.birthdayMonth && c.birthdayDay) fields.BIRTHDAY = `${two(c.birthdayMonth)}/${two(c.birthdayDay)}`; // MM/DD
  return fields;
}

// The PUT that adds or updates a member. New members are subscribed. Members
// Mailchimp already has keep their status, except those the CRM itself
// unsubscribed or archived, who are subscribed again now they're back on the list.
export function putBody(c: PushCandidate) {
  const ownRemoval = c.action === 'unsubscribed' || c.action === 'archived';
  return {
    email_address: c.email,
    status_if_new: 'subscribed',
    ...(ownRemoval ? { status: 'subscribed' } : {}),
    merge_fields: mergeFields(c),
  };
}

// What to do with someone off the list, given Mailchimp's status for them.
export function removal(mailchimpStatus: string, optedOut: boolean): 'unsubscribe' | 'archive' | null {
  if (!RECEIVING.includes(mailchimpStatus)) return null; // unsubscribed, cleaned or archived already
  return optedOut ? 'unsubscribe' : 'archive';
}

// Mailchimp's refusal, short enough to show: "Invalid Resource: … looks fake or invalid …"
export function refusal(title: string, detail: string): string {
  const said = [title, detail].map((s) => s.trim()).filter(Boolean);
  return (said.join(': ') || 'Mailchimp refused it').slice(0, 500);
}
