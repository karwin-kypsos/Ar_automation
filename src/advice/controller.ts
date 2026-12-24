import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { IsString, Length } from 'class-validator';
import { Prisma } from '@prisma/client';
import { AuthGuard, TenantRequest } from '../auth/auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { dashboardData } from '../reports.controller';
import { describe } from '../reminders/service';
import { balance } from '../domain/money';
import { estimate, interpret, Observation } from './model';

class Question {
  @IsString() @Length(1, 180) question!: string;
}
function day(d: Date) {
  return d.toISOString().slice(0, 10);
}
function display(amount: string, currency: string) {
  const digits =
    new Intl.NumberFormat('en', {
      style: 'currency',
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2;
  const padded = amount.padStart(digits + 1, '0');
  return (
    currency +
    ' ' +
    (digits ? padded.slice(0, -digits) + '.' + padded.slice(-digits) : padded)
  );
}
function inline(s: string) {
  return s.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').trim();
}

@Controller('ai')
@UseGuards(AuthGuard)
export class AdviceController {
  constructor(private db: PrismaService) {}
  private read<T>(query: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        return query(tx);
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  @Get('customers/:id/risk')
  @Header('Cache-Control', 'private, no-store')
  risk(@Req() req: TenantRequest, @Param('id', ParseUUIDPipe) id: string) {
    const { organisationId } = req.tenant;
    return this.read(async (tx) => {
      const customer = await tx.customer.findUnique({
        where: { organisationId_id: { organisationId, id } },
        select: { id: true },
      });
      if (!customer) throw new NotFoundException();
      const asOf = day(new Date());
      const observations = await tx.$queryRaw<Observation[]>`
 WITH sample AS (
 SELECT i.id,i."dueOn",i."amountMinor" FROM "Invoice" i
 LEFT JOIN "CollectionCase" c ON c."organisationId"=i."organisationId" AND c."invoiceId"=i.id
 WHERE i."organisationId"=${organisationId}::uuid AND i."customerId"=${id}::uuid
 AND i.state='ISSUED' AND i."dueOn"<${asOf}::date AND c.disputed IS NOT TRUE
 ORDER BY i."dueOn" DESC,i.id LIMIT 100),
 outcomes AS (
 SELECT s.id,s."dueOn",coalesce(sum(a."amountMinor") FILTER(WHERE p."receivedAt"<${asOf}::date),0)=s."amountMinor" AS settled,
 max(p."receivedAt"::date) FILTER(WHERE p."receivedAt"<${asOf}::date) AS final
 FROM sample s LEFT JOIN "PaymentAllocation" a ON a."organisationId"=${organisationId}::uuid AND a."invoiceId"=s.id
 LEFT JOIN "Payment" p ON p."organisationId"=a."organisationId" AND p.id=a."paymentId"
 GROUP BY s.id,s."dueOn",s."amountMinor")
 SELECT settled,greatest(0,(CASE WHEN settled THEN final ELSE ${asOf}::date-1 END)-"dueOn") AS days FROM outcomes`;
      return { asOf, customerId: id, ...estimate(observations) };
    });
  }
  @Get('priorities')
  @Header('Cache-Control', 'private, no-store')
  priorities(@Req() req: TenantRequest) {
    const org = req.tenant.organisationId;
    const asOf = day(new Date());
    return this.read(async (tx) => {
      const rows = await tx.$queryRaw<
        {
          invoiceId: string;
          customerId: string;
          currency: string;
          outstandingMinor: string;
          daysOverdue: number;
          brokenPromise: boolean;
        }[]
      >`
 SELECT i.id AS "invoiceId",i."customerId",i.currency,
 (i."amountMinor"-coalesce(sum(a."amountMinor"),0))::text AS "outstandingMinor",
 ${asOf}::date-i."dueOn" AS "daysOverdue",c."promisedOn" IS NOT NULL AS "brokenPromise"
 FROM "Invoice" i JOIN "CollectionCase" c ON c."organisationId"=i."organisationId" AND c."invoiceId"=i.id
 LEFT JOIN "PaymentAllocation" a ON a."organisationId"=i."organisationId" AND a."invoiceId"=i.id
 WHERE i."organisationId"=${org}::uuid AND i.state='ISSUED' AND i."dueOn"<${asOf}::date
 AND NOT c.disputed AND c.channel<>'PAUSED' AND (c."promisedOn" IS NULL OR c."promisedOn"<${asOf}::date)
 GROUP BY i.id,c."promisedOn" HAVING i."amountMinor">coalesce(sum(a."amountMinor"),0)
 ORDER BY "brokenPromise" DESC,"daysOverdue" DESC,i.id LIMIT 50`;
      return { asOf, rows };
    });
  }
  @Get('invoices/:id/reminder-draft')
  @Header('Cache-Control', 'private, no-store')
  draft(
    @Req() req: TenantRequest,
    @Param('id', ParseUUIDPipe) invoiceId: string,
  ) {
    const { organisationId } = req.tenant;
    return this.read(async (tx) => {
      const row = await tx.collectionCase.findUnique({
        where: { organisationId_invoiceId: { organisationId, invoiceId } },
        include: {
          invoice: {
            include: {
              allocations: true,
              customer: { select: { name: true } },
            },
          },
        },
      });
      if (!row) throw new NotFoundException('No collection case');
      const state = describe(row, new Date());
      if (state.held) throw new ConflictException('Collection on hold');
      const invoice = row.invoice;
      const number = inline(invoice.number);
      const amount = display(state.outstandingMinor, invoice.currency);
      const when =
        state.days > 0
          ? 'was due on ' + day(invoice.dueOn)
          : state.days === 0
            ? 'is due today'
            : 'is due on ' + day(invoice.dueOn);
      const closing =
        state.promise === 'BROKEN'
          ? 'Could you confirm a revised payment date?'
          : 'Please let us know if you have already paid or need assistance.';
      return {
        invoiceId,
        channel: row.channel,
        subject:
          row.channel === 'EMAIL'
            ? 'Payment reminder for invoice ' + number
            : null,
        text:
          'Hello ' +
          inline(invoice.customer.name) +
          ', the outstanding balance of ' +
          amount +
          ' on invoice ' +
          number +
          ' ' +
          when +
          '. ' +
          closing,
        currency: invoice.currency,
        outstandingMinor: state.outstandingMinor,
      };
    });
  }
  @Get('payments/:id/matches')
  @Header('Cache-Control', 'private, no-store')
  matches(@Req() req: TenantRequest, @Param('id', ParseUUIDPipe) id: string) {
    const { organisationId } = req.tenant;
    return this.read(async (tx) => {
      const p = await tx.payment.findUnique({
        where: { organisationId_id: { organisationId, id } },
        include: { allocations: true },
      });
      if (!p) throw new NotFoundException();
      const available = balance(
        p.amountMinor,
        p.allocations.reduce((n, x) => n + x.amountMinor, 0n),
      );
      const rows =
        available === 0n
          ? []
          : await tx.$queryRaw<
              {
                invoiceId: string;
                number: string;
                outstandingMinor: string;
                suggestedMinor: string;
                exact: boolean;
              }[]
            >`
 WITH candidates AS (
 SELECT i.id,i.number,i."dueOn",i."amountMinor"-coalesce(sum(a."amountMinor"),0) AS remaining
 FROM "Invoice" i LEFT JOIN "PaymentAllocation" a ON a."organisationId"=i."organisationId" AND a."invoiceId"=i.id
 LEFT JOIN "CollectionCase" c ON c."organisationId"=i."organisationId" AND c."invoiceId"=i.id
 WHERE i."organisationId"=${organisationId}::uuid AND i."customerId"=${p.customerId}::uuid AND i.currency=${p.currency}
 AND i.state='ISSUED' AND i."issuedOn"<=${day(new Date())}::date AND c.disputed IS NOT TRUE GROUP BY i.id)
 SELECT id AS "invoiceId",number,remaining::text AS "outstandingMinor",
 least(remaining,${available}::numeric)::text AS "suggestedMinor", remaining=${available}::numeric AS exact
 FROM candidates WHERE remaining>0 ORDER BY exact DESC,"dueOn",id LIMIT 5`;
      return {
        paymentId: id,
        currency: p.currency,
        unappliedMinor: String(available),
        alternatives: rows,
      };
    });
  }
  @Post('ask')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  ask(@Req() req: TenantRequest, @Body() body: Question) {
    const intent = interpret(body.question);
    if (!intent)
      throw new BadRequestException(
        'Ask for one supported dashboard metric, for example: How much is overdue?',
      );
    return this.read(async (tx) => {
      const { asOf, rows } = await dashboardData(
        tx,
        req.tenant.organisationId,
        intent.days ?? 30,
      );
      return {
        asOf,
        ...intent,
        rows: rows.map((row) => ({
          currency: row.currency,
          value: row[intent.metric],
        })),
      };
    });
  }
}
