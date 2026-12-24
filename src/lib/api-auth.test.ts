import { getServerSession } from 'next-auth'
import { requireAdminAuth } from './api-auth'
import { prisma } from './prisma'
import { verifyBearerToken } from './verify-bearer-token'

jest.mock('next-auth', () => ({ getServerSession: jest.fn() }))
jest.mock('./prisma', () => ({ prisma: { user: { findUnique: jest.fn() } } }))
jest.mock('./verify-bearer-token', () => ({ verifyBearerToken: jest.fn() }))

const mockGetServerSession = getServerSession as jest.Mock
const mockUserFindUnique = prisma.user.findUnique as jest.Mock
const mockVerifyBearerToken = verifyBearerToken as jest.Mock

const admin = { id: 'user-1', email: 'admin@example.com', role: 'ADMIN' }

function request(authorization: string | null = null) {
  return {
    headers: { get: (name: string) => (name.toLowerCase() === 'authorization' ? authorization : null) },
  } as unknown as Request
}

const bearerRequest = () => request('Bearer sa_test')

function useToken(scopes: string[]) {
  mockGetServerSession.mockResolvedValue(null)
  mockVerifyBearerToken.mockResolvedValue({
    serviceAccountId: 'sa-1',
    name: 'Agent',
    scopes,
    createdById: admin.id,
  })
  mockUserFindUnique.mockResolvedValue(admin)
}

describe('requireAdminAuth', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('accepts an admin browser session', async () => {
    mockGetServerSession.mockResolvedValue({ user: { email: admin.email } })
    mockUserFindUnique.mockResolvedValue(admin)

    await expect(requireAdminAuth(request())).resolves.toMatchObject({ method: 'session' })
  })

  it('rejects a bearer token without admin:full', async () => {
    useToken(['posts:read', 'posts:write', 'posts:publish', 'posts:delete'])

    await expect(requireAdminAuth(bearerRequest())).rejects.toThrow('Forbidden')
  })

  it('accepts a bearer token with admin:full', async () => {
    useToken(['admin:full'])

    await expect(requireAdminAuth(bearerRequest())).resolves.toMatchObject({ method: 'bearer-token' })
  })
})
