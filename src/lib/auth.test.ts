import { getServerSession } from 'next-auth'
import { Role } from '@prisma/client'
import {
  requireAuth,
  requireRole,
  requireAdmin,
  requireAdminScope,
  assertPostPermission,
  isAdmin,
  UnauthorizedError,
  ForbiddenError,
} from './auth'
import { ErrorCode } from './errors'

// Mock next-auth
jest.mock('next-auth', () => ({
  getServerSession: jest.fn(),
}))

// Mock Next.js headers
jest.mock('next/headers', () => ({
  headers: jest.fn(),
}))

// Mock prisma
jest.mock('./prisma', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
    },
  },
}))

// Mock bearer token verification
jest.mock('./verify-bearer-token', () => ({
  verifyBearerToken: jest.fn(),
}))

// Import mocked modules
import { headers } from 'next/headers'
import { prisma } from './prisma'
import { verifyBearerToken } from './verify-bearer-token'

const mockGetServerSession = getServerSession as jest.MockedFunction<typeof getServerSession>
const mockHeaders = headers as jest.MockedFunction<typeof headers>
const mockVerifyBearerToken = verifyBearerToken as jest.MockedFunction<typeof verifyBearerToken>
const mockUserFindUnique = prisma.user.findUnique as jest.Mock

const adminSession = {
  user: { id: 'user-1', email: 'admin@example.com', name: 'Admin User', role: Role.ADMIN },
  expires: '2024-12-31',
}

/** Authenticate the next request with a service-account token holding `scopes`. */
function useBearerToken(scopes: string[]) {
  mockGetServerSession.mockResolvedValue(null)
  mockHeaders.mockResolvedValue({
    get: jest.fn((name: string) => (name === 'authorization' ? 'Bearer sa_test' : null)),
  } as unknown as Awaited<ReturnType<typeof headers>>)
  mockVerifyBearerToken.mockResolvedValue({
    serviceAccountId: 'sa-1',
    name: 'Agent',
    scopes,
    createdById: 'user-1',
  })
  mockUserFindUnique.mockResolvedValue({
    id: 'user-1',
    email: 'admin@example.com',
    role: Role.ADMIN,
    name: 'Admin User',
    image: null,
  })
}

