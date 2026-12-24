import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Post, Req, UseGuards } from '@nestjs/common';
import { IsString, IsUUID, Length, Matches } from 'class-validator';
import { Prisma } from '@prisma/client';
import { AuthGuard, requireWrite, TenantRequest } from '../auth/auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { minorUnits, balance } from '../domain/money';
import { invoiceStatus, dateOnly } from '../domain/invoice';
class IssueInvoice {
  @IsUUID() customerId!: string;
  @IsString() @Matches(/\S/) @Length(1,80) number!: string;
  @IsString() @Matches(/^[1-9][0-9]{0,15}$/) amountMinor!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) issuedOn!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) dueOn!: string;
}
function serialize(invoice: Prisma.InvoiceGetPayload<{include:{allocations:true}}>) {
  const allocated = invoice.allocations.reduce((sum,row)=>sum+row.amountMinor,0n);
  const issuedOn = invoice.issuedOn.toISOString().slice(0,10);
  const dueOn = invoice.dueOn.toISOString().slice(0,10);
  const remaining = balance(invoice.amountMinor,allocated);
  return {id:invoice.id,customerId:invoice.customerId,number:invoice.number,currency:invoice.currency,issuedOn,dueOn,
    amountMinor:invoice.amountMinor.toString(),allocatedMinor:allocated.toString(),outstandingMinor:remaining.toString(),
    status:invoiceStatus({state:invoice.state,total:invoice.amountMinor,allocated,dueOn,today:new Date().toISOString().slice(0,10)})};
}
@Controller('invoices') @UseGuards(AuthGuard)
export class InvoicesController {
  constructor(private readonly db:PrismaService) {}
  @Get() async list(@Req() req:TenantRequest) {
    const rows=await this.db.invoice.findMany({where:{organisationId:req.tenant.organisationId},include:{allocations:true},orderBy:{createdAt:'desc'},take:100});
    return rows.map(serialize);
  }
  @Post() async create(@Req() req:TenantRequest,@Body() dto:IssueInvoice) {
    requireWrite(req.tenant);
    const organisationId=req.tenant.organisationId;
    let issuedOn:Date,dueOn:Date,amountMinor:bigint;
    try {issuedOn=dateOnly(dto.issuedOn);dueOn=dateOnly(dto.dueOn);amountMinor=minorUnits(dto.amountMinor);}
    catch(e){throw new BadRequestException((e as Error).message);}
    if(dueOn<issuedOn) throw new BadRequestException('Due date must not precede issue date');
    const customer=await this.db.customer.findUnique({where:{organisationId_id:{organisationId,id:dto.customerId}},include:{organisation:true}});
    if(!customer) throw new NotFoundException('Customer not found');
    try{
      const invoice=await this.db.invoice.create({data:{organisationId,customerId:customer.id,number:dto.number,amountMinor,currency:customer.organisation.currency,issuedOn,dueOn},include:{allocations:true}});
      return serialize(invoice);
    }catch(e){
      if(e instanceof Prisma.PrismaClientKnownRequestError && e.code==='P2002') throw new ConflictException('Invoice number already exists');
      throw e;
    }
  }
}
