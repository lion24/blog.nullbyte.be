import { protectedResourceHandler } from 'mcp-handler'
import { getFullUrl } from '@/lib/url'

/**
 * RFC 9728 Protected Resource Metadata for the MCP server, advertised by
 * `withMcpAuth` in its 401 `WWW-Authenticate` challenge.
 *
 * There is no OAuth authorization server: the MCP endpoint takes static
 * service-account bearer tokens, so `authorization_servers` is empty.
 * `resource` is the MCP endpoint (the handler would otherwise use the bare
 * origin). It comes from the configured site URL, not request headers, so a
 * forged X-Forwarded-Host can't end up in this cacheable response.
 */
export function GET(req: Request) {
  return protectedResourceHandler({
    authServerUrls: [],
    resourceUrl: getFullUrl('/api/admin/mcp'),
  })(req)
}
