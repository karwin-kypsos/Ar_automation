import {
  Body,
  Controller,
  Get,
  Put,
  Req,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsUUID,
  IsInt,
  Max,
  Min,
  IsDefined,
  ValidateIf,
  IsString,
} from 'class-validator';
import { Type } from 'class-transformer';
import { AuthGuard, requireWrite, TenantRequest } from '../auth/auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { dateOnly } from '../domain/invoice';
import { describe, lock } from './service';

class Settings {
  @IsIn(['EMAIL', 'WHATSAPP', 'PAUSED']) channel!: string;
  @IsBoolean() disputed!: boolean;
  @ValidateIf((_, v) => v !== null) @IsDefined() @IsString() promisedOn!:
    string | null;
}
class Filters {
  @IsOptional() @IsUUID() invoiceId?: string;
  @IsOptional() @IsUUID() cursor?: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 100;
  @IsOptional()
  @IsIn(['QUEUED', 'RETRY', 'PREVIEWED', 'ESCALATED', 'FAILED', 'SUPPRESSED'])
  status?: string;
}
@Controller()
@UseGuards(AuthGuard)
export class CollectionsController {
  constructor(private db: PrismaService) {}
  @Put('collections/:invoiceId')
  update(
    @Req() req: TenantRequest,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() body: Settings,
  ) {
    requireWrite(req.tenant);
    const { organisationId, subject } = req.tenant;
    let promisedOn: Date | null = null;
    try {
      if (body.promisedOn !== null) promisedOn = dateOnly(body.promisedOn);
    } catch {
      throw new BadRequestException('Invalid promise date');
    }
    const key = { organisationId, invoiceId };
    const fields = {
      channel: body.channel,
      disputed: body.disputed,
      promisedOn,
      updatedBy: subject,
    };
    return this.db.$transaction(async (tx) => {
      if ((await lock(tx, organisationId, invoiceId)) !== 'ISSUED')
        throw new ConflictException('Only issued invoices can be enrolled');
      const row = await tx.collectionCase.upsert({
        where: { organisationId_invoiceId: key },
        create: { ...key, ...fields },
        update: fields,
        include: { invoice: { include: { allocations: true } } },
      });
      return describe(row, new Date());
    });
  }
  @Get('collections/:invoiceId')
  async detail(
    @Req() req: TenantRequest,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
  ) {
    const row = await this.db.collectionCase.findUnique({
      where: {
        organisationId_invoiceId: {
          organisationId: req.tenant.organisationId,
          invoiceId,
        },
      },
      include: { invoice: { include: { allocations: true } } },
    });
    if (!row) throw new NotFoundException();
    return describe(row, new Date());
  }
  @Get('reminders')
  list(
    @Req() req: TenantRequest,
    @Query() { invoiceId, cursor, status, limit }: Filters,
  ) {
    const { organisationId } = req.tenant;
    return this.db.reminder.findMany({
      where: { organisationId, invoiceId, status },
      take: limit,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(cursor ? { cursor: { id: cursor, organisationId }, skip: 1 } : {}),
    });
  }
}
