import 'reflect-metadata';
import { isUUID } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { PreviewDelivery, ReminderService } from './service';

import { setTimeout as delay } from 'node:timers/promises';
async function run() {
  const org = process.env.REMINDER_ORG_ID;
  if (!org || !isUUID(org)) throw Error('Set REMINDER_ORG_ID');
  const db = new PrismaService();
  try {
    const worker = new ReminderService(db, new PreviewDelivery());
    await db.organisation.findUniqueOrThrow({ where: { id: org } });
    const stop = new AbortController();
    process.once('SIGTERM', () => stop.abort());
    process.once('SIGINT', () => stop.abort());
    do {
      await worker.schedule(org);
      await worker.dispatch(org);
      if (!process.argv.includes('--watch')) break;
      try {
        await delay(60000, undefined, { signal: stop.signal });
      } catch (error) {
        if (!stop.signal.aborted) throw error;
      }
    } while (!stop.signal.aborted);
  } finally {
    await db.$disconnect();
  }
}
run().catch((e) => {
  console.error(
    process.env.NODE_ENV === 'production'
      ? JSON.stringify({ event: 'reminder_worker_failed' })
      : e.message,
  );
  process.exitCode = 1;
});
