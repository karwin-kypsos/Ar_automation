import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { IsEmail, IsString, Length } from 'class-validator';
import { AuthGuard, requireWrite, TenantRequest } from '../auth/auth.guard';
import { PrismaService } from '../prisma/prisma.service';
class CreateCustomer {
  @IsString() @Length(1,160) name!: string;
  @IsEmail() @Length(3,254) email!: string;
}
@Controller('customers') @UseGuards(AuthGuard)
export class CustomersController {
  constructor(private readonly db: PrismaService) {}
  @Get() async list(@Req() req: TenantRequest) {
    return this.db.customer.findMany({where:{organisationId:req.tenant.organisationId},orderBy:{createdAt:'desc'},take:100});
  }
  @Post() async create(@Req() req: TenantRequest,@Body() dto:CreateCustomer) {
    requireWrite(req.tenant);
    return this.db.customer.create({data:{organisationId:req.tenant.organisationId,name:dto.name,email:dto.email}});
  }
}
