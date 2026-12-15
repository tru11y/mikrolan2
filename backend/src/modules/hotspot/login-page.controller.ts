import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import type { FastifyReply } from 'fastify';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ErrorCode } from '../../common/error-codes';
import { BusinessException } from '../../common/exceptions/business.exception';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import {
  deployLoginPageSchema,
  previewLoginPageQuerySchema,
  type DeployLoginPageDto,
  type PreviewLoginPageQueryDto,
} from './dto/hotspot.schemas';
import { LoginPageService } from './login-page.service';

@Controller('routers/:id/hotspot/login-page')
export class LoginPageController {
  constructor(private readonly loginPage: LoginPageService) {}

  @Get()
  status(@Param('id', ParseUUIDPipe) id: string) {
    return this.loginPage.status(id);
  }

  @Get('preview')
  preview(
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodValidationPipe(previewLoginPageQuerySchema)) query: PreviewLoginPageQueryDto,
  ) {
    return this.loginPage.preview(id, query);
  }

  @Put()
  @Roles(UserRole.ADMIN)
  deploy(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(deployLoginPageSchema)) dto: DeployLoginPageDto,
  ) {
    return this.loginPage.deploy(id, dto);
  }

  @Delete()
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  async restore(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.loginPage.restore(id);
  }
}

const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
};

/**
 * Point de retrait du routeur : il télécharge ici les fichiers de la page que
 * son opérateur vient de publier. Le jeton (192 bits) ne vit que le temps du
 * téléchargement et chaque fichier n'est remis qu'une fois.
 */
@Public()
@Controller('public/login-pages')
export class LoginPageDownloadController {
  constructor(private readonly loginPage: LoginPageService) {}

  @Get(':token/:file')
  download(
    @Param('token') token: string,
    @Param('file') file: string,
    @Res() reply: FastifyReply,
  ): void {
    const content = this.loginPage.take(token, file);
    if (content === null) {
      throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.PORTAL_NOT_FOUND, 'Introuvable.');
    }
    void reply
      .header('content-type', CONTENT_TYPES[file.split('.').pop() ?? ''] ?? 'application/octet-stream')
      .header('cache-control', 'no-store')
      .send(content);
  }
}
