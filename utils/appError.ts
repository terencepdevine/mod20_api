/** A problem with one field of a request: field is its path ("casting.0.prepared") */
interface FieldError {
  field: string;
  message: string;
}

/**
 * An error the API answers with on purpose: its status code and message go
 * to the client. A 400 can name the request field it is about (field), or
 * list several problems (errors), each with its field path; the response
 * then has { status, message, errors } (ApiErrorResponse in @mod20/types).
 */
class AppError extends Error {
  statusCode: number;
  status: 'fail' | 'error';
  isOperational = true;
  field?: string;
  errors?: FieldError[];

  constructor(message: string, statusCode: number, field?: string) {
    super(message);
    this.statusCode = statusCode;
    this.status = `${statusCode}`.startsWith('4') ? 'fail' : 'error';
    if (field !== undefined) this.field = field;
    Error.captureStackTrace(this, this.constructor);
  }

  /** A 400 for several problems at once: the message lists them all */
  static fromFieldErrors(errors: FieldError[]): AppError {
    const error = new AppError(errors.map((entry) => entry.message.replace(/\.$/, '')).join('. '), 400);
    error.errors = errors;
    return error;
  }

  /** Every problem this error stands for, with its field ("" for the request as a whole) */
  fieldErrors(): FieldError[] {
    return this.errors ?? [{ field: this.field ?? '', message: this.message }];
  }
}

export = AppError;
