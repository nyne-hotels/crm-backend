import { describe, expect, it } from 'vitest';
import { mergeFields, putBody, refusal, removal, subscriberHash, type PushCandidate } from './mailchimp-push-rules.js';

const guest = (over: Partial<PushCandidate> = {}): PushCandidate => ({
  email: 'ana@example.com',
  wanted: true,
  optedOut: false,
  contactId: 1,
  firstName: 'Ana',
  lastName: 'De Silva',
  birthdayMonth: null,
  birthdayDay: null,
  fieldsHash: 'h',
  known: false,
  onList: null,
  action: null,
  ...over,
});

describe('pushing the email list to Mailchimp', () => {
  it('uses Mailchimp’s member id: the MD5 of the lower-case address', () => {
    expect(subscriberHash(' Hello ')).toBe('5d41402abc4b2a76b9719d911017c592'); // md5('hello')
  });

  it('sends names and a birthday as MM/DD, and leaves out what the CRM hasn’t got', () => {
    expect(mergeFields(guest({ birthdayMonth: 3, birthdayDay: 7 }))).toEqual({ FNAME: 'Ana', LNAME: 'De Silva', BIRTHDAY: '03/07' });
    expect(mergeFields(guest({ firstName: '  ', lastName: null }))).toEqual({});
    expect(mergeFields(guest({ birthdayMonth: 3, birthdayDay: null }))).toEqual({ FNAME: 'Ana', LNAME: 'De Silva' });
  });

  it('subscribes new members, but never changes the status of someone Mailchimp already has', () => {
    const body = putBody(guest());
    expect(body).toMatchObject({ email_address: 'ana@example.com', status_if_new: 'subscribed' });
    expect(body).not.toHaveProperty('status');
    // they unsubscribed in Mailchimp themselves: stays unsubscribed
    expect(putBody(guest({ known: true, onList: true, action: 'subscribed' }))).not.toHaveProperty('status');
    expect(putBody(guest({ known: true, onList: false, action: 'checked' }))).not.toHaveProperty('status');
  });

  it('subscribes again someone the CRM itself took off, now they’re back on the list', () => {
    expect(putBody(guest({ known: true, onList: false, action: 'unsubscribed' }))).toMatchObject({ status: 'subscribed' });
    expect(putBody(guest({ known: true, onList: false, action: 'archived' }))).toMatchObject({ status: 'subscribed' });
  });

  it('unsubscribes those who opted out, and archives those off the list for another reason', () => {
    expect(removal('subscribed', true)).toBe('unsubscribe');
    expect(removal('subscribed', false)).toBe('archive');
    expect(removal('pending', false)).toBe('archive');
    expect(removal('transactional', true)).toBe('unsubscribe');
  });

  it('leaves alone someone Mailchimp no longer emails', () => {
    for (const status of ['unsubscribed', 'cleaned', 'archived']) {
      expect(removal(status, true)).toBeNull();
      expect(removal(status, false)).toBeNull();
    }
  });

  it('keeps Mailchimp’s reason for refusing someone', () => {
    expect(refusal('Invalid Resource', 'x@y.com looks fake or invalid, please enter a real email address.')).toBe(
      'Invalid Resource: x@y.com looks fake or invalid, please enter a real email address.',
    );
    expect(refusal('', '')).toBe('Mailchimp refused it');
  });
});
