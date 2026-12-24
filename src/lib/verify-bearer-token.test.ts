import { createHash } from 'crypto'
import { verifyBearerToken } from './verify-bearer-token'
import { prisma } from './prisma'
import { generateServiceAccountToken } from './service-account-tokens'

jest.mock('./prisma', () => ({
  prisma: {
    serviceAccount: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn() },
  },
}))

const mockFindUnique = prisma.serviceAccount.findUnique as jest.Mock
const mockFindMany = prisma.serviceAccount.findMany as jest.Mock
const mockUpdate = prisma.serviceAccount.update as jest.Mock

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

function account(id: string, tokenHash: string, revoked = false) {
  return { id, name: `Account ${id}`, tokenHash, scopes: ['posts:read'], createdById: 'user-1', revoked }
}

describe('verifyBearerToken', () => {
  let token: string
  let tokenHash: string
  let otherHash: string

  beforeAll(async () => {
    ;({ token, tokenHash } = await generateServiceAccountToken())
    ;({ tokenHash: otherHash } = await generateServiceAccountToken())
  })

  beforeEach(() => {
    jest.clearAllMocks()
    mockUpdate.mockResolvedValue({})
  })

  it('authenticates via tokenLookup without scanning other accounts', async () => {
    mockFindUnique.mockResolvedValue(account('sa-1', tokenHash))

    const result = await verifyBearerToken(`Bearer ${token}`)

    expect(result).toEqual({ serviceAccountId: 'sa-1', name: 'Account sa-1', scopes: ['posts:read'], createdById: 'user-1' })
    expect(mockFindUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { tokenLookup: sha256(token) } }))
    expect(mockFindMany).not.toHaveBeenCalled()
    expect(mockUpdate).toHaveBeenCalledWith({ where: { id: 'sa-1' }, data: { lastUsedAt: expect.any(Date) } })
  })

  it('rejects a revoked account found by tokenLookup, without falling back to the scan', async () => {
    mockFindUnique.mockResolvedValue(account('sa-1', tokenHash, true))
    mockFindMany.mockResolvedValue([account('sa-1', tokenHash)])

    expect(await verifyBearerToken(`Bearer ${token}`)).toBeNull()
    expect(mockFindMany).not.toHaveBeenCalled()
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('rejects a tokenLookup hit whose bcrypt hash does not match, without falling back to the scan', async () => {
    mockFindUnique.mockResolvedValue(account('sa-1', otherHash))
    mockFindMany.mockResolvedValue([account('sa-2', tokenHash)])

    expect(await verifyBearerToken(`Bearer ${token}`)).toBeNull()
    expect(mockFindMany).not.toHaveBeenCalled()
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('falls back to scanning legacy accounts and backfills tokenLookup on a match', async () => {
    mockFindUnique.mockResolvedValue(null)
    mockFindMany.mockResolvedValue([account('sa-old', otherHash), account('sa-legacy', tokenHash)])

    const result = await verifyBearerToken(`Bearer ${token}`)

    expect(result?.serviceAccountId).toBe('sa-legacy')
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { revoked: false, tokenLookup: null } })
    )
    // The backfill is awaited on its own; lastUsedAt stays fire-and-forget
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: 'sa-legacy' },
      data: { tokenLookup: sha256(token) },
    })
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: 'sa-legacy' },
      data: { lastUsedAt: expect.any(Date) },
    })
  })

  it('returns null when no legacy account matches', async () => {
    mockFindUnique.mockResolvedValue(null)
    mockFindMany.mockResolvedValue([account('sa-old', otherHash)])

    expect(await verifyBearerToken(`Bearer ${token}`)).toBeNull()
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('rejects a malformed token before touching the database', async () => {
    expect(await verifyBearerToken('Bearer sa_short')).toBeNull()
    expect(mockFindUnique).not.toHaveBeenCalled()
  })
})
