/** Base application error with a stable machine-readable code. */
export class AppError extends Error {
  static status_code = 500;
  static code = 'INTERNAL_ERROR';

  constructor(message, { status_code, code, details } = {}) {
    super(message || 'Unexpected error');
    this.name = this.constructor.name;
    this.message = message || 'Unexpected error';
    this.status_code = status_code ?? this.constructor.status_code;
    this.code = code ?? this.constructor.code;
    this.details = details || {};
  }
}

const make = (name, status_code, code) => {
  const cls = class extends AppError {
    static status_code = status_code;
    static code = code;
  };
  Object.defineProperty(cls, 'name', { value: name });
  return cls;
};

export const BadRequestError = make('BadRequestError', 400, 'BAD_REQUEST');
export const ValidationAppError = make('ValidationAppError', 422, 'VALIDATION_ERROR');
export const UnauthorizedError = make('UnauthorizedError', 401, 'UNAUTHORIZED');
export const ForbiddenError = make('ForbiddenError', 403, 'FORBIDDEN');
export const NotFoundError = make('NotFoundError', 404, 'NOT_FOUND');
export const ConflictError = make('ConflictError', 409, 'CONFLICT');
export const RateLimitError = make('RateLimitError', 429, 'RATE_LIMITED');
export const IntegrationNotConfiguredError = make(
  'IntegrationNotConfiguredError',
  503,
  'INTEGRATION_NOT_CONFIGURED',
);
export const InvalidStateTransitionError = make(
  'InvalidStateTransitionError',
  409,
  'INVALID_STATE_TRANSITION',
);
export const OtpError = make('OtpError', 400, 'OTP_INVALID');
export const OtpExpiredError = make('OtpExpiredError', 400, 'OTP_EXPIRED');
export const PaymentVerificationError = make(
  'PaymentVerificationError',
  400,
  'PAYMENT_VERIFICATION_FAILED',
);
export const DriverNotEligibleError = make('DriverNotEligibleError', 409, 'DRIVER_NOT_ELIGIBLE');

/** Stable codes for plain HTTP errors that do not originate from AppError. */
export const HTTP_CODES = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  422: 'VALIDATION_ERROR',
  429: 'RATE_LIMITED',
};
