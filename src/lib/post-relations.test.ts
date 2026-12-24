import { resolveCategoryIds, resolveTagIds } from './post-relations'
import { MissingTagScopeError } from './post-permissions'
import { prisma } from './prisma'

jest.mock('./prisma', () => ({
  prisma: {
    tag: { findFirst: jest.fn(), create: jest.fn() },
    category: { findFirst: jest.fn(), create: jest.fn() },
  },
}))

const mockTagFindFirst = prisma.tag.findFirst as jest.Mock
const mockTagCreate = prisma.tag.create as jest.Mock
const mockCategoryFindFirst = prisma.category.findFirst as jest.Mock
const mockCategoryCreate = prisma.category.create as jest.Mock

describe('resolveTagIds / resolveCategoryIds', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockTagCreate.mockResolvedValue({ id: 'tag-new' })
    mockCategoryCreate.mockResolvedValue({ id: 'cat-new' })
  })

  it('attaches an existing tag when creation is not allowed', async () => {
    mockTagFindFirst.mockResolvedValue({ id: 'tag-1' })

    await expect(resolveTagIds(['TypeScript'], { allowCreate: false })).resolves.toEqual([{ id: 'tag-1' }])
    expect(mockTagCreate).not.toHaveBeenCalled()
  })

  it('throws MissingTagScopeError naming the tag and tags:write for an unknown tag, without creating it', async () => {
    mockTagFindFirst.mockResolvedValue(null)

    const result = resolveTagIds(['Brand New'], { allowCreate: false })

    await expect(result).rejects.toBeInstanceOf(MissingTagScopeError)
    await expect(result).rejects.toThrow(/tags:write.*"Brand New"/)
    expect(mockTagCreate).not.toHaveBeenCalled()
  })

  it('creates an unknown tag when allowed', async () => {
    mockTagFindFirst.mockResolvedValue(null)

    await expect(resolveTagIds(['Brand New'], { allowCreate: true })).resolves.toEqual([{ id: 'tag-new' }])
    expect(mockTagCreate).toHaveBeenCalledWith({ data: { name: 'Brand New', slug: 'brand-new' }, select: { id: true } })
  })

  it('applies the same rule to categories', async () => {
    mockCategoryFindFirst.mockResolvedValue(null)

    await expect(resolveCategoryIds(['Dev'], { allowCreate: false })).rejects.toThrow(/category "Dev"/)
    expect(mockCategoryCreate).not.toHaveBeenCalled()

    await expect(resolveCategoryIds(['Dev'], { allowCreate: true })).resolves.toEqual([{ id: 'cat-new' }])
  })
})
