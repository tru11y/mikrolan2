import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { getTenantContext } from '../../common/context/tenant-context';
import { Roles } from '../../common/decorators/roles.decorator';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import { PortalService } from './portal.service';

function requireTenantContext() {
  const ctx = getTenantContext();
  if (!ctx) {
    throw new BusinessException(
      HttpStatus.UNAUTHORIZED,
      ErrorCode.TENANT_CONTEXT_MISSING,
      'Session invalide.',
    );
  }
  return ctx;
}

@Roles(UserRole.ADMIN)
@Controller('routers/:routerId/portal')
export class PortalController {
  constructor(private readonly portal: PortalService) {}

  @Get()
  status(@Param('routerId', ParseUUIDPipe) routerId: string) {
    return this.portal.status(requireTenantContext().tenantId, routerId);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  enable(@Param('routerId', ParseUUIDPipe) routerId: string) {
    const ctx = requireTenantContext();
    return this.portal.enable(ctx.tenantId, ctx.userId, routerId);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  async disable(@Param('routerId', ParseUUIDPipe) routerId: string): Promise<void> {
    const ctx = requireTenantContext();
    await this.portal.disable(ctx.tenantId, ctx.userId, routerId);
  }
}
