import { createMcpHandler, withMcpAuth } from 'mcp-handler'
import { registerBlogTools } from '@/lib/mcp/blog-tools'
import { verifyMcpToken } from '@/lib/mcp/verify-token'

/**
 * Remote MCP server for blog post management.
 * Bearer-token only (service accounts); session cookies are ignored, and every
 * tool enforces the token's scopes.
 */
const handler = createMcpHandler(registerBlogTools, {
  serverInfo: { name: 'nullbyte-blog', version: '1.0.0' },
})

const authHandler = withMcpAuth(handler, verifyMcpToken, { required: true })

export { authHandler as GET, authHandler as POST }
