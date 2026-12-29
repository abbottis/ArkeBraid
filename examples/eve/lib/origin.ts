// Origin binding for the Eve recipe fixture.
//
// The generated OpenAPI subset embeds the origin of the venue it was captured
// from in `servers[0].url`, and Eve falls back to that server when a connection
// declares no `baseUrl`. A stale subset could therefore silently retarget a
// request. This module refuses to run without an explicit origin and refuses an
// origin that is not the one the generated document was captured from, so a token
// is only ever attached to a request for the intended, authorised venue.
export interface OriginInputs {
  readonly envOrigin: string | undefined;
  readonly documentServers: unknown;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

// Returns a validated http(s) origin. Opaque URLs, userinfo, query strings and
// fragments are refused before anything is compared, so two invalid targets can
// never compare equal, and the rejected value is never repeated in the message.
const validatedOrigin = (value: string, label: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} must be an absolute http or https origin.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} must be an http or https origin.`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error(`${label} must not carry userinfo.`);
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error(`${label} must not carry a query or fragment.`);
  }
  if (parsed.protocol === 'http:' && !LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(`${label} must use https outside the loopback test.`);
  }
  const origin = parsed.origin;
  if (origin === 'null') {
    throw new Error(`${label} must be an http or https origin.`);
  }
  return origin;
};

const documentOrigin = (servers: unknown): string => {
  if (!Array.isArray(servers) || servers.length === 0) {
    throw new Error(
      'The generated OpenAPI document declares no server origin; regenerate the subset.',
    );
  }
  const first: unknown = servers[0];
  if (typeof first !== 'object' || first === null || !('url' in first)) {
    throw new Error(
      'The generated OpenAPI document declares no server url; regenerate the subset.',
    );
  }
  const url: unknown = first.url;
  if (typeof url !== 'string' || url.length === 0) {
    throw new Error(
      'The generated OpenAPI document declares no server url; regenerate the subset.',
    );
  }
  return validatedOrigin(url, 'The generated OpenAPI server url');
};

export const resolveOrigin = ({
  envOrigin,
  documentServers,
}: OriginInputs): string => {
  if (envOrigin === undefined || envOrigin.length === 0) {
    throw new Error(
      'ARKEBRAID_API_URL is not set; the connection refuses to fall back to the generated document origin.',
    );
  }
  const authorised = validatedOrigin(envOrigin, 'ARKEBRAID_API_URL');
  const pinned = documentOrigin(documentServers);
  if (authorised !== pinned) {
    throw new Error(
      `ARKEBRAID_API_URL "${authorised}" does not match the generated document origin "${pinned}"; regenerate the subset for the intended venue.`,
    );
  }
  return authorised;
};
