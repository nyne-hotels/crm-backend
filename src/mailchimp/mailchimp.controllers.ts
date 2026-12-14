import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, ServiceUnavailableException } from '@nestjs/common';
import { Public, RequireAccess } from '../auth/decorators.js';
import { MailchimpAudienceService } from './mailchimp-audience.service.js';
import { MailchimpPushService } from './mailchimp-push.service.js';
import type { McWebhook } from './mailchimp-audience-rules.js';

// Marketing → Unsubscribes & bounces: what Mailchimp has sent, and Check now.
@Controller('marketing/mailchimp')
@RequireAccess('marketingExport', 'view')
export class MailchimpAudienceController {
  constructor(private readonly audience: MailchimpAudienceService) {}

  @Get()
  status() {
    return this.audience.status();
  }

  @Post('check')
  @HttpCode(200)
  @RequireAccess('guestConsent', 'edit')
  async check() {
    await this.audience.check();
    return this.audience.status();
  }

  // the webhook's address holds its secret: admins only
  @Get('webhook')
  @RequireAccess('settings', 'edit')
  webhook() {
    return this.audience.webhookUrl();
  }
}

// Marketing → Email list: the list pushed to Mailchimp by itself, and Sync now
// (it changes the audience, so for those who may export the list).
@Controller('marketing/mailchimp/push')
@RequireAccess('marketingExport', 'view')
export class MailchimpPushController {
  constructor(private readonly push: MailchimpPushService) {}

  @Get()
  status() {
    return this.push.status();
  }

  @Post()
  @HttpCode(200)
  @RequireAccess('marketingExport', 'edit')
  async now() {
    if (!this.push.enabled) throw new ServiceUnavailableException('Pushing the email list to Mailchimp is off on this server (MAILCHIMP_PUSH).');
    const outcome = await this.push.push();
    return { outcome, status: await this.push.status() };
  }
}

// Mailchimp's webhook. Mailchimp checks the address with a GET when it's
// added, then POSTs form fields. A wrong secret is a plain 404.
@Controller('public/mailchimp/webhook')
@Public()
export class MailchimpWebhookController {
  constructor(private readonly audience: MailchimpAudienceService) {}

  @Get(':secret')
  verify(@Param('secret') secret: string) {
    if (!this.audience.secretMatches(secret)) throw new NotFoundException();
    return { ok: true };
  }

  @Post(':secret')
  @HttpCode(200)
  receive(@Param('secret') secret: string, @Body() body: McWebhook) {
    return this.audience.webhook(secret, body ?? {});
  }
}
