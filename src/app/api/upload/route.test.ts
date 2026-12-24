/**
 * Auth for /api/upload, using the real `@/lib/auth`. handleUpload is mocked to
 * behave like Vercel Blob's: it calls onBeforeGenerateToken only for token
 * requests, and onUploadCompleted for the (cookie-less) completion callback.
 */
import { getServerSession } from 'next-auth'
import { headers } from 'next/headers'
import { Role } from '@prisma/client'
import { handleUpload } from '@vercel/blob/client'
import { POST } from './route'
import { verifyBearerToken } from '@/lib/verify-bearer-token'
import { prisma } from '@/lib/prisma'
import { ErrorCode } from '@/lib/errors'

jest.mock('next-auth', () => ({ getServerSession: jest.fn() }))
jest.mock('next/headers', () => ({ headers: jest.fn() }))
jest.mock('@/lib/verify-bearer-token', () => ({ verifyBearerToken: jest.fn() }))
jest.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: jest.fn() } } }))
jest.mock('@vercel/blob/client', () => ({ handleUpload: jest.fn() }))

const mockHandleUpload = handleUpload as jest.Mock
type Options = Parameters<typeof handleUpload>[0]

const tokenRequestBody = {
  type: 'blob.generate-client-token',
  payload: { pathname: 'cat.png', clientPayload: null, multipart: false },
}

function uploadRequest(body: object) {
  return { json: async () => body } as Request
}

function useNoAuthHeader() {
  ;(headers as jest.Mock).mockResolvedValue({ get: () => null })
}

describe('POST /api/upload', () => {
  let onBeforeGenerateTokenResult: Promise<unknown> | undefined

  beforeEach(() => {
    jest.clearAllMocks()
    onBeforeGenerateTokenResult = undefined
    useNoAuthHeader()
    mockHandleUpload.mockImplementation(async ({ body, onBeforeGenerateToken, onUploadCompleted }: Options) => {
      if (body.type === 'blob.upload-completed') {
        await onUploadCompleted?.(body.payload as never)
        return { type: 'blob.upload-completed', response: 'ok' }
      }
      onBeforeGenerateTokenResult = onBeforeGenerateToken('cat.png', null, false)
      await onBeforeGenerateTokenResult
      return { type: 'blob.generate-client-token', clientToken: 'client-token' }
    })
  })

  it('returns 401 and no token without a session', async () => {
    ;(getServerSession as jest.Mock).mockResolvedValue(null)

    const response = await POST(uploadRequest(tokenRequestBody))
    const data = await response.json()

    await expect(onBeforeGenerateTokenResult).rejects.toThrow('Unauthorized')
    expect(response.status).toBe(401)
    expect(data.error.code).toBe(ErrorCode.UNAUTHORIZED)
    expect(data).not.toHaveProperty('clientToken')
  })

  it('returns 403 for a token without posts:write', async () => {
    ;(getServerSession as jest.Mock).mockResolvedValue(null)
    ;(headers as jest.Mock).mockResolvedValue({
      get: (name: string) => (name === 'authorization' ? 'Bearer sa_test' : null),
    })
    ;(verifyBearerToken as jest.Mock).mockResolvedValue({
      serviceAccountId: 'sa-1',
      name: 'Reader',
      scopes: ['posts:read'],
      createdById: 'user-1',
    })
    ;(prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: 'user-1',
      email: 'admin@example.com',
      role: Role.ADMIN,
      name: 'Admin',
      image: null,
    })

    const response = await POST(uploadRequest(tokenRequestBody))

    expect(response.status).toBe(403)
    expect(await response.json()).not.toHaveProperty('clientToken')
  })

  it('generates a token for an admin session', async () => {
    ;(getServerSession as jest.Mock).mockResolvedValue({ user: { email: 'admin@example.com', role: Role.ADMIN } })

    const response = await POST(uploadRequest(tokenRequestBody))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ type: 'blob.generate-client-token', clientToken: 'client-token' })
    await expect(onBeforeGenerateTokenResult).resolves.toMatchObject({ addRandomSuffix: true })
  })

  it('accepts the upload-completed callback without a session', async () => {
    ;(getServerSession as jest.Mock).mockResolvedValue(null)
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})

    const response = await POST(
      uploadRequest({
        type: 'blob.upload-completed',
        payload: { blob: { url: 'https://x.public.blob.vercel-storage.com/cat.png', pathname: 'cat.png' }, tokenPayload: null },
      })
    )

    expect(response.status).toBe(200)
    expect(getServerSession).not.toHaveBeenCalled()
    log.mockRestore()
  })
})
