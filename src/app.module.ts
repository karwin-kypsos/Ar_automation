import { RequestStats, OperationsController } from './operations';
import { AdviceController } from './advice/controller';
import { ReportsController } from './reports.controller';
import { CollectionsController } from './reminders/controller';
import { CheckoutController, StripeSandbox } from './checkout';
import { PaymentsController } from './payments/payments.controller';
import { Controller, Get, Module } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service';
import { OrganisationsController } from './auth/organisations.controller';
import { TokenVerifier, AccessTokenGuard, AuthGuard } from './auth/auth.guard';
import { CustomersController } from './customers/customers.controller';
import { InvoicesController } from './invoices/invoices.controller';
@Controller('health')
class HealthController {
  @Get() get() {
    return { status: 'ok' };
  }
}
@Module({
  controllers: [
    OrganisationsController,
    OperationsController,
    AdviceController,
    ReportsController,
    CollectionsController,
    CheckoutController,
    PaymentsController,
    HealthController,
    CustomersController,
    InvoicesController,
  ],
  providers: [
    TokenVerifier,
    AccessTokenGuard,
    RequestStats,
    StripeSandbox,
    PrismaService,
    AuthGuard,
  ],
})
export class AppModule {}
