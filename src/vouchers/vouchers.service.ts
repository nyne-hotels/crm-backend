import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { alias, type AnyPgColumn, type PgColumn } from 'drizzle-orm/pg-core';
import { createdInfo, creator, joinCreator, joinUpdater, lastUpdated, updater } from '../common/audit.js';
import { likePattern } from '../common/sql.js';
import { InjectDb, type Database } from '../db/drizzle.module.js';
import { actingStaffId } from '../db/request-context.js';
import { campaigns, contacts, leads, notes, staffUsers, voucherEmails, vouchers } from '../db/schema/index.js';
import { withActingStaff, type Transaction } from '../db/with-staff.js';
import { insertGuest } from '../guests/guests.service.js';
import { hotelToday } from '../stays/stay-rules.js';
import { VoucherMailer } from './voucher-mailer.js';
import { renderVoucherPdf } from './voucher-pdf.js';
import {
  canMoveVoucher,
  codeFromSearch,
  formatAmount,
  printedAmount,
  missingMessage,
  missingToIssue,
  newVoucherCode,
  PAYMENT_LABELS,
  type VoucherStatus,
} from './voucher-rules.js';
import {
  VOUCHER_PAGE_SIZE,
  type CancelVoucher,
  type CreateVoucher,
  type EmailVoucher,
  type ListVouchers,
  type NewPerson,
  type RedeemVoucher,
  type UpdateVoucher,
} from './vouchers.schemas.js';

const purchaser = alias(contacts, 'purchaser');
const recipient = alias(contacts, 'recipient');
const issuer = alias(staffUsers, 'issuer');
const redeemer = alias(staffUsers, 'redeemer');
const canceller = alias(staffUsers, 'canceller');

const longDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const dayLong = (d: string) => longDate.format(new Date(`${d}T00:00:00Z`)); // '31 December 2027'
const dayShort = (d: string) => shortDate.format(new Date(`${d}T00:00:00Z`)); // '31 Dec 2027'

// what missing() looks at
interface MissingInput {
  recipient: VoucherPerson | null;
  purchaser: VoucherPerson | null;
  amount: number | null;
  validUntil: string | null;
  paymentMethod: (typeof vouchers.$inferSelect)['paymentMethod'];
  paymentReference: string | null;
}

export interface VoucherPerson {
  id: number;
  firstName: string | null;
  lastName: string | null;
  email: string | null; // primary
  emailStatus: string | null; // 'bounced' … of the primary email
  phone: string | null;
  address: string | null;
  deleted: boolean;
}

// The person as JSON: name, primary email and phone, and postal address.
// the columns these use, so they work on any alias of contacts or staff_users
type PersonColumns = Record<'id' | 'firstName' | 'lastName' | 'address' | 'deletedAt', AnyPgColumn>;
type StaffColumns = Record<'id' | 'firstName' | 'lastName', AnyPgColumn>;

const person = (c: PersonColumns) => sql<VoucherPerson | null>`case when ${c.id} is null then null else json_build_object(
    'id', ${c.id}, 'firstName', ${c.firstName}, 'lastName', ${c.lastName}, 'address', ${c.address},
    'deleted', ${c.deletedAt} is not null,
    'email', (select m.value from contact_methods m where m.contact_id = ${c.id} and m.kind = 'email' and m.is_primary and m.deleted_at is null),
    'emailStatus', (select m.status from contact_methods m where m.contact_id = ${c.id} and m.kind = 'email' and m.is_primary and m.deleted_at is null),
    'phone', (select m.value from contact_methods m where m.contact_id = ${c.id} and m.kind = 'phone' and m.is_primary and m.deleted_at is null)
  ) end`;
const nameOf = (c: PersonColumns) => sql<string | null>`nullif(concat_ws(' ', ${c.firstName}, ${c.lastName}), '')`;
const staffName = (s: StaffColumns) =>
  sql<string | null>`case when ${s.id} is null then null else concat_ws(' ', ${s.firstName}, ${s.lastName}) end`;
const fullName = (p: Pick<VoucherPerson, 'firstName' | 'lastName'> | null) =>
  p ? [p.firstName, p.lastName].filter(Boolean).join(' ') : '';
