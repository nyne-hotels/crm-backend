import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';

export interface CampaignLeadNotification {
  noteId: number;
  leadId: number;
  campaignId: number;
  repeat: boolean;
  campaignName: string;
  ownerName: string;
  firstName: string;
  lastName: string | null;
  email: string;
  phone: string | null;
  comments: string | null;
  optIn: string;
  recipients: string[];
  submittedAt: Date;
}

const submittedFormat = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Colombo',
});

const escapeHtml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

const displayName = (firstName: string, lastName: string | null) => [firstName, lastName].filter(Boolean).join(' ');

@Injectable()
export class CampaignLeadNotificationsService {
  private readonly logger = new Logger(CampaignLeadNotificationsService.name);
  private readonly resend: Resend | null;
  private readonly from: string;
  private readonly frontendUrl: string;

  constructor(config: ConfigService) {
    const apiKey = config.get<string>('RESEND_API_KEY')?.trim();
    const fromEmail = config.get<string>('RESEND_FROM_EMAIL')?.trim();
    const fromName = config.get<string>('RESEND_FROM_NAME')?.trim() || 'NYNE CRM';
    this.resend = apiKey && fromEmail ? new Resend(apiKey) : null;
    this.from = fromEmail ? `${fromName} <${fromEmail}>` : '';
    this.frontendUrl = (config.get<string>('FRONTEND_URL') ?? 'http://localhost:5173')
      .split(',')[0]
      .trim()
      .replace(/\/+$/, '');
    if (!this.resend) this.logger.warn('Resend is not configured: campaign lead notification emails are off');
  }

  // Sending is deliberately outside the lead transaction. A mail-provider
  // problem is logged but never loses or rejects the guest's enquiry.
  async send(notification: CampaignLeadNotification) {
    if (!notification.recipients.length || !this.resend) return;

    const name = displayName(notification.firstName, notification.lastName);
    const kind = notification.repeat ? 'Repeat enquiry' : 'New lead';
    const subject = `${kind} from ${notification.campaignName}: ${name}`;
    const leadUrl = `${this.frontendUrl}/leads/${notification.leadId}`;
    const submittedAt = submittedFormat.format(notification.submittedAt);
    const comments = notification.comments || 'None';
    const text = [
      `${kind} received from the ${notification.campaignName} campaign.`,
      '',
      `Guest: ${name}`,
      `Email: ${notification.email}`,
      `Phone: ${notification.phone || 'Not provided'}`,
      `Comments: ${comments}`,
      `Marketing email choice: ${notification.optIn.replaceAll('_', ' ')}`,
      `Lead owner: ${notification.ownerName}`,
      `Submitted: ${submittedAt} (Sri Lanka time)`,
      `Lead: #${notification.leadId}`,
      '',
      `View lead in CRM: ${leadUrl}`,
      '',
      'This is an automated notification. Please do not reply.',
    ].join('\n');
    const row = (label: string, value: string) =>
      `<tr><th align="left" style="padding:6px 14px 6px 0;color:#5f6368;font-weight:500;vertical-align:top">${escapeHtml(label)}</th><td style="padding:6px 0;vertical-align:top">${escapeHtml(value).replaceAll('\n', '<br>')}</td></tr>`;
    const html = `<!doctype html><html><body style="margin:0;background:#f6f5f2;color:#202124;font-family:Arial,sans-serif"><div style="max-width:640px;margin:0 auto;padding:32px 18px"><div style="background:#fff;border:1px solid #e3e1dc;border-radius:10px;padding:28px"><p style="margin:0 0 8px;color:#6b675f;font-size:13px;text-transform:uppercase;letter-spacing:.06em">${escapeHtml(kind)}</p><h1 style="margin:0 0 22px;font-size:24px">${escapeHtml(notification.campaignName)}</h1><table style="border-collapse:collapse;font-size:15px">${row('Guest', name)}${row('Email', notification.email)}${row('Phone', notification.phone || 'Not provided')}${row('Comments', comments)}${row('Marketing email choice', notification.optIn.replaceAll('_', ' '))}${row('Lead owner', notification.ownerName)}${row('Submitted', `${submittedAt} (Sri Lanka time)`)}${row('Lead', `#${notification.leadId}`)}</table><p style="margin:26px 0 0"><a href="${escapeHtml(leadUrl)}" style="display:inline-block;background:#1f2937;color:#fff;text-decoration:none;padding:11px 16px;border-radius:6px;font-weight:600">View lead in CRM</a></p><p style="margin:24px 0 0;color:#777;font-size:12px">This is an automated notification. Please do not reply.</p></div></div></body></html>`;

    try {
      const { error } = await this.resend.batch.send(
        notification.recipients.map((to) => ({
          from: this.from,
          to: [to],
          subject,
          text,
          html,
          tags: [
            { name: 'category', value: 'campaign_lead' },
            { name: 'campaign_id', value: String(notification.campaignId) },
          ],
        })),
        { idempotencyKey: `campaign-lead-note/${notification.noteId}` },
      );
      if (error) this.logger.error(`Resend refused campaign lead notification for note ${notification.noteId}: ${error.message}`);
    } catch (error) {
      this.logger.error(
        `Campaign lead notification failed for note ${notification.noteId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
