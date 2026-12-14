import { Module } from '@nestjs/common';
import { MailchimpAudienceService } from './mailchimp-audience.service.js';
import { MailchimpClient } from './mailchimp.client.js';
import { MailchimpPushService } from './mailchimp-push.service.js';
import { MailchimpAudienceController, MailchimpPushController, MailchimpWebhookController } from './mailchimp.controllers.js';

// Mailchimp: its Marketing API (mailchimp.client.ts), used by campaign
// reports and the sync, and the audience's unsubscribes and bounces, applied
// to the CRM from the webhook and a daily check (mailchimp-audience.service.ts),
// and the CRM's email list pushed to the audience (mailchimp-push.service.ts).
@Module({
  controllers: [MailchimpAudienceController, MailchimpPushController, MailchimpWebhookController],
  providers: [MailchimpClient, MailchimpAudienceService, MailchimpPushService],
  exports: [MailchimpClient],
})
export class MailchimpModule {}
