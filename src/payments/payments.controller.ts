import { isDeepStrictEqual } from 'node:util';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsISO8601,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { Prisma } from '@prisma/client';
import { AuthGuard, requireWrite, TenantRequest } from '../auth/auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { allocationAllowed, balance, minorUnits } from '../domain/money';

class Amount {
  @IsString() @Matches(/^[1-9][0-9]{0,15}$/) amountMinor!: string;
}
class ManualPayment extends Amount {
  @IsUUID() customerId!: string;
  @IsString() @Length(1, 120) @Matches(/^\S(?:.*\S)?$/) externalId!: string;
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/T.*(Z|[+-]\d\d:\d\d)$/)
  receivedAt!: string;
}
class Line extends Amount {
  @IsUUID() invoiceId!: string;
}
class Allocation {
  @IsUUID() paymentId!: string;
  @IsUUID() requestId!: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => Line)
  items!: Line[];
}
class List {
  @IsOptional() @IsUUID() cursor?: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 100;
}
function parseAmount(value: string) {
  try {
    return minorUnits(value);
  } catch {
    throw new BadRequestException('Invalid minor units');
  }
}
function remaining(row: {
  amountMinor: bigint;
  allocations: { amountMinor: bigint }[];
}) {
  return balance(
    row.amountMinor,
    row.allocations.reduce((total, a) => total + a.amountMinor, 0n),
  );
}
type WithLines = Prisma.PaymentGetPayload<{ include: { allocations: true } }>;
function serialize({ allocations, ...payment }: WithLines) {
  const unapplied = remaining({ ...payment, allocations });
  return {
    ...payment,
    amountMinor: String(payment.amountMinor),
    unappliedMinor: String(unapplied),
    allocatedMinor: String(payment.amountMinor - unapplied),
    allocations: allocations.map(({ invoiceId, amountMinor }) => ({
      invoiceId,
      amountMinor: String(amountMinor),
    })),
  };
}
const include = { allocations: { orderBy: { invoiceId: 'asc' as const } } };

