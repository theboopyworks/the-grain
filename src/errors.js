/** An error that maps directly onto an API response: `{ success: false, code, error, ...extra }`. */
export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }

  toJSON() {
    return { success: false, code: this.code, error: this.message, ...this.extra };
  }
}

/** Target resolves to a loopback/private/link-local address and local URLs are not allowed. */
export class BlockedUrlError extends Error {
  constructor(url) {
    super(`Blocked insecure target URL "${url}": resolves to a private/internal address`);
    this.url = url;
  }
}
