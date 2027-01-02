import { ForbiddenException, type CanActivate } from '@nestjs/common';

import { SESSION_TOKEN_ENV } from './session-token.guard';

/** For what reaches the user's files and programs: without a token (only in development) any program could ask for it. */
export class TokenRequired implements CanActivate {
  canActivate(): boolean {
    if (!process.env[SESSION_TOKEN_ENV]) throw new ForbiddenException('Projects work only in the desktop app.');
    return true;
  }
}
