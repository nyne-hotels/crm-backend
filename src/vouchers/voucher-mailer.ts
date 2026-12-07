import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import { VOUCHER_TERMS } from './voucher-pdf.js';

export interface VoucherEmail {
  role: 'purchaser' | 'recipient';
  to: string;
  toFirstName: string | null; // "Dear Jane"; with none, "Hello"
  purchaserName: string;
  recipientName: string;
  message: string | null;
  code: string;
  amount: string; // 'LKR 25,000'
  validUntil: string; // '31 December 2027'
  pdf: Uint8Array;
  fileName: string;
}

const escapeHtml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

// ---------------------------------------------------------------------
// Emails a voucher's PDF to the purchaser or the recipient, through Resend
// (as the campaign lead notifications do). It comes from Nyne Hotels, not
// the CRM: RESEND_FROM_EMAIL with VOUCHER_FROM_NAME ('Nyne Hotels'), and
// replies go to VOUCHER_REPLY_TO when it's set. Unlike the notifications, a
// failure is reported to staff: they're waiting to know it went.
// ---------------------------------------------------------------------
@Injectable()
export class VoucherMailer {
  private readonly logger = new Logger(VoucherMailer.name);
  private readonly resend: Resend | null;
  private readonly from: string;
  private readonly replyTo: string | undefined;

  constructor(config: ConfigService) {
    const apiKey = config.get<string>('RESEND_API_KEY')?.trim();
    const fromEmail = config.get<string>('RESEND_FROM_EMAIL')?.trim();
    const fromName = config.get<string>('VOUCHER_FROM_NAME')?.trim() || 'Nyne Hotels';
    this.resend = apiKey && fromEmail ? new Resend(apiKey) : null;
    this.from = fromEmail ? `${fromName} <${fromEmail}>` : '';
    this.replyTo = config.get<string>('VOUCHER_REPLY_TO')?.trim() || undefined;
  }

  get isConfigured() {
    return !!this.resend;
  }

  // Resend's id for the email
  async send(email: VoucherEmail): Promise<string | null> {
    if (!this.resend) {
      throw new ServiceUnavailableException(
        "Email isn't set up on the server: RESEND_API_KEY and RESEND_FROM_EMAIL are needed. Download the PDF and send it yourself for now.",
      );
    }
    const { subject, text, html } = compose(email);
    try {
      const { data, error } = await this.resend.emails.send({
        from: this.from,
        to: [email.to],
        replyTo: this.replyTo,
        subject,
        text,
        html,
        attachments: [{ filename: email.fileName, content: Buffer.from(email.pdf) }],
        tags: [{ name: 'category', value: 'gift_voucher' }],
      });
      if (error) throw new Error(error.message);
      return data?.id ?? null;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.error(`Voucher ${email.code} to ${email.role} not sent: ${reason}`);
      throw new ServiceUnavailableException(`The email to ${email.to} wasn't sent: ${reason}`);
    }
  }
}

// The words of the email, for the purchaser or the recipient.
export function compose(e: VoucherEmail) {
  const greeting = e.toFirstName ? `Dear ${e.toFirstName},` : 'Hello,';
  const forPurchaser = e.role === 'purchaser';
  const subject = forPurchaser
    ? `Your Nyne Hotels gift voucher for ${e.recipientName}`
    : `A gift for you from ${e.purchaserName}`;
  const intro = forPurchaser
    ? [
        `Thank you for choosing a gift from Nyne Hotels. Your voucher for ${e.recipientName} is attached, ready to print or pass on.`,
      ]
    : [`${e.purchaserName} has sent you a gift from Nyne Hotels. Your voucher is attached, ready to print or keep on your phone.`];
  const message = !forPurchaser && e.message ? e.message : null;
  const details: [string, string][] = [
    ['Voucher code', e.code],
    ['Value', e.amount],
    ['Valid until', e.validUntil],
  ];
  const outro = 'It can be redeemed against any bill at Nyne Hotels or Table by Nyne. ' + VOUCHER_TERMS;

  const text = [
    greeting,
    '',
    ...intro,
    ...(message ? ['', `“${message}”`] : []),
    '',
    ...details.map(([label, value]) => `${label}: ${value}`),
    '',
    outro,
    '',
    'Warm regards,',
    'Nyne Hotels',
    'https://nynehotels.com',
  ].join('\n');

  const row = ([label, value]: [string, string]) =>
    `<tr><td style="padding:6px 18px 6px 0;color:#8a7a5c;font:12px Georgia,serif;letter-spacing:.08em;text-transform:uppercase">${escapeHtml(label)}</td><td style="padding:6px 0;font:17px Georgia,serif;color:#23312b">${escapeHtml(value)}</td></tr>`;
  const html = `<!doctype html><html><body style="margin:0;background:#f4efe4;color:#23312b"><div style="max-width:600px;margin:0 auto;padding:36px 18px"><div style="background:#fbf7ee;border:1px solid #d9c6a0;padding:36px 34px;font:16px/1.6 Georgia,serif"><p style="margin:0 0 6px;color:#a88a52;font-size:12px;letter-spacing:.24em;text-transform:uppercase;text-align:center">Nyne Hotels</p><h1 style="margin:0 0 26px;font:italic 30px Georgia,serif;text-align:center;color:#23312b">A Gift Yet to Unfold</h1><p style="margin:0 0 14px">${escapeHtml(greeting)}</p>${intro.map((p) => `<p style="margin:0 0 14px">${escapeHtml(p)}</p>`).join('')}${message ? `<p style="margin:18px 0;padding:0 0 0 16px;border-left:2px solid #b08d52;font-style:italic;color:#5a5348">“${escapeHtml(message)}”</p>` : ''}<table style="border-collapse:collapse;margin:22px 0">${details.map(row).join('')}</table><p style="margin:0 0 22px;color:#5a5348;font-size:14px">${escapeHtml(outro)}</p><p style="margin:0">Warm regards,<br>Nyne Hotels</p></div><p style="margin:16px 0 0;text-align:center;font:12px Georgia,serif;color:#8a7a5c"><a href="https://nynehotels.com" style="color:#8a7a5c">nynehotels.com</a></p></div></body></html>`;
  return { subject, text, html };
}
