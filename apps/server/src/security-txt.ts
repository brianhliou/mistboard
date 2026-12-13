// /.well-known/security.txt (RFC 9116): where to report a vulnerability.
//
// The contacts match SECURITY.md: the site's public support address and a
// private GitHub security advisory. Expires is computed per request, 364 days
// out from the start of the current UTC day, so the file never lapses and stays
// under the RFC's one-year recommendation. Its contents live in code, so a
// contact change is a reviewed commit rather than a date someone has to renew.

export const SECURITY_TXT_PATH = '/.well-known/security.txt';

const SECURITY_CONTACT_EMAIL = 'contact@mistboard.com';
const SECURITY_ADVISORY_URL = 'https://github.com/brianhliou/mistboard/security/advisories/new';
const SECURITY_POLICY_URL = 'https://github.com/brianhliou/mistboard/blob/main/SECURITY.md';
const EXPIRES_AFTER_DAYS = 364;
const DAY_MS = 24 * 60 * 60 * 1000;

export function isSecurityTxtRequest(pathname: string): boolean {
  return pathname === SECURITY_TXT_PATH;
}

export function securityTxt(publicHost: string, now: Date = new Date()): string {
  const startOfDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const expires = new Date(startOfDay + EXPIRES_AFTER_DAYS * DAY_MS).toISOString();
  const host = publicHost.replace(/\/+$/, '');
  return [
    `Contact: mailto:${SECURITY_CONTACT_EMAIL}`,
    `Contact: ${SECURITY_ADVISORY_URL}`,
    `Expires: ${expires}`,
    'Preferred-Languages: en',
    `Canonical: ${host}${SECURITY_TXT_PATH}`,
    `Policy: ${SECURITY_POLICY_URL}`,
    '',
  ].join('\n');
}
