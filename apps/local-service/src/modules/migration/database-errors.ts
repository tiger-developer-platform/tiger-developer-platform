import { applyDecorators, BadGatewayException, HttpException, Injectable, UseInterceptors, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { catchError, throwError, type Observable } from 'rxjs';

import { errorText } from '../database/drivers/transaction-sessions.service';

/** Shows what the database said, instead of "Internal server error". */
@Injectable()
class DatabaseErrorsInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(catchError((error: unknown) => throwError(() => (error instanceof HttpException ? error : new BadGatewayException(errorText(error))))));
  }
}

export const DatabaseErrors = () => applyDecorators(UseInterceptors(DatabaseErrorsInterceptor));
