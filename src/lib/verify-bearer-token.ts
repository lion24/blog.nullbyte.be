import 'server-only'
import { prisma } from './prisma'
import {
  extractBearerToken,
  verifyServiceAccountToken,
  isValidTokenFormat,
  computeTokenLookup,
} from './service-account-tokens'

export interface ServiceAccountAuth {
  serviceAccountId: string
  name: string
  scopes: string[]
  createdById: string
}

const accountSelect = {
  id: true,
  name: true,
  tokenHash: true,
  scopes: true,
  createdById: true,
} as const

/**
 * Verify a bearer token from the Authorization header
 * Returns service account details if valid, null otherwise
 *
 * Looks the account up by `tokenLookup` (SHA-256 of the token) and still
 * bcrypt-verifies it. Accounts created before `tokenLookup` existed have it
 * null: only when the lookup finds no row are those scanned, and a match
 * backfills its `tokenLookup` so the scan shrinks over time.
 *
 * Also updates the lastUsedAt timestamp for the service account
 */
export async function verifyBearerToken(
  authHeader: string | null
): Promise<ServiceAccountAuth | null> {
  // Extract token from header
  const token = extractBearerToken(authHeader)
  if (!token) {
    return null
  }
  
  // Quick format validation before database lookup
  if (!isValidTokenFormat(token)) {
    return null
  }
  
  try {
    const tokenLookup = computeTokenLookup(token)

    const indexed = await prisma.serviceAccount.findUnique({
      where: { tokenLookup },
      select: { ...accountSelect, revoked: true },
    })

    // A lookup hit decides the outcome: never fall through to the legacy scan
    if (indexed) {
      if (indexed.revoked || !(await verifyServiceAccountToken(token, indexed.tokenHash))) {
        return null
      }
      return authenticated(indexed, { lastUsedAt: new Date() })
    }

    // Legacy accounts without a tokenLookup: we need to check each hash
    const legacyAccounts = await prisma.serviceAccount.findMany({
      where: { revoked: false, tokenLookup: null },
      select: accountSelect,
    })
    
    for (const account of legacyAccounts) {
      if (await verifyServiceAccountToken(token, account.tokenHash)) {
        // Awaited (unlike lastUsedAt): if a serverless instance froze before it ran,
        // the account would stay in this scan forever.
        await prisma.serviceAccount
          .update({ where: { id: account.id }, data: { tokenLookup } })
          .catch((error) => console.error('Failed to backfill service account tokenLookup:', error))
        return authenticated(account, { lastUsedAt: new Date() })
      }
    }
    
    // No matching token found
    return null
  } catch (error) {
    console.error('Error verifying bearer token:', error)
    return null
  }
}

function authenticated(
  account: { id: string; name: string; scopes: string[]; createdById: string },
  update: { lastUsedAt: Date }
): ServiceAccountAuth {
  // Fire-and-forget, non-blocking
  prisma.serviceAccount
    .update({ where: { id: account.id }, data: update })
    .catch((error) => {
      console.error('Failed to update service account after authentication:', error)
    })

  return {
    serviceAccountId: account.id,
    name: account.name,
    scopes: account.scopes,
    createdById: account.createdById,
  }
}

/**
 * Check if a service account has a specific scope
 */
export function hasScope(
  serviceAccount: ServiceAccountAuth,
  requiredScope: string
): boolean {
  return serviceAccount.scopes.includes(requiredScope)
}

/**
 * Check if a service account has all of the required scopes
 */
export function hasAllScopes(
  serviceAccount: ServiceAccountAuth,
  requiredScopes: string[]
): boolean {
  return requiredScopes.every((scope) => serviceAccount.scopes.includes(scope))
}

/**
 * Check if a service account has any of the required scopes
 */
export function hasAnyScope(
  serviceAccount: ServiceAccountAuth,
  requiredScopes: string[]
): boolean {
  return requiredScopes.some((scope) => serviceAccount.scopes.includes(scope))
}
