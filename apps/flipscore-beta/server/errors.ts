/** Errors the API maps to HTTP statuses (see api.ts). */

export class NotFound extends Error {
  constructor(what: string) {
    super(`${what} not found`);
    this.name = 'NotFound';
  }
}

export class Conflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Conflict';
  }
}

/** A politeness floor or backoff says not yet. Maps to 429. */
export class TooSoon extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TooSoon';
  }
}