describe('Auth Utilities', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    // Default mock for headers - it returns a Promise that resolves to a Headers-like object
    mockHeaders.mockResolvedValue({
      get: jest.fn().mockReturnValue(null),
    } as unknown as Awaited<ReturnType<typeof headers>>)
  })

  describe('UnauthorizedError', () => {
    it('should create error with correct code and default message', () => {
      const error = new UnauthorizedError()
      expect(error.code).toBe(ErrorCode.UNAUTHORIZED)
      expect(error.message).toBeDefined()
    })

    it('should create error with custom message', () => {
      const error = new UnauthorizedError('Custom message')
      expect(error.name).toBe('UnauthorizedError')
      expect(error.code).toBe(ErrorCode.UNAUTHORIZED)
      expect(error.message).toBe('Custom message')
    })
  })

  describe('ForbiddenError', () => {
    it('should create error with correct code and default message', () => {
      const error = new ForbiddenError()
      expect(error.code).toBe(ErrorCode.FORBIDDEN)
      expect(error.message).toBeDefined()
    })

    it('should create error with custom message', () => {
      const error = new ForbiddenError('Custom message')
      expect(error.name).toBe('ForbiddenError')
      expect(error.code).toBe(ErrorCode.FORBIDDEN)
      expect(error.message).toBe('Custom message')
    })
  })

  describe('requireAuth', () => {
    it('should return session when user is authenticated', async () => {
      const mockSession = {
        user: {
          email: 'test@example.com',
          name: 'Test User',
          role: Role.READER,
        },
        expires: '2024-12-31',
      }

      mockGetServerSession.mockResolvedValue(mockSession)

      const result = await requireAuth()
      expect(result).toEqual(mockSession)
    })

    it('should throw UnauthorizedError when session is null', async () => {
      mockGetServerSession.mockResolvedValue(null)

      const error = await requireAuth().catch(e => e)
      expect(error).toBeInstanceOf(UnauthorizedError)
      expect(error.code).toBe(ErrorCode.UNAUTHORIZED)
      expect(error.message).toBeDefined()
    })

    it('should throw UnauthorizedError when user email is missing', async () => {
      const mockSession = {
        user: {
          name: 'Test User',
        },
        expires: '2024-12-31',
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      mockGetServerSession.mockResolvedValue(mockSession as any)

      await expect(requireAuth()).rejects.toThrow(UnauthorizedError)
    })
  })

  describe('requireRole', () => {
    it('should return session when user has required role', async () => {
      const mockSession = {
        user: {
          email: 'admin@example.com',
          name: 'Admin User',
          role: Role.ADMIN,
        },
        expires: '2024-12-31',
      }

      mockGetServerSession.mockResolvedValue(mockSession)

      const result = await requireRole([Role.ADMIN])
      expect(result).toEqual(mockSession)
    })

    it('should return session when user has one of multiple required roles', async () => {
      const mockSession = {
        user: {
          email: 'reader@example.com',
          name: 'Reader User',
          role: Role.READER,
        },
        expires: '2024-12-31',
      }

      mockGetServerSession.mockResolvedValue(mockSession)

      const result = await requireRole([Role.ADMIN, Role.READER])
      expect(result).toEqual(mockSession)
    })

    it('should throw UnauthorizedError when session is null', async () => {
      mockGetServerSession.mockResolvedValue(null)

      await expect(requireRole([Role.ADMIN])).rejects.toThrow(UnauthorizedError)
    })

    it('should throw ForbiddenError when user does not have required role', async () => {
      const mockSession = {
        user: {
          email: 'reader@example.com',
          name: 'Reader User',
          role: Role.READER,
        },
        expires: '2024-12-31',
      }

      mockGetServerSession.mockResolvedValue(mockSession)

      const error = await requireRole([Role.ADMIN]).catch(e => e)
      expect(error).toBeInstanceOf(ForbiddenError)
      expect(error.code).toBe(ErrorCode.FORBIDDEN)
      expect(error.message).toBeDefined()
    })

    it('should include multiple roles in error message', async () => {
      const mockSession = {
        user: {
          email: 'user@example.com',
          name: 'User',
          role: 'OTHER_ROLE' as Role,
        },
        expires: '2024-12-31',
      }

      mockGetServerSession.mockResolvedValue(mockSession)

      const error = await requireRole([Role.ADMIN, Role.READER]).catch(e => e)
      expect(error).toBeInstanceOf(ForbiddenError)
      expect(error.code).toBe(ErrorCode.FORBIDDEN)
      expect(error.message).toContain('ADMIN')
      expect(error.message).toContain('READER')
    })
  })

  describe('requireAdmin', () => {
    it('should return session when user is admin', async () => {
      const mockSession = {
        user: {
          email: 'admin@example.com',
          name: 'Admin User',
          role: Role.ADMIN,
        },
        expires: '2024-12-31',
      }

      mockGetServerSession.mockResolvedValue(mockSession)

      const result = await requireAdmin()
      expect(result).toEqual(mockSession)
    })

    it('should throw UnauthorizedError when session is null', async () => {
      mockGetServerSession.mockResolvedValue(null)

      await expect(requireAdmin()).rejects.toThrow(UnauthorizedError)
    })

    it('should throw ForbiddenError when user is not admin', async () => {
      const mockSession = {
        user: {
          email: 'reader@example.com',
          name: 'Reader User',
          role: Role.READER,
        },
        expires: '2024-12-31',
      }

      mockGetServerSession.mockResolvedValue(mockSession)

      const error = await requireAdmin().catch(e => e)
      expect(error).toBeInstanceOf(ForbiddenError)
      expect(error.code).toBe(ErrorCode.FORBIDDEN)
      expect(error.message).toBeDefined()
    })
  })

  describe('requireAdminScope', () => {
    it('returns an interactive admin session without checking scopes', async () => {
      mockGetServerSession.mockResolvedValue(adminSession)

      await expect(requireAdminScope('admin:full')).resolves.toEqual(adminSession)
    })

    it('returns the session when the token has the scope', async () => {
      useBearerToken(['posts:read'])

      const session = await requireAdminScope('posts:read')
      expect(session).toHaveProperty('serviceAccount.id', 'sa-1')
    })

    it('throws ForbiddenError naming the scope when the token lacks it', async () => {
      useBearerToken(['posts:read'])

      const error = await requireAdminScope('posts:write').catch(e => e)
      expect(error).toBeInstanceOf(ForbiddenError)
      expect(error.message).toContain('posts:write')
    })

    it('accepts admin:full for any scope', async () => {
      useBearerToken(['admin:full'])

      await expect(requireAdminScope('posts:delete')).resolves.toHaveProperty('serviceAccount')
    })

    it('still rejects a token whose creator is no longer an admin', async () => {
      useBearerToken(['admin:full'])
      mockUserFindUnique.mockResolvedValue({
        id: 'user-1',
        email: 'admin@example.com',
        role: Role.READER,
        name: 'Former Admin',
        image: null,
      })

      await expect(requireAdminScope('posts:read')).rejects.toThrow(ForbiddenError)
    })
  })

  describe('assertPostPermission', () => {
    it('allows anything for an interactive session', () => {
      expect(() =>
        assertPostPermission(adminSession, 'update', { currentlyPublished: true, willBePublished: false })
      ).not.toThrow()
    })

    it('rejects a drafts-only token publishing a post, listing the missing scope', async () => {
      useBearerToken(['posts:read', 'posts:write'])
      const session = await requireAdminScope('posts:write')

      expect(() => assertPostPermission(session, 'create', { willBePublished: true })).toThrow(ForbiddenError)
      expect(() => assertPostPermission(session, 'create', { willBePublished: true })).toThrow(/posts:publish/)
      expect(() => assertPostPermission(session, 'create', { willBePublished: false })).not.toThrow()
    })

    it('allows admin:full tokens', async () => {
      useBearerToken(['admin:full'])
      const session = await requireAdminScope('posts:write')

      expect(() => assertPostPermission(session, 'delete', { currentlyPublished: true })).not.toThrow()
    })
  })

  describe('isAdmin', () => {
    it('should return true for admin role', () => {
      expect(isAdmin(Role.ADMIN)).toBe(true)
    })

    it('should return false for non-admin role', () => {
      expect(isAdmin(Role.READER)).toBe(false)
    })

    it('should return false for undefined', () => {
      expect(isAdmin(undefined)).toBe(false)
    })
  })
})
