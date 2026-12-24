import { getServerSession } from "next-auth"
import { Role } from "@prisma/client"
import { authOptions } from "@/lib/auth-options"
import { ErrorCode } from "@/lib/errors"
import { verifyBearerToken } from "@/lib/verify-bearer-token"
import { prisma } from "@/lib/prisma"
import { headers } from "next/headers"
import { scopeAllows, type ServiceAccountScope } from "@/lib/service-account-scopes"
import { missingPostScopes, type PostAction, type PostPermissionContext } from "@/lib/post-permissions"

/**
 * Custom error for unauthorized access (401)
 */
export class UnauthorizedError extends Error {
  public readonly code = ErrorCode.UNAUTHORIZED

  constructor(message: string = 'Unauthorized - Authentication required') {
    super(message)
    this.name = 'UnauthorizedError'
  }
}

/**
 * Custom error for forbidden access (403)
 */
export class ForbiddenError extends Error {
  public readonly code = ErrorCode.FORBIDDEN

  constructor(message: string = 'Forbidden - Insufficient permissions') {
    super(message)
    this.name = 'ForbiddenError'
  }
}

/**
 * Require authentication - throws UnauthorizedError if not authenticated
 * Supports both session (NextAuth) and bearer token authentication
 */
export async function requireAuth() {
  // Try session authentication first
  const session = await getServerSession(authOptions)

  if (session?.user?.email) {
    return session
  }

  // Try bearer token authentication
  const headersList = await headers()
  const authHeader = headersList.get('authorization')
  
  if (authHeader) {
    const serviceAccount = await verifyBearerToken(authHeader)
    
    if (serviceAccount) {
      // Get the user who created this service account
      const user = await prisma.user.findUnique({
        where: { id: serviceAccount.createdById },
        select: { id: true, email: true, role: true, name: true, image: true }
      })
      
      if (user) {
        // Return a session-like object for compatibility
        return {
          user: {
            id: user.id,
            email: user.email,
            role: user.role,
            name: user.name,
            image: user.image,
          },
          expires: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), // 24h from now
          serviceAccount: {
            id: serviceAccount.serviceAccountId,
            name: serviceAccount.name,
            scopes: serviceAccount.scopes,
          }
        }
      }
    }
  }

  throw new UnauthorizedError()
}

/**
 * Require specific role(s) - throws UnauthorizedError or ForbiddenError
 * Supports both session (NextAuth) and bearer token authentication
 */
export async function requireRole(roles: Role[]) {
  const session = await requireAuth() // This now handles both auth methods

  if (!roles.includes(session.user.role)) {
    throw new ForbiddenError(`Required role: ${roles.join(' or ')}`)
  }

  return session
}

/**
 * Require admin role - throws UnauthorizedError or ForbiddenError
 */
export async function requireAdmin() {
  return requireRole([Role.ADMIN])
}

/**
 * Require admin role and, for service-account tokens, the given scope.
 * Interactive sessions (no serviceAccount) keep full admin access.
 */
export async function requireAdminScope(scope: ServiceAccountScope) {
  const session = await requireAdmin()

  if ('serviceAccount' in session && !scopeAllows(session.serviceAccount.scopes, scope)) {
    throw new ForbiddenError(`Missing required scope: ${scope}`)
  }

  return session
}

/**
 * Enforce the post-permission policy for the current session.
 * Throws ForbiddenError listing the missing scopes.
 */
export function assertPostPermission(
  session: Awaited<ReturnType<typeof requireAuth>>,
  action: PostAction,
  ctx: PostPermissionContext
) {
  const scopes = 'serviceAccount' in session ? session.serviceAccount.scopes : undefined
  const missing = missingPostScopes(scopes, action, ctx)

  if (missing.length > 0) {
    throw new ForbiddenError(`Missing required scope(s): ${missing.join(', ')}`)
  }
}

/**
 * `where` for a post write. Tokens without posts:publish only match drafts, so a
 * post published between the permission check and the write is left untouched
 * (Prisma raises P2025 instead).
 */
export function postWriteWhere(session: Awaited<ReturnType<typeof requireAuth>>, id: string) {
  const draftsOnly =
    'serviceAccount' in session && !scopeAllows(session.serviceAccount.scopes, 'posts:publish')
  return draftsOnly ? { id, published: false } : { id }
}

/**
 * Whether the session may create new tags/categories while writing a post.
 * Sessions can; tokens need tags:write (attaching existing ones needs only the post scopes).
 */
export function canCreateTags(session: Awaited<ReturnType<typeof requireAuth>>): boolean {
  return !('serviceAccount' in session) || scopeAllows(session.serviceAccount.scopes, 'tags:write')
}

/**
 * Whether an error is Prisma's "record to update/delete not found" (P2025).
 */
export function isRecordNotFoundError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2025'
}

/**
 * Check if user has admin role
 */
export function isAdmin(role: Role | undefined): boolean {
  return role === Role.ADMIN
}
