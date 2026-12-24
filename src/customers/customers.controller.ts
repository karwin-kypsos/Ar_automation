import { Page, pageArgs, search, Csv, records } from '../collections';
import {
  Put,
  Param,
  ParseUUIDPipe,
  Query,
  NotFoundException,
  Body,
  Controller,
  Get,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Matches, IsEmail, IsString, Length } from 'class-validator';
import { AuthGuard, requireWrite, TenantRequest } from '../auth/auth.guard';
import { PrismaService } from '../prisma/prisma.service';
class CreateCustomer {
  @IsString() @Matches(/\S/) @Length(1, 160) name!: string;
  @IsEmail() @Length(3, 254) email!: string;
}
@Controller('customers')
@UseGuards(AuthGuard)
export class CustomersController {
  constructor(private readonly db: PrismaService) {}
  @Get() list(@Req() req: TenantRequest, @Query() query: Page) {
    const { organisationId } = req.tenant;
    const match = query.q ? search(query.q) : undefined;
    return this.db.customer.findMany({
      where: {
        organisationId,
        OR: match ? [{ name: match }, { email: match }] : undefined,
      },
      ...pageArgs(query, organisationId),
    });
  }
  @Get(':id') async detail(
    @Req() req: TenantRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const row = await this.db.customer.findUnique({
      where: {
        organisationId_id: { organisationId: req.tenant.organisationId, id },
      },
    });
    if (!row) throw new NotFoundException();
    return row;
  }
  @Put(':id') async replace(
    @Req() req: TenantRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCustomer,
  ) {
    requireWrite(req.tenant);
    const [row] = await this.db.customer.updateManyAndReturn({
      where: { organisationId: req.tenant.organisationId, id },
      data: { name: dto.name, email: dto.email },
    });
    if (!row) throw new NotFoundException();
    return row;
  }
  @Post('import') importCsv(@Req() req: TenantRequest, @Body() body: Csv) {
    requireWrite(req.tenant);
    const data = records(body, ['name', 'email'], CreateCustomer).map(
      (row) => ({ ...row, organisationId: req.tenant.organisationId }),
    );
    return this.db.customer.createMany({ data });
  }
  @Post() async create(@Req() req: TenantRequest, @Body() dto: CreateCustomer) {
    requireWrite(req.tenant);
    return this.db.customer.create({
      data: {
        organisationId: req.tenant.organisationId,
        name: dto.name,
        email: dto.email,
      },
    });
  }
}
