/** Matches generated tokens: nc_pat_ + 24 random bytes as base64url (32 chars). */
export const ADMIN_TOKEN_PATTERN = /^nc_pat_[A-Za-z0-9_-]{32,}$/;

export function assertAdminTokenFormat(token: string, label = 'admin token'): void {
  if (!ADMIN_TOKEN_PATTERN.test(token)) {
    throw new Error(
      `Invalid ${label}: must match ${ADMIN_TOKEN_PATTERN.source} (nc_pat_ prefix with sufficient entropy)`,
    );
  }
}