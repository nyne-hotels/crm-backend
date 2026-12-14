import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql, type SQL } from 'drizzle-orm';
import { InjectDb, type Database } from '../db/drizzle.module.js';
import { mailchimpAudienceSyncs, mailchimpPushes } from '../db/schema/index.js';
import { isQuietHour } from '../campaigns/mailchimp-sync-rules.js';
import { MailchimpClient, MailchimpError } from './mailchimp.client.js';
import {
  PUSH_AT_ONCE,
  PUSH_TICK_MS,
  putBody,
  refusal,
  removal,
  RETRY_AFTER_MS,
  subscriberHash,
  type PushCandidate,
} from './mailchimp-push-rules.js';

type Audience = { id: string; name: string };

// What a push run did, for the log and Sync now
export interface PushOutcome {
  subscribed: number; // added, or subscribed again
  updated: number; // details changed
  unsubscribed: number;
  archived: number;
  checked: number; // nothing to do in Mailchimp (not there, or already off)
  failed: number; // Mailchimp refused the member
}

// ---------------------------------------------------------------------
// Keeps the Mailchimp audience in step with the CRM's email list, so it no
// longer has to be exported and imported by hand. The rules are in
// mailchimp-push-rules.ts. Every 5 minutes (not at night) one query finds
// what changed since the last push: guests new to the list or whose name or
// birthday changed, and guests who left it. Only those are sent to Mailchimp,
// one member at a time; each answer is saved as it comes, so a run cut short
// carries on from there next time. The first run sends the whole list.
//
// Off unless MAILCHIMP_PUSH=on, so a development copy of the CRM never writes
// to the real audience. MAILCHIMP_AUDIENCE_ID picks the audience if the
// account has more than one.
// ---------------------------------------------------------------------
@Injectable()
export class MailchimpPushService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MailchimpPushService.name);
  readonly enabled: boolean;
  private readonly audienceId: string | undefined;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<PushOutcome> | null = null;
  // a failure before the audience is known (no row to keep it on)
  private failure: { problem: string; at: Date } | null = null;

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly mailchimp: MailchimpClient,
    config: ConfigService,
  ) {
    this.enabled = mailchimp.configured && config.get<string>('MAILCHIMP_PUSH')?.trim().toLowerCase() === 'on';
    this.audienceId = config.get<string>('MAILCHIMP_AUDIENCE_ID')?.trim() || undefined;
    if (mailchimp.configured && !this.enabled) this.logger.log('MAILCHIMP_PUSH is not on: the email list isn’t pushed to Mailchimp');
  }

  onModuleInit() {
    if (!this.enabled) return;
    this.timer = setInterval(() => void this.tick(), PUSH_TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  get isRunning() {
    return this.running !== null;
  }

  async tick(now = new Date()) {
    if (this.running || isQuietHour(now)) return;
    await this.push().catch(() => undefined); // logged and kept for the page
  }

  // One run; Sync now waits for one already going rather than starting another.
  push(): Promise<PushOutcome> {
    if (!this.running) this.running = this.run().finally(() => (this.running = null));
    return this.running;
  }

  private async run(): Promise<PushOutcome> {
    const outcome: PushOutcome = { subscribed: 0, updated: 0, unsubscribed: 0, archived: 0, checked: 0, failed: 0 };
    let audience: Audience | undefined;
    try {
      audience = await this.audience();
      const todo = await this.candidates(audience.id);
      // a few at a time; the first connection problem (key, busy, down) stops the run
      let next = 0;
      let stop: unknown;
      const worker = async () => {
        while (!stop && next < todo.length) {
          const c = todo[next++];
          try {
            const done = c.wanted ? await this.subscribe(audience!.id, c) : await this.remove(audience!.id, c);
            outcome[done]++;
          } catch (err) {
            stop ??= err;
          }
        }
      };
      await Promise.all(Array.from({ length: PUSH_AT_ONCE }, worker));
      if (stop) throw stop;

      const values = { listName: audience.name, pushedAt: new Date(), pushError: null, pushErrorAt: null };
      await this.db
        .insert(mailchimpAudienceSyncs)
        .values({ listId: audience.id, ...values })
        .onConflictDoUpdate({ target: mailchimpAudienceSyncs.listId, set: values });
      this.failure = null;
      const changed = todo.length - outcome.checked;
      if (changed) this.logger.log(`Pushed the email list to Mailchimp: ${JSON.stringify(outcome)}`);
      return outcome;
    } catch (err) {
      const problem = err instanceof MailchimpError ? err.problem : 'push_failed';
      if (!(err instanceof MailchimpError)) this.logger.error('Mailchimp push failed', err instanceof Error ? err.stack : err);
      if (audience) {
        const values = { listName: audience.name, pushError: problem, pushErrorAt: new Date() };
        await this.db
          .insert(mailchimpAudienceSyncs)
          .values({ listId: audience.id, ...values })
          .onConflictDoUpdate({ target: mailchimpAudienceSyncs.listId, set: values })
          .catch(() => undefined);
      } else this.failure = { problem, at: new Date() };
      throw err;
    }
  }

  // The audience to push to: MAILCHIMP_AUDIENCE_ID, or the account's only one.
  async audience(): Promise<Audience> {
    const { lists } = await this.mailchimp.get<{ lists: Audience[] }>('/lists', { fields: 'lists.id,lists.name', count: 100 });
    const list = this.audienceId ? lists.find((l) => l.id === this.audienceId) : lists.length === 1 ? lists[0] : undefined;
    if (!list) throw new MailchimpError(this.audienceId ? 'mailchimp_not_found' : 'mailchimp_audience_unclear');
    return list;
  }

  // Every address with something to do. Normally none: only what changed since the last run.
  async candidates(listId: string, countOnly = false): Promise<PushCandidate[]> {
    const retry = new Date(Date.now() - RETRY_AFTER_MS);
    const select: SQL = countOnly
      ? sql`select count(*)::int as n`
      : sql`select e.email, d.email is not null as wanted, o.email is not null as opted_out,
                   d.contact_id, d.first_name, d.last_name, d.month, d.day, d.fields_hash,
                   p.email is not null as known, p.on_list, p.action`;
    const { rows } = await this.db.execute<Record<string, unknown>>(sql`
      with desired as (
        -- the email list, one guest per address (the oldest, as everywhere)
        select distinct on (lower(ml.email)) lower(ml.email) as email, ml.id as contact_id,
               ml.first_name, ml.last_name, b.month, b.day,
               md5(concat(coalesce(ml.first_name, ''), '|', coalesce(ml.last_name, ''), '|',
                          coalesce(b.month::text, ''), '/', coalesce(b.day::text, ''))) as fields_hash
          from marketing_email_list ml
          left join lateral (
            select d.month, d.day from special_dates d
             where d.contact_id = ml.id and d.deleted_at is null and d.occasion = 'birthday'
             order by d.id limit 1
          ) b on true
         order by lower(ml.email), ml.id
      ), opted_out as (
        -- personal addresses of guests opted out of email (do not contact included)
        select distinct lower(m.value) as email
          from contact_methods m
          join contacts c on c.id = m.contact_id and c.deleted_at is null
          join consents k on k.contact_id = c.id and k.channel = 'email' and k.status = 'opted_out' and k.deleted_at is null
         where m.kind = 'email' and not m.is_shared and m.deleted_at is null
      ), pushed as (
        select * from ${mailchimpPushes} where list_id = ${listId}
      ), e as (
        select email from desired union select email from pushed union select email from opted_out
      )
      ${select}
        from e
        left join desired d on d.email = e.email
        left join pushed p on p.email = e.email
        left join opted_out o on o.email = e.email
       where
         -- on the list: new to Mailchimp, back on the list, details changed, or refused a week ago
         (d.email is not null and (p.email is null or not p.on_list or p.fields_hash is distinct from d.fields_hash
                                   or (p.error is not null and p.error_at < ${retry})))
         -- off the list since the last push, or a removal refused a week ago
         or (d.email is null and p.email is not null and (p.on_list or (p.error is not null and p.error_at < ${retry})))
         -- opted out, and never looked for in Mailchimp
         or (d.email is null and p.email is null and o.email is not null)
       ${countOnly ? sql`` : sql`order by e.email`}`);
    if (countOnly) return rows as never;
    return rows.map((r) => ({
      email: r.email as string,
      wanted: r.wanted as boolean,
      optedOut: r.opted_out as boolean,
      contactId: r.contact_id == null ? null : Number(r.contact_id),
      firstName: (r.first_name as string | null) ?? null,
      lastName: (r.last_name as string | null) ?? null,
      birthdayMonth: r.month == null ? null : Number(r.month),
      birthdayDay: r.day == null ? null : Number(r.day),
      fieldsHash: (r.fields_hash as string | null) ?? null,
      known: r.known as boolean,
      onList: (r.on_list as boolean | null) ?? null,
      action: (r.action as string | null) ?? null,
    }));
  }

  // How many addresses are waiting to be pushed (for the page).
  async waiting(listId: string): Promise<number> {
    const [row] = (await this.candidates(listId, true)) as unknown as { n: number }[];
    return row?.n ?? 0;
  }

  // On the list: add or update them in Mailchimp.
  private async subscribe(listId: string, c: PushCandidate): Promise<keyof PushOutcome> {
    const res = await this.mailchimp.send<{ status: string }>(
      'PUT',
      `/lists/${encodeURIComponent(listId)}/members/${subscriberHash(c.email)}?skip_merge_validation=true`,
      putBody(c),
    );
    const base = { contactId: c.contactId, onList: true, fieldsHash: c.fieldsHash, pushedAt: new Date() };
    if (!res.ok) {
      await this.save(listId, c.email, { ...base, error: refusal(res.title, res.detail), errorAt: new Date() });
      return 'failed';
    }
    const action = c.known && c.onList ? 'updated' : 'subscribed';
    await this.save(listId, c.email, { ...base, action, mailchimpStatus: res.body.status, error: null, errorAt: null });
    return action;
  }

  // Off the list: unsubscribe (opted out) or archive (any other reason) in
  // Mailchimp, if they still get email there.
  private async remove(listId: string, c: PushCandidate): Promise<keyof PushOutcome> {
    const path = `/lists/${encodeURIComponent(listId)}/members/${subscriberHash(c.email)}`;
    const base = { onList: false, pushedAt: new Date() };
    const found = await this.mailchimp.send<{ status: string }>('GET', `${path}?fields=status`);
    if (!found.ok) {
      if (found.status === 404) {
        await this.save(listId, c.email, { ...base, action: 'checked', mailchimpStatus: 'absent', error: null, errorAt: null });
        return 'checked';
      }
      await this.save(listId, c.email, { ...base, error: refusal(found.title, found.detail), errorAt: new Date() });
      return 'failed';
    }
    const todo = removal(found.body.status, c.optedOut);
    if (!todo) {
      await this.save(listId, c.email, { ...base, action: 'checked', mailchimpStatus: found.body.status, error: null, errorAt: null });
      return 'checked';
    }
    const res =
      todo === 'unsubscribe'
        ? await this.mailchimp.send('PATCH', path, { status: 'unsubscribed' })
        : await this.mailchimp.send('DELETE', path); // DELETE archives; it doesn't delete for good
    if (!res.ok) {
      await this.save(listId, c.email, { ...base, error: refusal(res.title, res.detail), errorAt: new Date() });
      return 'failed';
    }
    const action = todo === 'unsubscribe' ? 'unsubscribed' : 'archived';
    await this.save(listId, c.email, { ...base, action, mailchimpStatus: action, error: null, errorAt: null });
    return action;
  }

  private async save(listId: string, email: string, values: Partial<typeof mailchimpPushes.$inferInsert> & { onList: boolean }) {
    await this.db
      .insert(mailchimpPushes)
      .values({ listId, email, ...values })
      .onConflictDoUpdate({ target: [mailchimpPushes.listId, mailchimpPushes.email], set: values });
  }

  // ---------- for Marketing → Email list ----------
  async status() {
    const empty = { audience: null, lastPushedAt: null, lastError: null, waiting: null, totals: null, failures: [] };
    const base = { enabled: this.enabled, configured: this.mailchimp.configured, running: this.isRunning };
    if (!this.enabled) return { ...base, ...empty };
    // the audience, as the push or the daily check last saw it (Nyne has one)
    const states = await this.db.select().from(mailchimpAudienceSyncs);
    const state = (this.audienceId ? states.find((s) => s.listId === this.audienceId) : undefined) ?? states.find((s) => s.pushedAt || s.pushError) ?? states[0];
    const failure = this.failure ?? (state?.pushError ? { problem: state.pushError, at: state.pushErrorAt! } : null);
    const lastError = failure && (!state?.pushedAt || failure.at > state.pushedAt) ? failure.problem : null;
    if (!state) return { ...base, ...empty, lastError };
    const listId = state.listId;
    const [totals] = (
      await this.db.execute<Record<string, number>>(sql`
        select count(*) filter (where on_list and error is null and mailchimp_status = 'subscribed')::int as subscribed,
               count(*) filter (where on_list and error is null and mailchimp_status in ('unsubscribed', 'cleaned'))::int as off_in_mailchimp,
               count(*) filter (where error is not null)::int as failed,
               count(*) filter (where not on_list and action = 'unsubscribed')::int as unsubscribed,
               count(*) filter (where not on_list and action = 'archived')::int as archived
          from ${mailchimpPushes} where list_id = ${listId}`)
    ).rows;
    const failures = (
      await this.db.execute<{ email: string; contact_id: string | null; first_name: string | null; last_name: string | null; error: string; error_at: Date }>(sql`
        select p.email, p.contact_id, c.first_name, c.last_name, p.error, p.error_at
          from ${mailchimpPushes} p left join contacts c on c.id = p.contact_id
         where p.list_id = ${listId} and p.error is not null
         order by p.error_at desc limit 50`)
    ).rows;
    return {
      ...base,
      audience: { id: listId, name: state.listName },
      lastPushedAt: state.pushedAt,
      lastError,
      waiting: this.isRunning ? null : await this.waiting(listId),
      totals: {
        subscribed: totals.subscribed,
        offInMailchimp: totals.off_in_mailchimp,
        failed: totals.failed,
        unsubscribed: totals.unsubscribed,
        archived: totals.archived,
      },
      failures: failures.map((f) => ({
        email: f.email,
        contactId: f.contact_id == null ? null : Number(f.contact_id),
        firstName: f.first_name,
        lastName: f.last_name,
        error: f.error,
        at: f.error_at,
      })),
    };
  }
}
