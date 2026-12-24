import { Controller, Get, Header, Query, Req, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, Min, Max } from 'class-validator';
import { Prisma } from '@prisma/client';
import { AuthGuard, TenantRequest } from './auth/auth.guard';
import { PrismaService } from './prisma/prisma.service';

class WindowQuery {
  @Type(() => Number) @IsInt() @Min(1) @Max(366) days = 30;
}
const summaryFields = [
  'currency',
  'issuedMinor',
  'allocatedMinor',
  'outstandingMinor',
  'overdueMinor',
  'overdueCount',
  'windowSalesMinor',
  'windowAllocatedMinor',
  'windowReceiptsMinor',
  'unappliedMinor',
  'dsoDays',
  'collectionPercent',
] as const;
const forecastFields = [
  'currency',
  'bucket',
  'expectedOn',
  'invoiceCount',
  'outstandingMinor',
] as const;
type ReportRow<T extends readonly string[]> = Record<
  T[number],
  string | number | null
>;
function csv<T extends readonly string[]>(
  columns: T,
  rows: ReportRow<T>[],
  asOf: string,
  days: number,
) {
  // Only generated dates, numeric values, validated currency codes and fixed labels.
  const lines = [['asOf', 'days', ...columns].join(',')];
  for (const row of rows)
    lines.push(
      [asOf, days, ...columns.map((key) => row[key as T[number]])].join(','),
    );
  return lines.join('\r\n') + '\r\n';
}
function balances(org: string) {
  return Prisma.sql`
 SELECT i.id,i.currency,i."issuedOn",i."dueOn",i."amountMinor" AS billed,
 coalesce(sum(a."amountMinor"),0) AS applied,
 i."amountMinor"-coalesce(sum(a."amountMinor"),0) AS remaining
 FROM "Invoice" i LEFT JOIN "PaymentAllocation" a
 ON a."organisationId"=i."organisationId" AND a."invoiceId"=i.id
 WHERE i."organisationId"=${org}::uuid AND i.state='ISSUED'
 GROUP BY i.id`;
}

export async function dashboardData(
  db: Prisma.TransactionClient,
  org: string,
  days: number,
) {
  const asOf = new Date().toISOString().slice(0, 10);
  // Aggregate invoice and payment legs independently to avoid counting split receipts twice.
  const rows = await db.$queryRaw<ReportRow<typeof summaryFields>[]>`
 WITH period AS (SELECT ${asOf}::date AS today, ${asOf}::date-(${days}::int-1) AS start),
 balances AS (${balances(org)}),
 ar AS (
 SELECT currency,sum(billed) AS issued,sum(applied) AS allocated,sum(remaining) AS outstanding,
 sum(remaining) FILTER (WHERE "dueOn"<today) AS overdue,
 count(*) FILTER (WHERE "dueOn"<today AND remaining>0)::int AS late,
 sum(billed) FILTER (WHERE "issuedOn" BETWEEN start AND today) AS sales,
 sum(applied) FILTER (WHERE "issuedOn" BETWEEN start AND today) AS collected
 FROM balances CROSS JOIN period GROUP BY currency),
 receipts AS (
 SELECT p.currency,p.id,p."receivedAt",p."amountMinor" AS amount,
 p."amountMinor"-coalesce(sum(a."amountMinor"),0) AS unapplied
 FROM "Payment" p LEFT JOIN "PaymentAllocation" a
 ON a."organisationId"=p."organisationId" AND a."paymentId"=p.id
 WHERE p."organisationId"=${org}::uuid GROUP BY p.id),
 cash AS (
 SELECT currency,sum(unapplied) AS unapplied,
 sum(amount) FILTER (WHERE "receivedAt">=start AND "receivedAt"<today+1) AS received
 FROM receipts CROSS JOIN period GROUP BY currency),
 currencies AS (SELECT currency FROM "Organisation" WHERE id=${org}::uuid UNION SELECT currency FROM ar UNION SELECT currency FROM cash)
 SELECT currency, coalesce(issued,0)::text AS "issuedMinor",coalesce(allocated,0)::text AS "allocatedMinor",
 coalesce(outstanding,0)::text AS "outstandingMinor",coalesce(overdue,0)::text AS "overdueMinor",
 coalesce(late,0) AS "overdueCount",coalesce(sales,0)::text AS "windowSalesMinor",
 coalesce(collected,0)::text AS "windowAllocatedMinor",coalesce(received,0)::text AS "windowReceiptsMinor",
 coalesce(unapplied,0)::text AS "unappliedMinor",
 round(outstanding*${days}::numeric/nullif(sales,0),2)::text AS "dsoDays",
 round(collected*100/nullif(sales,0),2)::text AS "collectionPercent"
 FROM currencies LEFT JOIN ar USING(currency) LEFT JOIN cash USING(currency) ORDER BY currency`;
  return { asOf, days, rows };
}

@Controller()
@UseGuards(AuthGuard)
export class ReportsController {
  constructor(private db: PrismaService) {}
  @Header('Cache-Control', 'private, no-store')
  @Get('dashboard')
  async dashboard(@Req() req: TenantRequest, @Query() { days }: WindowQuery) {
    const org = req.tenant.organisationId;
    return dashboardData(this.db, org, days);
  }
  @Header('Cache-Control', 'private, no-store')
  @Get('reports/cash-flow')
  async forecast(@Req() req: TenantRequest, @Query() { days }: WindowQuery) {
    const org = req.tenant.organisationId;
    const asOf = new Date().toISOString().slice(0, 10);
    const rows = await this.db.$queryRaw<ReportRow<typeof forecastFields>[]>`
 WITH balances AS (${balances(org)}),
 dated AS (
 SELECT currency,remaining,c.disputed,coalesce(c."promisedOn",b."dueOn") AS target
 FROM balances b LEFT JOIN "CollectionCase" c
 ON c."organisationId"=${org}::uuid AND c."invoiceId"=b.id WHERE remaining>0),
 classified AS (
 SELECT *,CASE WHEN disputed THEN 'DISPUTED'
 WHEN target<${asOf}::date THEN 'PAST_DUE'
 WHEN target>=${asOf}::date+${days}::int THEN 'LATER'
 ELSE 'EXPECTED' END AS bucket FROM dated)
 SELECT currency,bucket,CASE WHEN bucket='EXPECTED' THEN to_char(target,'YYYY-MM-DD') END AS "expectedOn",
 count(*)::int AS "invoiceCount",sum(remaining)::text AS "outstandingMinor"
 FROM classified GROUP BY 1,2,3 ORDER BY 1,3,2`;
    return { asOf, days, rows };
  }
  @Header('Cache-Control', 'private, no-store')
  @Get('reports/dashboard.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="dashboard.csv"')
  async summaryCsv(@Req() req: TenantRequest, @Query() query: WindowQuery) {
    const data = await this.dashboard(req, query);
    return csv(summaryFields, data.rows, data.asOf, data.days);
  }
  @Header('Cache-Control', 'private, no-store')
  @Get('reports/cash-flow.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="cash-flow.csv"')
  async forecastCsv(@Req() req: TenantRequest, @Query() query: WindowQuery) {
    const data = await this.forecast(req, query);
    return csv(forecastFields, data.rows, data.asOf, data.days);
  }
}
