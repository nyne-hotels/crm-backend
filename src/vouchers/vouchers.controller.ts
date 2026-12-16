import { Body, Controller, Get, Header, HttpCode, Param, ParseIntPipe, Patch, Post, Query, StreamableFile } from '@nestjs/common';
import { RequireAccess } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import {
  cancelVoucherSchema,
  createVoucherSchema,
  emailVoucherSchema,
  listVouchersSchema,
  redeemVoucherSchema,
  updateVoucherSchema,
  type CancelVoucher,
  type CreateVoucher,
  type EmailVoucher,
  type ListVouchers,
  type RedeemVoucher,
  type UpdateVoucher,
} from './vouchers.schemas.js';
import { VouchersService } from './vouchers.service.js';

// Vouchers. Every role sees them; admin and management issue and email them;
// only admin redeems (redeemVouchers) and cancels them (cancelVouchers).
@Controller('vouchers')
@RequireAccess('vouchers', 'view')
export class VouchersController {
  constructor(private readonly vouchers: VouchersService) {}

  @Get()
  list(@Query(new ZodValidationPipe(listVouchersSchema)) query: ListVouchers) {
    return this.vouchers.list(query);
  }

  @Get('lead/:leadId')
  forLead(@Param('leadId', ParseIntPipe) leadId: number) {
    return this.vouchers.forLead(leadId);
  }

  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.vouchers.get(id);
  }

  // ?download=1 saves it; otherwise it opens in the browser, to print
  @Get(':id/pdf')
  @Header('Cache-Control', 'no-store')
  async pdf(@Param('id', ParseIntPipe) id: number, @Query('download') download?: string) {
    const { bytes, fileName } = await this.vouchers.pdf(id);
    return new StreamableFile(Buffer.from(bytes), {
      type: 'application/pdf',
      disposition: `${download === '1' ? 'attachment' : 'inline'}; filename="${fileName}"`,
      length: bytes.length,
    });
  }

  // a new draft on a lead staff added
  @Post()
  @RequireAccess('vouchers', 'edit')
  create(@Body(new ZodValidationPipe(createVoucherSchema)) body: CreateVoucher) {
    return this.vouchers.create(body);
  }

  @Patch(':id')
  @RequireAccess('vouchers', 'edit')
  update(@Param('id', ParseIntPipe) id: number, @Body(new ZodValidationPipe(updateVoucherSchema)) body: UpdateVoucher) {
    return this.vouchers.update(id, body);
  }

  // Generate
  @Post(':id/issue')
  @HttpCode(200)
  @RequireAccess('vouchers', 'edit')
  issue(@Param('id', ParseIntPipe) id: number) {
    return this.vouchers.issue(id);
  }

  @Post(':id/email')
  @HttpCode(200)
  @RequireAccess('vouchers', 'edit')
  email(@Param('id', ParseIntPipe) id: number, @Body(new ZodValidationPipe(emailVoucherSchema)) body: EmailVoucher) {
    return this.vouchers.email(id, body);
  }

  @Post(':id/redeem')
  @HttpCode(200)
  @RequireAccess('redeemVouchers', 'edit')
  redeem(@Param('id', ParseIntPipe) id: number, @Body(new ZodValidationPipe(redeemVoucherSchema)) body: RedeemVoucher) {
    return this.vouchers.redeem(id, body);
  }

  @Post(':id/undo-redeem')
  @HttpCode(200)
  @RequireAccess('redeemVouchers', 'edit')
  undoRedeem(@Param('id', ParseIntPipe) id: number) {
    return this.vouchers.undoRedeem(id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequireAccess('cancelVouchers', 'edit')
  cancel(@Param('id', ParseIntPipe) id: number, @Body(new ZodValidationPipe(cancelVoucherSchema)) body: CancelVoucher) {
    return this.vouchers.cancel(id, body);
  }
}
