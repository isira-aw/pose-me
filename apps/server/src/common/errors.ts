import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';

/** Business rule failure shown to the user as is. */
export class BusinessError extends HttpException {
  constructor(message: string, status = HttpStatus.UNPROCESSABLE_ENTITY) {
    super({ statusCode: status, message }, status);
  }
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private log = new Logger('Error');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    const req = host.switchToHttp().getRequest();
    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      return res.status(exception.getStatus()).json(typeof body === 'string' ? { statusCode: exception.getStatus(), message: body } : body);
    }
    const pg = exception as { code?: string; detail?: string; constraint?: string };
    if (pg?.code === '23505') {
      const field = pg.detail?.match(/\((.+?)\)=/)?.[1] ?? 'value';
      return res.status(409).json({ statusCode: 409, message: `That ${field.replace(/_/g, ' ')} is already in use` });
    }
    if (pg?.code === '23503') {
      return res.status(409).json({ statusCode: 409, message: 'This record is linked to other records' });
    }
    this.log.error(`${req.method} ${req.url}`, exception instanceof Error ? exception.stack : String(exception));
    return res.status(500).json({ statusCode: 500, message: 'Unexpected server error' });
  }
}
