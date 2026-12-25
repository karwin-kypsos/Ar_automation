import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { PrismaService } from '../prisma/prisma.service';
import { Role } from '@prisma/client';
export type TenantContext = {
  organisationId: string;
  subject: string;
  role: Role;
};
export type IdentityRequest = {
  headers: Record<string, string | undefined>;
  subject: string;
};
export type TenantRequest = IdentityRequest & { tenant: TenantContext };
@Injectable()
export class TokenVerifier {
  private readonly issuer: string;
  private readonly audience: string;
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;
  constructor() {
    const issuer = process.env.OIDC_ISSUER,
      audience = process.env.OIDC_AUDIENCE,
      uri = process.env.OIDC_JWKS_URI;
    if (
      !issuer ||
      !audience ||
      !audience.trim() ||
      new URL(issuer).protocol !== 'https:' ||
      !uri ||
      new URL(uri).protocol !== 'https:'
    )
      throw new Error('Configure HTTPS OIDC issuer/JWKS and audience');
    this.issuer = issuer;
    this.audience = audience;
    this.jwks = createRemoteJWKSet(new URL(uri));
  }
  async subject(auth: string | undefined) {
    if (typeof auth !== 'string' || !auth.startsWith('Bearer '))
      throw new UnauthorizedException();

    try {
      const { payload } = await jwtVerify(auth.slice(7), this.jwks, {
        issuer: this.issuer,
        audience: this.audience,
        algorithms: ['RS256'],
        requiredClaims: ['exp', 'sub'],
      });
      if (typeof payload.sub !== 'string' || !payload.sub.trim())
        throw new Error('missing subject');
      return payload.sub;
    } catch {
      throw new UnauthorizedException('Invalid access token');
    }
  }
}
@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(private readonly verifier: TokenVerifier) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<IdentityRequest>();
    req.subject = await this.verifier.subject(req.headers.authorization);
    return true;
  }
}
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly db: PrismaService,
    private readonly access: AccessTokenGuard,
  ) {}
  async canActivate(ctx: ExecutionContext) {
    await this.access.canActivate(ctx);
    const req = ctx.switchToHttp().getRequest<TenantRequest>();
    const { subject } = req;
    const organisationId = req.headers['x-organisation-id'];
    if (
      typeof organisationId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        organisationId,
      )
    )
      throw new ForbiddenException('Select a valid organisation');
    const membership = await this.db.membership.findUnique({
      where: { organisationId_subject: { organisationId, subject } },
    });
    if (!membership)
      throw new ForbiddenException('No membership in organisation');
    req.tenant = { organisationId, subject, role: membership.role };
    return true;
  }
}
export function requireWrite(tenant: TenantContext) {
  if (tenant.role !== Role.ADMIN && tenant.role !== Role.FINANCE)
    throw new ForbiddenException('Write permission required');
}
