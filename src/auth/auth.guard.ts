import { CanActivate, ExecutionContext, Injectable, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { PrismaService } from '../prisma/prisma.service';
import { Role } from '@prisma/client';
export type TenantContext = { organisationId: string; subject: string; role: Role };
export type TenantRequest = { headers: Record<string,string|undefined>; tenant: TenantContext };
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly issuer: string;
  private readonly audience: string;
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;
  constructor(private readonly db: PrismaService) {
    const issuer = process.env.OIDC_ISSUER, audience = process.env.OIDC_AUDIENCE, uri = process.env.OIDC_JWKS_URI;
    if (!issuer || !audience || !audience.trim() || new URL(issuer).protocol !== 'https:' || !uri || new URL(uri).protocol !== 'https:') throw new Error('Configure HTTPS OIDC issuer/JWKS and audience');
    this.issuer = issuer; this.audience = audience; this.jwks = createRemoteJWKSet(new URL(uri));
  }
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<TenantRequest>();
    const auth = req.headers.authorization;
    const organisationId = req.headers['x-organisation-id'];
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) throw new UnauthorizedException();
    if (typeof organisationId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(organisationId)) throw new ForbiddenException('Select a valid organisation');
    let subject: string;
    try {
      const { payload } = await jwtVerify(auth.slice(7), this.jwks, { issuer:this.issuer, audience:this.audience, algorithms:['RS256'], requiredClaims:['exp','sub'] });
      if (typeof payload.sub !== 'string' || !payload.sub.trim()) throw new Error('missing subject');
      subject = payload.sub;
    } catch { throw new UnauthorizedException('Invalid access token'); }
    const membership = await this.db.membership.findUnique({where:{organisationId_subject:{organisationId,subject}}});
    if (!membership) throw new ForbiddenException('No membership in organisation');
    req.tenant = {organisationId,subject,role:membership.role};
    return true;
  }
}
export function requireWrite(tenant: TenantContext) {
  if (tenant.role !== Role.ADMIN && tenant.role !== Role.FINANCE) throw new ForbiddenException('Write permission required');
}
