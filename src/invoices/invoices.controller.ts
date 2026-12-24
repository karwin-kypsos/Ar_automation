import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { IsString, IsUUID, Length, Matches } from 'class-validator';
import { Prisma } from '@prisma/client';
import { AuthGuard, requireWrite, TenantRequest } from '../auth/auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { minorUnits, balance } from '../domain/money';
import { invoiceStatus, dateOnly } from '../domain/invoice';
class IssueInvoice {
  @IsUUID() customerId!: string;
  @IsString() @Matches(/\S/) @Length(1, 80) number!: string;
  @IsString() @Matches(/^[1-9][0-9]{0,15}$/) amountMinor!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) issuedOn!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) dueOn!: string;
}
function serialize(
  invoice: Prisma.InvoiceGetPayload<{ include: { allocations: true } }>,
) {
  const allocated = invoice.allocations.reduce(
    (sum, row) => sum + row.amountMinor,
    0n,
  );
  const issuedOn = invoice.issuedOn.toISOString().slice(0, 10);
  const dueOn = invoice.dueOn.toISOString().slice(0, 10);
  const remaining = balance(invoice.amountMinor, allocated);
  return {
    id: invoice.id,
    customerId: invoice.customerId,
    number: invoice.number,
    currency: invoice.currency,
    issuedOn,
    dueOn,
    amountMinor: invoice.amountMinor.toString(),
    allocatedMinor: allocated.toString(),
    outstandingMinor: remaining.toString(),
    status: invoiceStatus({
      state: invoice.state,
      total: invoice.amountMinor,
      allocated,
      dueOn,
      today: new Date().toISOString().slice(0, 10),
    }),
  };
}
import { Query, Param, ParseUUIDPipe, HttpCode } from '@nestjs/common';
import { IsOptional, IsEnum } from 'class-validator';
import { InvoiceState } from '@prisma/client';
import { Page, pageArgs, search, Csv, records } from '../collections';
class InvoiceQuery extends Page {
  @IsOptional() @IsUUID() customerId?: string;
  @IsOptional() @IsEnum(InvoiceState) state?: InvoiceState;
}
function invoiceData(dto: IssueInvoice) {
  try {
    const issuedOn = dateOnly(dto.issuedOn),
      dueOn = dateOnly(dto.dueOn);
    if (dueOn < issuedOn) throw Error('Due date must not precede issue date');
    return {
      ...dto,
      issuedOn,
      dueOn,
      amountMinor: minorUnits(dto.amountMinor),
    };
  } catch (e) {
    throw new BadRequestException((e as Error).message);
  }
}
function conflict(e: unknown): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
    throw new ConflictException('Invoice number already exists');
  throw e;
}
@Controller('invoices')
@UseGuards(AuthGuard)
export class InvoicesController {
  constructor(private readonly db: PrismaService) {}
  @Get() async list(@Req() req: TenantRequest, @Query() query: InvoiceQuery) {
    const { organisationId } = req.tenant;
    const rows = await this.db.invoice.findMany({
      where: {
        organisationId,
        customerId: query.customerId,
        state: query.state,
        number: query.q ? search(query.q) : undefined,
      },
      include: { allocations: true },
      ...pageArgs(query, organisationId),
    });
    return rows.map(serialize);
  }
  @Get('ageing') async ageing(@Req() req: TenantRequest) {
    const today = new Date().toISOString().slice(0, 10);
    // Sum each invoice once, even if several payments have been allocated.
    const rows = await this.db.$queryRaw<
      { currency: string; bucket: string; outstandingMinor: string }[]
    >`
 WITH balances AS (
 SELECT i.currency, ${today}::date-i."dueOn" AS days,
 i."amountMinor"-COALESCE(sum(a."amountMinor"),0) AS remaining
 FROM "Invoice" i LEFT JOIN "PaymentAllocation" a
 ON a."organisationId"=i."organisationId" AND a."invoiceId"=i.id
 WHERE i."organisationId"=${req.tenant.organisationId}::uuid AND i.state='ISSUED'
 GROUP BY i.id)
 SELECT currency, CASE WHEN days<=0 THEN 'CURRENT' WHEN days<=30 THEN '1-30'
 WHEN days<=60 THEN '31-60' WHEN days<=90 THEN '61-90' ELSE '91+' END AS bucket,
 sum(remaining)::text AS "outstandingMinor"
 FROM balances WHERE remaining>0 GROUP BY 1,2 ORDER BY 1,2`;
    return { asOf: today, rows };
  }
  @Get(':id') async detail(
    @Req() req: TenantRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const row = await this.db.invoice.findUnique({
      where: {
        organisationId_id: { organisationId: req.tenant.organisationId, id },
      },
      include: { allocations: true },
    });
    if (!row) throw new NotFoundException();
    return serialize(row);
  }
  @Post('import') async importCsv(
    @Req() req: TenantRequest,
    @Body() body: Csv,
  ) {
    requireWrite(req.tenant);
    const { organisationId } = req.tenant;
    const rows = records(
      body,
      ['customerId', 'number', 'amountMinor', 'issuedOn', 'dueOn'],
      IssueInvoice,
    ).map(invoiceData);
    const ids = [...new Set(rows.map((row) => row.customerId.toLowerCase()))];
    const customers = await this.db.customer.findMany({
      where: { organisationId, id: { in: ids } },
      select: { organisation: { select: { currency: true } } },
    });
    if (customers.length !== ids.length)
      throw new NotFoundException('Customer not found');
    const currency = customers[0].organisation.currency;
    try {
      return await this.db.invoice.createMany({
        data: rows.map((row) => ({ ...row, organisationId, currency })),
      });
    } catch (e) {
      conflict(e);
    }
  }
  @Post() create(@Req() req: TenantRequest, @Body() dto: IssueInvoice) {
    return this.save(req, dto, 'ISSUED');
  }
  @Post('drafts') draft(@Req() req: TenantRequest, @Body() dto: IssueInvoice) {
    return this.save(req, dto, 'DRAFT');
  }
  private async save(
    req: TenantRequest,
    dto: IssueInvoice,
    state: InvoiceState,
  ) {
    requireWrite(req.tenant);
    const { organisationId } = req.tenant;
    const data = invoiceData(dto);
    const customer = await this.db.customer.findUnique({
      where: { organisationId_id: { organisationId, id: data.customerId } },
      include: { organisation: true },
    });
    if (!customer) throw new NotFoundException('Customer not found');
    try {
      return serialize(
        await this.db.invoice.create({
          data: {
            ...data,
            organisationId,
            currency: customer.organisation.currency,
            state,
          },
          include: { allocations: true },
        }),
      );
    } catch (e) {
      conflict(e);
    }
  }
  @Post(':id/issue') @HttpCode(200) issue(
    @Req() req: TenantRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.transition(req, id, 'ISSUED');
  }
  @Post(':id/void') @HttpCode(200) voidInvoice(
    @Req() req: TenantRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.transition(req, id, 'VOID');
  }
  private async transition(
    req: TenantRequest,
    id: string,
    state: 'ISSUED' | 'VOID',
  ) {
    requireWrite(req.tenant);
    const { organisationId } = req.tenant;
    return this.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        { state: InvoiceState }[]
      >`SELECT state FROM "Invoice" WHERE "organisationId"=${organisationId}::uuid AND id=${id}::uuid FOR UPDATE`;
      if (!locked.length) throw new NotFoundException();
      const current = locked[0].state;
      if (
        current === 'VOID' ||
        (state === 'ISSUED' && current !== 'DRAFT') ||
        (await tx.paymentAllocation.count({
          where: { organisationId, invoiceId: id },
        }))
      )
        throw new ConflictException('Invalid transition or allocated invoice');
      return serialize(
        await tx.invoice.update({
          where: { organisationId_id: { organisationId, id } },
          data: { state },
          include: { allocations: true },
        }),
      );
    });
  }
}
