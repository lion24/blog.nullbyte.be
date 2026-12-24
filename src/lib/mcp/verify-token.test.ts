import { Role } from '@prisma/client'
import { verifyMcpToken } from './verify-token'
import { prisma } from '@/lib/prisma'
import { verifyBearerToken } from '@/lib/verify-bearer-token'

jest.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: jest.fn() } } }))
jest.mock('@/lib/verify-bearer-token', () => ({ verifyBearerToken: jest.fn() }))

const mockVerifyBearerToken = verifyBearerToken as jest.Mock
const mockUserFindUnique = prisma.user.findUnique as jest.Mock
const req = {} as Request

const serviceAccount = {
  serviceAccountId: 'sa-1',
  name: 'Drafts bot',
  scopes: ['posts:read', 'posts:write'],
  createdById: 'user-1',
}

describe('verifyMcpToken', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('returns undefined without a bearer token', async () => {
    await expect(verifyMcpToken(req, undefined)).resolves.toBeUndefined()
    expect(mockVerifyBearerToken).not.toHaveBeenCalled()
  })

  it('returns undefined for an invalid token', async () => {
    mockVerifyBearerToken.mockResolvedValue(null)

    await expect(verifyMcpToken(req, 'sa_bad')).resolves.toBeUndefined()
    expect(mockVerifyBearerToken).toHaveBeenCalledWith('Bearer sa_bad')
  })

  it('returns AuthInfo with the token scopes when the creator is an admin', async () => {
    mockVerifyBearerToken.mockResolvedValue(serviceAccount)
    mockUserFindUnique.mockResolvedValue({ id: 'user-1', role: Role.ADMIN })

    await expect(verifyMcpToken(req, 'sa_good')).resolves.toEqual({
      token: 'sa_good',
      clientId: 'sa-1',
      scopes: ['posts:read', 'posts:write'],
      extra: { userId: 'user-1', serviceAccountName: 'Drafts bot' },
    })
  })

  it('rejects a token whose creator is no longer an admin', async () => {
    mockVerifyBearerToken.mockResolvedValue(serviceAccount)
    mockUserFindUnique.mockResolvedValue({ id: 'user-1', role: Role.READER })

    await expect(verifyMcpToken(req, 'sa_good')).resolves.toBeUndefined()
  })

  it('rejects a token whose creator no longer exists', async () => {
    mockVerifyBearerToken.mockResolvedValue(serviceAccount)
    mockUserFindUnique.mockResolvedValue(null)

    await expect(verifyMcpToken(req, 'sa_good')).resolves.toBeUndefined()
  })
})