// numeric comes back from Postgres as a string
const asNumber = (column: PgColumn) => sql<number | null>`${column}::float8`;

// ---------------------------------------------------------------------
// Vouchers → the list, and each voucher's page. A voucher campaign's form
// starts a draft (CampaignFormService.submitVoucher()); staff can start one
// on any lead too, or add one by hand with no lead. A draft is filled in,
// then issued: that gives it its code, and from then on what's printed is
// fixed. Issuing, emailing, redeeming and cancelling each add a note to the
// lead (or, with no lead, to the purchaser), for its timeline.
// ---------------------------------------------------------------------
@Injectable()
export class VouchersService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly mailer: VoucherMailer,
  ) {}

  // ---------- the list ----------
  async list(query: ListVouchers) {
    const conditions: SQL[] = [isNull(vouchers.deletedAt)];
    const status: Record<typeof query.show, VoucherStatus | null> = {
      to_issue: 'draft',
      issued: 'issued',
      redeemed: 'redeemed',
      cancelled: 'cancelled',
      all: null,
    };
    if (status[query.show]) conditions.push(eq(vouchers.status, status[query.show]!));
    if (query.q) conditions.push(this.search(query.q));
    const where = and(...conditions);
    // drafts: oldest first, as a queue; otherwise the newest first
    const order =
      query.show === 'to_issue' ? [asc(vouchers.createdAt), asc(vouchers.id)] : [desc(vouchers.createdAt), desc(vouchers.id)];

    const [rows, [{ total }], counts] = await Promise.all([
      this.db
        .select({
          id: vouchers.id,
          status: vouchers.status,
          code: vouchers.code,
          amount: asNumber(vouchers.amount),
          intendedValue: asNumber(vouchers.intendedValue),
          currency: vouchers.currency,
          validUntil: vouchers.validUntil,
          issuedAt: vouchers.issuedAt,
          redeemedOn: vouchers.redeemedOn,
          createdAt: vouchers.createdAt,
          leadId: vouchers.leadId,
          campaign: sql<{ id: number; name: string } | null>`case when ${campaigns.id} is null then null
            else json_build_object('id', ${campaigns.id}, 'name', ${campaigns.name}) end`,
          purchaser: { id: purchaser.id, name: nameOf(purchaser) },
          recipient: sql<{ id: number; name: string | null } | null>`case when ${recipient.id} is null then null
            else json_build_object('id', ${recipient.id}, 'name', ${nameOf(recipient)}) end`,
        })
        .from(vouchers)
        .innerJoin(purchaser, eq(purchaser.id, vouchers.purchaserContactId))
        .leftJoin(recipient, eq(recipient.id, vouchers.recipientContactId))
        .leftJoin(campaigns, eq(campaigns.id, vouchers.campaignId))
        .where(where)
        .orderBy(...order)
        .limit(VOUCHER_PAGE_SIZE)
        .offset((query.page - 1) * VOUCHER_PAGE_SIZE),
      this.db
        .select({ total: count() })
        .from(vouchers)
        .innerJoin(purchaser, eq(purchaser.id, vouchers.purchaserContactId))
        .leftJoin(recipient, eq(recipient.id, vouchers.recipientContactId))
        .where(where),
      // for the tabs, whatever the search
      this.db
        .select({ status: vouchers.status, n: count() })
        .from(vouchers)
        .where(isNull(vouchers.deletedAt))
        .groupBy(vouchers.status),
    ]);
    const byStatus = Object.fromEntries(counts.map((c) => [c.status, c.n])) as Partial<Record<VoucherStatus, number>>;
    return {
      rows,
      total,
      page: query.page,
      pageSize: VOUCHER_PAGE_SIZE,
      today: hotelToday(),
      counts: {
        to_issue: byStatus.draft ?? 0,
        issued: byStatus.issued ?? 0,
        redeemed: byStatus.redeemed ?? 0,
        cancelled: byStatus.cancelled ?? 0,
        all: counts.reduce((sum, c) => sum + c.n, 0),
      },
    };
  }

  // A code however it's typed, or part of a code, a name, an email or a phone
  // of the purchaser or the recipient.
  private search(q: string): SQL {
    const code = codeFromSearch(q);
    const pattern = likePattern(q.trim());
    const digits = q.replace(/\D/g, '');
    const methodMatch = (c: PersonColumns) => sql`exists (select 1 from contact_methods m
      where m.contact_id = ${c.id} and m.deleted_at is null
      and (m.value ilike ${pattern} ${digits.length >= 6 ? sql`or regexp_replace(m.value, '[^0-9]', '', 'g') like ${`%${digits}%`}` : sql``}))`;
    return or(
      ...(code ? [eq(vouchers.code, code)] : []),
      sql`${vouchers.code} ilike ${pattern}`,
      sql`concat_ws(' ', ${purchaser.firstName}, ${purchaser.lastName}) ilike ${pattern}`,
      sql`concat_ws(' ', ${recipient.firstName}, ${recipient.lastName}) ilike ${pattern}`,
      methodMatch(purchaser),
      sql`(${recipient.id} is not null and ${methodMatch(recipient)})`,
    )!;
  }

  // ---------- one voucher ----------
  async get(id: number) {
    const [row] = await this.db
      .select({
        id: vouchers.id,
        status: vouchers.status,
        code: vouchers.code,
        leadId: vouchers.leadId,
        lead: sql<{ id: number; status: string } | null>`(select json_build_object('id', l.id, 'status', l.status)
          from ${leads} l where l.id = ${vouchers.leadId} and l.deleted_at is null)`,
        campaign: sql<{ id: number; name: string } | null>`case when ${campaigns.id} is null then null
          else json_build_object('id', ${campaigns.id}, 'name', ${campaigns.name}) end`,
        purchaser: person(purchaser),
        recipient: person(recipient),
        giftFor: vouchers.giftFor,
        occasion: vouchers.occasion,
        intendedValue: asNumber(vouchers.intendedValue),
        amount: asNumber(vouchers.amount),
        currency: vouchers.currency,
        validUntil: vouchers.validUntil,
        message: vouchers.message,
        paymentMethod: vouchers.paymentMethod,
        paymentReference: vouchers.paymentReference,
        issuedAt: vouchers.issuedAt,
        issuedBy: staffName(issuer),
        redeemedOn: vouchers.redeemedOn,
        redeemedPlace: vouchers.redeemedPlace,
        redeemedNote: vouchers.redeemedNote,
        redeemedBy: staffName(redeemer),
        cancelledAt: vouchers.cancelledAt,
        cancelledBy: staffName(canceller),
        cancelReason: vouchers.cancelReason,
        emails: sql<{ role: 'purchaser' | 'recipient'; email: string; at: string; by: string | null }[]>`coalesce((
          select json_agg(json_build_object('role', e.role, 'email', e.email, 'at', e.created_at,
            'by', (select concat_ws(' ', s.first_name, s.last_name) from ${staffUsers} s where s.id = e.created_by))
            order by e.created_at desc, e.id desc)
          from ${voucherEmails} e where e.voucher_id = ${vouchers.id}), '[]'::json)`,
        created: createdInfo(vouchers),
        lastUpdated: lastUpdated(vouchers),
      })
      .from(vouchers)
      .innerJoin(purchaser, eq(purchaser.id, vouchers.purchaserContactId))
      .leftJoin(recipient, eq(recipient.id, vouchers.recipientContactId))
      .leftJoin(campaigns, eq(campaigns.id, vouchers.campaignId))
      .leftJoin(issuer, eq(issuer.id, vouchers.issuedBy))
      .leftJoin(redeemer, eq(redeemer.id, vouchers.redeemedBy))
      .leftJoin(canceller, eq(canceller.id, vouchers.cancelledBy))
      .leftJoin(creator, joinCreator(vouchers))
      .leftJoin(updater, joinUpdater(vouchers))
      .where(and(eq(vouchers.id, id), isNull(vouchers.deletedAt)));
    if (!row) throw new NotFoundException('Voucher not found');
    const today = hotelToday();
    return {
      ...row,
      today,
      expired: row.status === 'issued' && !!row.validUntil && row.validUntil < today,
      // what Generate still needs, for a draft
      missing: row.status === 'draft' ? this.missing(row, today) : [],
      emailReady: this.mailer.isConfigured,
    };
  }

  private missing(v: MissingInput, today: string) {
    const missing = missingToIssue(
      {
        recipientContactId: v.recipient?.id ?? null,
        amount: v.amount == null ? null : String(v.amount),
        validUntil: v.validUntil,
        paymentMethod: v.paymentMethod,
        paymentReference: v.paymentReference,
      },
      today,
    );
    if (v.recipient && !fullName(v.recipient)) missing.push("the recipient's name (on their profile)");
    if (!fullName(v.purchaser)) missing.push("the purchaser's name (on their profile)");
    if (v.recipient?.deleted) missing.push('a recipient who isn’t deleted');
    if (v.purchaser?.deleted) missing.push('a purchaser who isn’t deleted');
    return missing;
  }

  // The lead's vouchers, newest first, for the lead's page.
  async forLead(leadId: number) {
    return this.db
      .select({
        id: vouchers.id,
        status: vouchers.status,
        code: vouchers.code,
        amount: asNumber(vouchers.amount),
        currency: vouchers.currency,
        validUntil: vouchers.validUntil,
        recipientName: nameOf(recipient),
      })
      .from(vouchers)
      .leftJoin(recipient, eq(recipient.id, vouchers.recipientContactId))
      .where(and(eq(vouchers.leadId, leadId), isNull(vouchers.deletedAt)))
      .orderBy(desc(vouchers.createdAt), desc(vouchers.id));
  }

  // ---------- a new draft ----------
  async create(input: CreateVoucher) {
    if (input.leadId) return this.createForLead(input.leadId);
    // by hand: no lead or campaign, just the purchaser
    const id = await withActingStaff(this.db, async (tx) => {
      const purchaserContactId = input.newPurchaser
        ? await insertPerson(tx, input.newPurchaser)
        : input.purchaserContactId!;
      await assertContact(tx, purchaserContactId);
      const [row] = await tx.insert(vouchers).values({ purchaserContactId }).returning({ id: vouchers.id });
      return row.id;
    });
    return this.get(id);
  }

  // On a lead: the lead's person is the purchaser; the lead's campaign comes with it.
  private async createForLead(leadId: number) {
    const id = await withActingStaff(this.db, async (tx) => {
      const [lead] = await tx
        .select({ id: leads.id, contactId: leads.contactId, campaignId: leads.campaignId })
        .from(leads)
        .innerJoin(contacts, eq(contacts.id, leads.contactId))
        .where(and(eq(leads.id, leadId), isNull(leads.deletedAt), isNull(contacts.deletedAt)));
      if (!lead) throw new NotFoundException('Lead not found');
      const [row] = await tx
        .insert(vouchers)
        .values({ leadId: lead.id, campaignId: lead.campaignId, purchaserContactId: lead.contactId })
        .returning({ id: vouchers.id });
      return row.id;
    });
    return this.get(id);
  }

  // ---------- filling in the draft ----------
  async update(id: number, input: UpdateVoucher) {
    const current = await this.get(id);
    if (current.status !== 'draft') {
      throw new ConflictException('An issued voucher can’t be changed. Cancel it and start a new one instead.');
    }
    const { newRecipient, amount, ...rest } = input;
    const changes: Partial<typeof vouchers.$inferInsert> = Object.fromEntries(
      Object.entries(rest).filter(([, v]) => v !== undefined),
    );
    if (amount !== undefined) changes.amount = amount === null ? null : amount.toFixed(2);
    if (!Object.keys(changes).length && !newRecipient) return current;
    await withActingStaff(this.db, async (tx) => {
      if (newRecipient) changes.recipientContactId = await insertPerson(tx, newRecipient);
      for (const contactId of [changes.purchaserContactId, changes.recipientContactId]) {
        if (contactId) await assertContact(tx, contactId);
      }
      await tx.update(vouchers).set(changes).where(eq(vouchers.id, id));
    });
    return this.get(id);
  }

  // ---------- Generate: the code, and it's issued ----------
  async issue(id: number) {
    const current = await this.get(id);
    if (current.status === 'cancelled') throw new ConflictException('This voucher is cancelled: start a new one instead');
    if (current.status !== 'draft') throw new ConflictException('This voucher has already been issued');
    if (current.missing.length) throw new BadRequestException(missingMessage(current.missing));

    // A clash with an existing code is next to impossible (one in billions),
    // but the unique index would refuse it: try another.
    for (let attempt = 1; ; attempt++) {
      const code = newVoucherCode();
      try {
        await withActingStaff(this.db, async (tx) => {
          const [done] = await tx
            .update(vouchers)
            .set({ status: 'issued', code, issuedAt: new Date(), issuedBy: actingStaffId() })
            .where(and(eq(vouchers.id, id), eq(vouchers.status, 'draft')))
            .returning({ id: vouchers.id });
          if (!done) throw new ConflictException('This voucher has already been issued');
          const payment = `${PAYMENT_LABELS[current.paymentMethod!]}, ref. ${current.paymentReference}`;
          await this.leadNote(
            tx,
            current,
            `Gift voucher ${code} issued: ${formatAmount(current.amount!, current.currency)} for ${fullName(current.recipient)}, ` +
              `valid until ${dayShort(current.validUntil!)}. Paid by ${payment}.`,
          );
        });
        break;
      } catch (err) {
        if (attempt < 5 && isUniqueViolation(err, 'vouchers_code_uq')) continue;
        throw err;
      }
    }
    return this.get(id);
  }

  // ---------- after it's issued ----------
  async redeem(id: number, input: RedeemVoucher) {
    const current = await this.move(id, 'redeemed');
    if (input.redeemedOn > hotelToday()) throw new BadRequestException('The day it was used can’t be in the future');
    if (current.issuedAt && input.redeemedOn < hotelToday(new Date(current.issuedAt))) {
      throw new BadRequestException('The day it was used can’t be before it was issued');
    }
    await withActingStaff(this.db, async (tx) => {
      await tx
        .update(vouchers)
        .set({
          status: 'redeemed',
          redeemedOn: input.redeemedOn,
          redeemedPlace: input.place,
          redeemedNote: input.note,
          redeemedBy: actingStaffId(),
        })
        .where(and(eq(vouchers.id, id), eq(vouchers.status, 'issued')));
      await this.leadNote(
        tx,
        current,
        `Gift voucher ${current.code} redeemed at ${input.place} on ${dayShort(input.redeemedOn)}.` +
          (input.note ? `\n${input.note}` : ''),
      );
    });
    return this.get(id);
  }

  // A redemption recorded by mistake.
  async undoRedeem(id: number) {
    const current = await this.move(id, 'issued');
    await withActingStaff(this.db, async (tx) => {
      await tx
        .update(vouchers)
        .set({ status: 'issued', redeemedOn: null, redeemedPlace: null, redeemedNote: null, redeemedBy: null })
        .where(and(eq(vouchers.id, id), eq(vouchers.status, 'redeemed')));
      await this.leadNote(tx, current, `Redemption of gift voucher ${current.code} undone: it can be used again.`);
    });
    return this.get(id);
  }

  async cancel(id: number, input: CancelVoucher) {
    const current = await this.move(id, 'cancelled');
    await withActingStaff(this.db, async (tx) => {
      await tx
        .update(vouchers)
        .set({ status: 'cancelled', cancelledAt: new Date(), cancelledBy: actingStaffId(), cancelReason: input.reason })
        .where(and(eq(vouchers.id, id), inArray(vouchers.status, ['draft', 'issued'])));
      await this.leadNote(
        tx,
        current,
        `${current.code ? `Gift voucher ${current.code}` : 'Draft gift voucher'} cancelled: ${input.reason}`,
      );
    });
    return this.get(id);
  }

  private async move(id: number, to: VoucherStatus) {
    const current = await this.get(id);
    if (!canMoveVoucher(current.status, to)) {
      const why: Record<VoucherStatus, string> = {
        draft: 'This voucher hasn’t been issued yet',
        issued: 'This voucher hasn’t been redeemed',
        redeemed: 'This voucher has already been redeemed',
        cancelled: 'This voucher is cancelled',
      };
      throw new ConflictException(why[current.status]);
    }
    return current;
  }

  // ---------- the PDF ----------
  // A draft gives a preview, marked so, with the details it has so far.
  async pdf(id: number) {
    const v = await this.get(id);
    const bytes = await renderVoucherPdf({
      recipientName: fullName(v.recipient) || 'The recipient',
      purchaserName: fullName(v.purchaser) || 'The purchaser',
      message: v.message,
      amount: v.amount != null ? printedAmount(v.amount, v.currency) : `— ${v.currency}`,
      code: v.code ?? 'NYNE-XXXX-XXXX',
      validUntil: v.validUntil ? dayLong(v.validUntil) : '—',
      watermark: { draft: 'PREVIEW', issued: undefined, redeemed: 'REDEEMED', cancelled: 'CANCELLED' }[v.status],
    });
    return { bytes, fileName: `Nyne gift voucher ${v.code ?? `draft ${v.id}`}.pdf`, voucher: v };
  }

  // ---------- email it ----------
  async email(id: number, input: EmailVoucher) {
    const { bytes, fileName, voucher: v } = await this.pdf(id);
    if (v.status !== 'issued') {
      throw new ConflictException(
        v.status === 'draft' ? 'Generate the voucher before emailing it' : `A ${v.status} voucher can’t be emailed`,
      );
    }
    const people = { purchaser: v.purchaser!, recipient: v.recipient! };
    for (const role of input.to) {
      if (!people[role].email) {
        throw new BadRequestException(`${fullName(people[role]) || `The ${role}`} has no email: add one on their profile first`);
      }
    }
    const sent: { role: 'purchaser' | 'recipient'; email: string }[] = [];
    let problem: unknown = null;
    for (const role of input.to) {
      const to = people[role];
      try {
        const resendId = await this.mailer.send({
          role,
          to: to.email!,
          toFirstName: to.firstName,
          purchaserName: fullName(v.purchaser),
          recipientName: fullName(v.recipient),
          message: v.message,
          code: v.code!,
          amount: formatAmount(v.amount!, v.currency),
          validUntil: dayLong(v.validUntil!),
          pdf: bytes,
          fileName,
        });
        await withActingStaff(this.db, (tx) =>
          tx.insert(voucherEmails).values({ voucherId: id, role, email: to.email!, resendId }),
        );
        sent.push({ role, email: to.email! });
      } catch (err) {
        problem = err;
        break;
      }
    }
    if (sent.length) {
      await withActingStaff(this.db, (tx) =>
        this.leadNote(
          tx,
          v,
          `Gift voucher ${v.code} emailed to ${sent.map((s) => `the ${s.role} (${s.email})`).join(' and ')}.`,
        ),
      );
    }
    if (problem) throw problem; // the ones before it went, and are logged
    return this.get(id);
  }

  // A note on the voucher's lead, so its timeline tells the story; a voucher
  // added by hand has no lead, so the note goes on the purchaser.
  private async leadNote(tx: Transaction, v: { leadId: number | null; purchaser: VoucherPerson | null }, body: string) {
    if (!v.purchaser) return;
    await tx.insert(notes).values({ leadId: v.leadId, contactId: v.purchaser.id, body });
  }
}

// A purchaser or recipient added on the voucher pages becomes a contact of
// type lead. A phone without a picked country is read as Sri Lankan.
function insertPerson(tx: Transaction, person: NewPerson) {
  return insertGuest(
    tx,
    {
      firstName: person.firstName,
      lastName: person.lastName ?? null,
      contactType: 'lead',
      countryCode: null,
      address: person.address ?? null,
      email: person.email ? { value: person.email, isShared: false } : null,
      phone: person.phone ? { value: person.phone.value, country: person.phone.country ?? 'LK', isShared: false } : null,
    },
    { via: 'crm' },
  );
}

async function assertContact(tx: Transaction, contactId: number) {
  const [row] = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.id, contactId), isNull(contacts.deletedAt)));
  if (!row) throw new BadRequestException('Choose a contact who isn’t deleted');
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  const pg = e?.cause ?? e;
  return pg?.code === '23505' && pg?.constraint === constraint;
}
