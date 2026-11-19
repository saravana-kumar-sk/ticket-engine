export class DomainError extends Error {
  constructor(message, statusCode = 400, details = undefined) {
    super(message);
    this.name = 'DomainError';
    this.statusCode = statusCode;
    this.details = details;
  }
}