@Controller()
@UseGuards(AuthGuard)
export class PaymentsController {
  @Get('customers/:id/payments')
  async history(
    @Req() req: TenantRequest,
    @Param('id', ParseUUIDPipe) customerId: string,
    @Query() { cursor, limit }: List,
  ) {
    const { organisationId } = req.tenant;
    const where = { organisationId, customerId };
    const customer = await this.db.customer.findUnique({
      where: { organisationId_id: { organisationId, id: customerId } },
      select: { id: true },
    });
    if (!customer) throw new NotFoundException('Customer not found');
    if (
      cursor &&
      !(await this.db.payment.findFirst({
        where: { ...where, id: cursor },
        select: { id: true },
      }))
    )
      throw new BadRequestException('Invalid payment cursor');
    const rows = await this.db.payment.findMany({
      where,
      include,
      orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
      take: limit,
      ...(cursor
        ? {
            cursor: { organisationId_id: { organisationId, id: cursor } },
            skip: 1,
          }
        : {}),
    });
    return rows.map(serialize);
  }
  constructor(private readonly db: PrismaService) {}
  @Post('payments')
  record(@Req() req: TenantRequest, @Body() dto: ManualPayment) {
    requireWrite(req.tenant);
    const { organisationId, subject } = req.tenant;
    const amountMinor = parseAmount(dto.amountMinor);
    const receivedAt = new Date(dto.receivedAt);
    if (!Number.isFinite(receivedAt.valueOf()))
      throw new BadRequestException('Invalid timestamp');
    const key = {
      organisationId,
      provider: 'MANUAL',
      externalId: dto.externalId,
    };
    return this.db.$transaction(async (tx) => {
      const customer = await tx.customer.findUnique({
        where: { organisationId_id: { organisationId, id: dto.customerId } },
        include: { organisation: true },
      });
      if (!customer) throw new NotFoundException('Customer not found');
      const { count } = await tx.payment.createMany({
        data: [
          {
            ...key,
            customerId: customer.id,
            currency: customer.organisation.currency,
            amountMinor,
            receivedAt,
          },
        ],
        skipDuplicates: true,
      });
      const payment = await tx.payment.findUniqueOrThrow({
        where: { organisationId_provider_externalId: key },
        include,
      });
      if (!count) {
        if (
          payment.customerId !== customer.id ||
          payment.amountMinor !== amountMinor ||
          payment.receivedAt.valueOf() !== receivedAt.valueOf()
        )
          throw new ConflictException(
            'Reference already used for a different payment',
          );
      } else {
        await tx.paymentEvent.create({
          data: {
            organisationId,
            subject,
            paymentId: payment.id,
            action: 'RECORDED',
            details: { ...dto, currency: payment.currency },
          },
        });
      }
      return serialize(payment);
    });
  }
  @Get('payments/:id')
  async detail(
    @Req() req: TenantRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const payment = await this.db.payment.findUnique({
      where: {
        organisationId_id: { organisationId: req.tenant.organisationId, id },
      },
      include,
    });
    if (!payment) throw new NotFoundException();
    return serialize(payment);
  }
  @Get('payments')
  list(@Req() req: TenantRequest, @Query() query: List) {
    return this.page(req, query, false);
  }
  @Get('reconciliation')
  review(@Req() req: TenantRequest, @Query() query: List) {
    return this.page(req, query, true);
  }
  private async page(
    req: TenantRequest,
    { cursor, limit }: List,
    review: boolean,
  ) {
    const { organisationId } = req.tenant;
    return this.db.$transaction(
      async (tx) => {
        // Filter before pagination so fully allocated payments cannot hide open items.
        const ids = await tx.$queryRaw<{ id: string }[]>`
 SELECT p.id FROM "Payment" p LEFT JOIN "PaymentAllocation" a
 ON a."organisationId"=p."organisationId" AND a."paymentId"=p.id
 WHERE p."organisationId"=${organisationId}::uuid
 AND (${cursor ?? null}::uuid IS NULL OR p.id>${cursor ?? null}::uuid)
 GROUP BY p.id HAVING NOT ${review} OR p."amountMinor">coalesce(sum(a."amountMinor"),0)
 ORDER BY p.id LIMIT ${limit}`;
        const rows = await tx.payment.findMany({
          where: { organisationId, id: { in: ids.map((row) => row.id) } },
          include,
          orderBy: { id: 'asc' },
        });
        return rows.map(serialize);
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  @Get('audit-logs')
  audit(@Req() req: TenantRequest, @Query() { limit, cursor }: List) {
    const { organisationId } = req.tenant;
    return this.db.paymentEvent.findMany({
      where: { organisationId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      ...(cursor ? { cursor: { id: cursor, organisationId }, skip: 1 } : {}),
    });
  }
  @Post('allocations')
  allocate(@Req() req: TenantRequest, @Body() dto: Allocation) {
    requireWrite(req.tenant);
    const { organisationId, subject } = req.tenant;
    const { paymentId, requestId } = dto;
    const items = dto.items
      .map((i) => ({
        invoiceId: i.invoiceId.toLowerCase(),
        amountMinor: i.amountMinor,
      }))
      .sort((a, b) => a.invoiceId.localeCompare(b.invoiceId));
    const ids = items.map((i) => i.invoiceId);
    if (new Set(ids).size !== ids.length)
      throw new BadRequestException('Duplicate invoice');
    return this.db.$transaction(
      async (tx) => {
        // Serialize spends of a payment, then lock invoices in a consistent order shared with voiding.
        await tx.$queryRaw`SELECT id FROM "Payment" WHERE "organisationId"=${organisationId}::uuid AND id=${paymentId}::uuid FOR UPDATE`;
        const where = { organisationId_id: { organisationId, id: paymentId } };
        const payment = await tx.payment.findUnique({ where, include });
        if (!payment) throw new NotFoundException('Payment not found');
        const previous = await tx.paymentEvent.findUnique({
          where: {
            organisationId_paymentId_requestId: {
              organisationId,
              paymentId,
              requestId,
            },
          },
        });
        if (previous) {
          if (!isDeepStrictEqual(previous.details, items))
            throw new ConflictException('Request ID already used');
          return serialize(payment);
        }
        await tx.$queryRaw`SELECT id FROM "Invoice" WHERE "organisationId"=${organisationId}::uuid AND id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`;
        const invoices = await tx.invoice.findMany({
          where: { organisationId, id: { in: ids } },
          include: { allocations: true },
        });
        if (invoices.length !== ids.length)
          throw new NotFoundException('Invoice not found');
        let available = remaining(payment);
        for (const item of items) {
          const invoice = invoices.find((row) => row.id === item.invoiceId)!;
          if (invoice.state !== 'ISSUED')
            throw new ConflictException('Invoice must be issued');
          const amount = parseAmount(item.amountMinor);
          try {
            allocationAllowed({
              amount,
              paymentRemaining: available,
              invoiceRemaining: remaining(invoice),
              invoiceCurrency: invoice.currency,
              paymentCurrency: payment.currency,
              invoiceCustomer: invoice.customerId,
              paymentCustomer: payment.customerId,
            });
          } catch (e) {
            throw new ConflictException((e as Error).message);
          }
          available -= amount;
          const key = { organisationId, paymentId, invoiceId: invoice.id };
          await tx.paymentAllocation.upsert({
            where: { organisationId_paymentId_invoiceId: key },
            create: { ...key, amountMinor: amount },
            update: { amountMinor: { increment: amount } },
          });
        }
        await tx.paymentEvent.create({
          data: {
            organisationId,
            paymentId,
            requestId,
            subject,
            action: 'ALLOCATED',
            details: items,
          },
        });
        return serialize(
          await tx.payment.findUniqueOrThrow({ where, include }),
        );
      },
      { isolationLevel: 'ReadCommitted', timeout: 15000 },
    );
  }
}
