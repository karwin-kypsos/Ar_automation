import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard, IdentityRequest } from './auth.guard';
import { PrismaService } from '../prisma/prisma.service';

@Controller('me')
@UseGuards(AccessTokenGuard)
export class OrganisationsController {
  constructor(private readonly db: PrismaService) {}

  // The user needs this list before they can select a tenant.
  @Get('organisations')
  async list(@Req() req: IdentityRequest) {
    const memberships = await this.db.membership.findMany({
      where: { subject: req.subject },
      select: {
        role: true,
        organisation: { select: { id: true, name: true, currency: true } },
      },
      orderBy: [{ organisation: { name: 'asc' } }, { organisationId: 'asc' }],
    });
    return memberships.map(({ organisation, role }) => ({
      ...organisation,
      role,
    }));
  }
}
