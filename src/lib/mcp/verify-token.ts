import 'server-only'
import { Role } from '@prisma/client'
import type { AuthInfo } from '@modelcontextprotocol/server'
import { prisma } from '@/lib/prisma'
import { verifyBearerToken } from '@/lib/verify-bearer-token'

/**
 * Verify a service-account bearer token for the MCP endpoint.
 * Bearer-only: session cookies are never consulted. Mirrors `requireAdmin`:
 * the token's creator must still be an ADMIN.
 */
export async function verifyMcpToken(
  _req: Request,
  bearerToken?: string
): Promise<AuthInfo | undefined> {
  if (!bearerToken) return undefined

  const serviceAccount = await verifyBearerToken(`Bearer ${bearerToken}`)
  if (!serviceAccount) return undefined

  const user = await prisma.user.findUnique({
    where: { id: serviceAccount.createdById },
    select: { id: true, role: true },
  })
  if (!user || user.role !== Role.ADMIN) return undefined

  return {
    token: bearerToken,
    clientId: serviceAccount.serviceAccountId,
    scopes: serviceAccount.scopes,
    extra: {
      userId: user.id,
      serviceAccountName: serviceAccount.name,
    },
  }
}
