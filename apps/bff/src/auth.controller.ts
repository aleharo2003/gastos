import { Controller, Get, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { PublicIdentity, PublicPersonalSpace } from './auth-public.dto.js';
import { AuthService } from './auth.service.js';

@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'No autenticado' })
@Controller('api')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('personal-space')
  @ApiCreatedResponse({ type: PublicPersonalSpace })
  async personalSpace(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<PublicPersonalSpace> {
    return this.respond(request, response, token => this.auth.getPersonalSpace(token));
  }

  @Get('me')
  @ApiOkResponse({ type: PublicIdentity })
  async me(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<PublicIdentity> {
    return this.respond(request, response, token => this.auth.getMe(token));
  }

  private async respond<T>(request: Request, response: Response, load: (token: string) => Promise<T>): Promise<T> {
    response.setHeader('Cache-Control', 'no-store');
    try {
      const count = request.rawHeaders.filter((value, i) => i % 2 === 0 && value.toLowerCase() === 'authorization').length;
      const header = request.headers.authorization;
      const parts = typeof header === 'string' ? header.trim().split(/\s+/) : [];
      if (count !== 1 || parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') throw new UnauthorizedException('No autenticado');
      return await load(parts[1]);
    } catch (error) {
      if (error instanceof UnauthorizedException) response.setHeader('WWW-Authenticate', 'Bearer');
      throw error;
    }
  }
}
