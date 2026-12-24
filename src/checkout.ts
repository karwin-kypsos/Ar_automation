import {
  BadGatewayException,
  Body,
  ConflictException,
  Controller,
  Get,
  Headers,
  HttpCode,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { IsUUID } from 'class-validator';
import { CheckoutLink, Prisma } from '@prisma/client';
import Stripe from 'stripe';
import { AuthGuard, requireWrite, TenantRequest } from './auth/auth.guard';
import { PrismaService } from './prisma/prisma.service';
import { balance } from './domain/money';

class NewLink {
  @IsUUID() invoiceId!: string;
}
const settled = ['PAID', 'REVIEW'];
const provider = 'STRIPE_TEST';
@Injectable()
export class StripeSandbox {
  readonly org = process.env.STRIPE_TEST_ORG_ID?.toLowerCase();
  private readonly secret = process.env.STRIPE_TEST_WEBHOOK_SECRET;
  private readonly success = process.env.STRIPE_TEST_SUCCESS_URL;
  private readonly client?: Stripe;
  constructor() {
    if (process.env.STRIPE_TEST_ENABLED !== 'true') return;
    const key = process.env.STRIPE_TEST_KEY;
    if (
      process.env.NODE_ENV === 'production' ||
      !key?.startsWith('sk_test_') ||
      !this.secret?.startsWith('whsec_') ||
      !this.org ||
      !this.success ||
      new URL(this.success).protocol !== 'https:'
    )
      throw Error('Invalid Stripe sandbox settings');
    this.client = new Stripe(key, { timeout: 8000, maxNetworkRetries: 1 });
  }
  enabled(org?: string) {
    if (!this.client || org?.toLowerCase() !== this.org)
      throw new ServiceUnavailableException('Sandbox disabled');
    return this.client;
  }
  async open(link: CheckoutLink) {
    const stripe = this.enabled(link.organisationId);
    try {
      const session = await stripe.checkout.sessions.create(
        {
          mode: 'payment',
          success_url: this.success!,
          client_reference_id: link.id,
          expires_at: Math.floor(link.expiresAt.getTime() / 1000),
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: link.currency.toLowerCase(),
                unit_amount: Number(link.amountMinor),
                product_data: { name: 'Invoice payment' },
              },
            },
          ],
        },
        { idempotencyKey: link.id },
      );
      if (session.livemode !== false || !session.url || !session.id)
        throw Error();
      return { sessionId: session.id, url: session.url };
    } catch {
      throw new BadGatewayException(
        'Checkout unavailable. Retry the same invoice.',
      );
    }
  }
  verify(raw?: Buffer, signature?: string) {
    const stripe = this.enabled(this.org);
    if (!raw || !signature) throw new UnauthorizedException();
    try {
      const event = stripe.webhooks.constructEvent(
        raw,
        signature,
        this.secret!,
        300,
      );
      if (event.livemode !== false || event.account) throw Error();
      return event;
    } catch {
      throw new UnauthorizedException('Invalid sandbox webhook');
    }
  }
}
function view(link: CheckoutLink, stale = false) {
  const { id, invoiceId, status, amountMinor, currency, expiresAt, url } = link;
  const expired =
    ['OPEN', 'PENDING'].includes(status) && expiresAt.getTime() <= Date.now();
  return {
    id,
    invoiceId,
    status: expired ? 'EXPIRED' : stale ? 'STALE' : status,
    amountMinor: String(amountMinor),
    currency,
    expiresAt,
    url: !expired && !stale && status === 'OPEN' ? url : null,
  };
}
async function lockInvoice(
  tx: Prisma.TransactionClient,
  organisationId: string,
  id: string,
) {
  await tx.$queryRaw`SELECT id FROM "Invoice" WHERE "organisationId"=${organisationId}::uuid AND id=${id}::uuid FOR UPDATE`;
  const invoice = await tx.invoice.findUnique({
    where: { organisationId_id: { organisationId, id } },
    include: { allocations: true },
  });
  if (!invoice) throw new NotFoundException();
  return {
    ...invoice,
    remaining: balance(
      invoice.amountMinor,
      invoice.allocations.reduce((sum, a) => sum + a.amountMinor, 0n),
    ),
  };
}
@Controller()
export class CheckoutController {
  constructor(
    private db: PrismaService,
    private gateway: StripeSandbox,
  ) {}
  @Post('payment-links')
  @UseGuards(AuthGuard)
  async create(@Req() req: TenantRequest, @Body() dto: NewLink) {
    requireWrite(req.tenant);
    const { organisationId, subject } = req.tenant;
    this.gateway.enabled(organisationId);
    const invoiceId = dto.invoiceId;
    // Reserve a stable Stripe idempotency key before making a network request.
    const link = await this.db.$transaction(async (tx) => {
      const invoice = await lockInvoice(tx, organisationId, invoiceId);
      if (
        invoice.state !== 'ISSUED' ||
        invoice.remaining <= 0n ||
        invoice.remaining > 99999999n
      )
        throw new ConflictException('Invoice unavailable for checkout');
      const existing = await tx.checkoutLink.findFirst({
        where: {
          organisationId,
          invoiceId,
          OR: [
            { status: 'PROCESSING' },
            {
              status: { in: ['PENDING', 'OPEN'] },
              expiresAt: { gt: new Date() },
            },
          ],
        },
      });
      if (existing) {
        if (
          existing.amountMinor !== invoice.remaining ||
          existing.status === 'PROCESSING'
        )
          throw new ConflictException('Previous checkout still active');
        return existing;
      }
      return tx.checkoutLink.create({
        data: {
          organisationId,
          invoiceId,
          subject,
          currency: invoice.currency,
          amountMinor: invoice.remaining,
          expiresAt: new Date(Date.now() + 3600000),
        },
      });
    });
    if (link.status === 'OPEN') return this.get(req, link.id);
    const checkout = await this.gateway.open(link);
    await this.db.checkoutLink.updateMany({
      where: { organisationId, id: link.id, status: 'PENDING' },
      data: { ...checkout, status: 'OPEN' },
    });
    return this.get(req, link.id);
  }
  @Get('payment-links/:id')
  @UseGuards(AuthGuard)
  async get(@Req() req: TenantRequest, @Param('id', ParseUUIDPipe) id: string) {
    const link = await this.db.checkoutLink.findUnique({
      where: {
        organisationId_id: { organisationId: req.tenant.organisationId, id },
      },
      include: { invoice: { include: { allocations: true } } },
    });
    if (!link) throw new NotFoundException();
    const invoice = link.invoice;
    const stale =
      link.status === 'OPEN' &&
      (invoice.state !== 'ISSUED' ||
        invoice.currency !== link.currency ||
        balance(
          invoice.amountMinor,
          invoice.allocations.reduce((sum, a) => sum + a.amountMinor, 0n),
        ) !== link.amountMinor);
    return view(link, stale);
  }
  @Post('webhooks/stripe')
  @HttpCode(200)
  async webhook(
    @Req() req: { rawBody?: Buffer },
    @Headers('stripe-signature') signature?: string,
  ) {
    const event = this.gateway.verify(req.rawBody, signature);
    if (
      event.type !== 'checkout.session.completed' &&
      event.type !== 'checkout.session.async_payment_succeeded' &&
      event.type !== 'checkout.session.async_payment_failed' &&
      event.type !== 'checkout.session.expired'
    )
      return { status: 'IGNORED' };
    const session = event.data.object;
    if (!session.id || !event.id)
      throw new ConflictException('Missing session or event identifier');
    const organisationId = this.gateway.org!;
    const link = await this.db.checkoutLink.findFirst({
      where: { organisationId, sessionId: session.id },
    });
    if (!link) {
      // Retry delivery if Checkout completed before the session ID was persisted.
      const ref = session.client_reference_id;
      if (
        ref &&
        /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(ref) &&
        (await this.db.checkoutLink.count({
          where: { organisationId, id: ref, status: 'PENDING' },
        }))
      )
        throw new ServiceUnavailableException();
      return { status: 'IGNORED' };
    }
    if (
      session.client_reference_id !== link.id ||
      session.livemode !== false ||
      session.mode !== 'payment'
    )
      throw new ConflictException('Session mismatch');
    return this.db.$transaction(async (tx) => {
      const invoice = await lockInvoice(tx, organisationId, link.invoiceId);
      const where = { organisationId_id: { organisationId, id: link.id } };
      const current = await tx.checkoutLink.findUniqueOrThrow({ where });
      const prior = await tx.checkoutEvent.findFirst({
        where: { id: event.id, organisationId, linkId: link.id },
      });
      if (prior) return { status: prior.outcome };
      let status = current.status;
      if (!settled.includes(status)) {
        if (
          session.payment_status === 'paid' &&
          (event.type === 'checkout.session.completed' ||
            event.type === 'checkout.session.async_payment_succeeded')
        ) {
          const total = session.amount_total;
          const currency = session.currency?.toUpperCase();
          const externalId = session.payment_intent;
          if (
            !total ||
            !Number.isSafeInteger(total) ||
            total < 1 ||
            total > 9000000000000000 ||
            !currency ||
            !/^[A-Z]{3}$/.test(currency) ||
            typeof externalId !== 'string' ||
            !externalId
          )
            throw new ConflictException('Invalid payment');
          const amountMinor = BigInt(total);
          const payment = await tx.payment.create({
            data: {
              organisationId,
              customerId: invoice.customerId,
              amountMinor,
              currency,
              provider,
              externalId,
              receivedAt: new Date(event.created * 1000),
            },
          });
          const paymentId = payment.id;
          const audit = {
            organisationId,
            paymentId,
            subject: 'system:stripe-test',
          };
          await tx.paymentEvent.create({
            data: {
              ...audit,
              action: 'RECORDED',
              details: {
                provider,
                externalId,
                amountMinor: String(amountMinor),
                currency,
                linkId: link.id,
                eventId: event.id,
              },
            },
          });
          status = 'REVIEW';
          if (
            invoice.state === 'ISSUED' &&
            invoice.remaining === amountMinor &&
            link.amountMinor === amountMinor &&
            invoice.currency === currency &&
            link.currency === currency
          ) {
            await tx.paymentAllocation.create({
              data: {
                organisationId,
                paymentId,
                invoiceId: invoice.id,
                amountMinor,
              },
            });
            await tx.paymentEvent.create({
              data: {
                ...audit,
                action: 'ALLOCATED',
                details: [
                  { invoiceId: invoice.id, amountMinor: String(amountMinor) },
                ],
              },
            });
            status = 'PAID';
          }
        } else if (event.type === 'checkout.session.async_payment_failed')
          status = 'FAILED';
        else if (event.type === 'checkout.session.expired' && status === 'OPEN')
          status = 'EXPIRED';
        else if (
          event.type === 'checkout.session.completed' &&
          status === 'OPEN'
        )
          status = 'PROCESSING';
      }
      await tx.checkoutLink.update({ where, data: { status } });
      await tx.checkoutEvent.create({
        data: {
          id: event.id,
          organisationId,
          linkId: link.id,
          type: event.type,
          outcome: status,
        },
      });
      return { status };
    });
  }
}
