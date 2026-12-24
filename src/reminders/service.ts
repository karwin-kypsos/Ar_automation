import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { balance } from '../domain/money';
import { dateOnly } from '../domain/invoice';

const day = (d: Date) => d.toISOString().slice(0, 10);
const midnight = (d: Date) => dateOnly(day(d)).getTime();
const include = { invoice: { include: { allocations: true } } } as const;
type Case = Prisma.CollectionCaseGetPayload<{ include: typeof include }>;
function due(row: Case, now: Date) {
  const { invoice, disputed, promisedOn, channel } = row;
  const outstanding = balance(
    invoice.amountMinor,
    invoice.allocations.reduce((a, b) => a + b.amountMinor, 0n),
  );
  const days = (midnight(now) - invoice.dueOn.getTime()) / 86400000;
  const promise = !promisedOn
    ? 'NONE'
    : !outstanding
      ? 'FULFILLED'
      : invoice.state === 'VOID'
        ? 'CANCELLED'
        : promisedOn.getTime() >= midnight(now)
          ? 'ACTIVE'
          : 'BROKEN';
  const held =
    disputed ||
    channel === 'PAUSED' ||
    promise === 'ACTIVE' ||
    invoice.state !== 'ISSUED' ||
    invoice.issuedOn.getTime() > midnight(now) ||
    !outstanding;
  return { outstandingMinor: String(outstanding), promise, days, held };
}
export function describe(row: Case, now: Date) {
  const { invoice, promisedOn, ...fields } = row;
  return {
    ...fields,
    promisedOn: promisedOn ? day(promisedOn) : null,
    ...due(row, now),
  };
}
function schedule() {
  const offsets = (process.env.REMINDER_DAYS ?? '-3,0,3,7')
    .split(',')
    .map((s) => s.trim());
  if (
    offsets.some(
      (s) => !/^-?\d+$/.test(s) || Number(s) < -365 || Number(s) >= 15,
    )
  )
    throw Error('Invalid REMINDER_DAYS');
  return [...new Set([...offsets.map(Number), 15, 30])].sort((a, b) => b - a);
}
function milestone(row: Case, now: Date, offsets: number[]) {
  const state = due(row, now);
  if (state.held) return;
  const offsetDays = offsets.find((x) => x <= state.days);
  if (offsetDays === undefined) return;
  return {
    offsetDays,
    channel:
      offsetDays === 30
        ? 'MANAGEMENT'
        : offsetDays === 15
          ? 'FINANCE'
          : row.channel,
  };
}
export async function lock(
  tx: Prisma.TransactionClient,
  organisationId: string,
  invoiceId: string,
) {
  const rows = await tx.$queryRaw<
    { state: string }[]
  >`SELECT state FROM "Invoice" WHERE "organisationId"=${organisationId}::uuid AND id=${invoiceId}::uuid FOR UPDATE`;
  if (!rows.length) throw new NotFoundException();
  return rows[0].state;
}

// Local adapters render a message without using customer addresses or provider credentials.
@Injectable()
export class PreviewDelivery {
  async render(
    channel: string,
    row: Case,
    now: Date,
  ): Promise<Prisma.InputJsonObject> {
    const { number, currency, dueOn } = row.invoice;
    const { outstandingMinor } = due(row, now);
    const fields = { number, currency, outstandingMinor, dueOn: day(dueOn) };
    if (channel === 'EMAIL')
      return {
        subject: 'Invoice ' + number,
        body:
          'Outstanding: ' +
          outstandingMinor +
          ' minor units (' +
          currency +
          '). Due ' +
          fields.dueOn +
          '.',
        ...fields,
      };
    if (channel === 'WHATSAPP')
      return { template: 'invoice_reminder', parameters: fields };
    return { team: channel, ...fields };
  }
}
@Injectable()
export class ReminderService {
  private readonly offsets = schedule();
  constructor(
    private db: PrismaService,
    private delivery: PreviewDelivery,
  ) {}
  async schedule(organisationId: string, now = new Date()) {
    let cursor: string | undefined;
    for (;;) {
      const rows: Case[] = await this.db.collectionCase.findMany({
        where: {
          organisationId,
          invoiceId: { gt: cursor },
          invoice: { state: 'ISSUED' },
        },
        include,
        orderBy: { invoiceId: 'asc' },
        take: 100,
      });
      for (const row of rows) {
        const step = milestone(row, now, this.offsets);
        if (!step) continue;
        const key = {
          organisationId,
          invoiceId: row.invoiceId,
          offsetDays: step.offsetDays,
        };
        await this.db.reminder.createMany({
          data: [{ ...key, channel: step.channel, nextAttemptAt: now }],
          skipDuplicates: true,
        });
        await this.db.reminder.updateMany({
          where: { ...key, status: 'SUPPRESSED', attempts: { lt: 4 } },
          data: { status: 'QUEUED', channel: step.channel, processedAt: null },
        });
      }
      if (rows.length < 100) break;
      cursor = rows[rows.length - 1].invoiceId;
    }
  }
  async dispatch(organisationId: string, clock = () => new Date()) {
    const jobs = await this.db.reminder.findMany({
      where: {
        organisationId,
        status: { in: ['QUEUED', 'RETRY'] },
        nextAttemptAt: { lte: clock() },
      },
      orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
      take: 100,
    });
    for (const candidate of jobs) {
      await this.db.$transaction(async (tx) => {
        const { invoiceId, id } = candidate;
        // All payment, dispute and void writes use this same lock. Re-read after waiting.
        await lock(tx, organisationId, invoiceId);
        const where = { id, organisationId };
        const job = await tx.reminder.findUniqueOrThrow({
          where,
          include: { collection: { include } },
        });
        const now = clock();
        if (
          !['QUEUED', 'RETRY'].includes(job.status) ||
          job.nextAttemptAt > now
        )
          return;
        const step = milestone(job.collection, now, this.offsets);
        if (!step || step.offsetDays !== job.offsetDays) {
          await tx.reminder.update({
            where,
            data: { status: 'SUPPRESSED', processedAt: now },
          });
          return;
        }
        const attempts = job.attempts + 1;
        let preview: Prisma.InputJsonObject;
        try {
          preview = await this.delivery.render(
            step.channel,
            job.collection,
            now,
          );
        } catch {
          const failed = attempts >= 4;
          await tx.reminder.update({
            where,
            data: {
              attempts,
              status: failed ? 'FAILED' : 'RETRY',
              processedAt: failed ? now : null,
              nextAttemptAt: new Date(
                now.getTime() + 60000 * 5 ** (attempts - 1),
              ),
            },
          });
          return;
        }
        await tx.reminder.update({
          where,
          data: {
            channel: step.channel,
            attempts,
            preview,
            processedAt: now,
            status: step.offsetDays >= 15 ? 'ESCALATED' : 'PREVIEWED',
          },
        });
      });
    }
  }
}
