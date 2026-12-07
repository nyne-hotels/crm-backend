import { Module } from '@nestjs/common';
import { VoucherMailer } from './voucher-mailer.js';
import { VouchersController } from './vouchers.controller.js';
import { VouchersService } from './vouchers.service.js';

// Gift vouchers: a voucher campaign's form starts a draft on its lead
// (CampaignFormService.submitVoucher()); staff fill it in and issue it here,
// then download, print or email the PDF (voucher-pdf.ts, voucher-mailer.ts)
// and later record it redeemed or cancelled. Codes, labels and the order of
// moves are pure functions in voucher-rules.ts.
@Module({
  controllers: [VouchersController],
  providers: [VouchersService, VoucherMailer],
})
export class VouchersModule {}
