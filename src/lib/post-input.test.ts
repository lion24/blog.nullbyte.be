import { validatePostInput } from './post-input'

describe('validatePostInput', () => {
  it('accepts a valid body, and empty or null images', () => {
    expect(validatePostInput({ title: 'T', content: 'C', published: true, tags: ['ts'] })).toBeNull()
    expect(validatePostInput({ featuredImage: 'https://example.com/a.png' })).toBeNull()
    expect(validatePostInput({ featuredImage: '' })).toBeNull()
    expect(validatePostInput({ featuredImage: null })).toBeNull()
    expect(validatePostInput({ excerpt: null })).toBeNull()
  })

  it.each([
    'http://example.com/a.png',
    'javascript:alert(1)',
    'https:example.com/a.png',
    '  https://example.com/a.png',
    'https://example.com/a.png\n',
  ])('rejects featuredImage %j, since it is stored as sent', (featuredImage) => {
    expect(validatePostInput({ featuredImage })).toBe('Invalid featuredImage: must be an https URL')
  })

  it('rejects non-string text fields', () => {
    expect(validatePostInput({ title: 42 })).toMatch(/^Invalid title/)
    expect(validatePostInput({ content: { evil: true } })).toMatch(/^Invalid content/)
    expect(validatePostInput({ excerpt: [] })).toMatch(/^Invalid excerpt/)
  })

  it('rejects non-boolean published', () => {
    expect(validatePostInput({ published: 'true' })).toMatch(/^Invalid published/)
  })

  it('bounds tag and category lists and name length', () => {
    expect(validatePostInput({ tags: Array.from({ length: 51 }, (_, i) => `t${i}`) })).toMatch(/^Invalid tags/)
    expect(validatePostInput({ categories: ['x'.repeat(51)] })).toMatch(/^Invalid categories/)
    expect(validatePostInput({ tags: [1] })).toMatch(/^Invalid tags/)
  })

  it('rejects a body that is not an object', () => {
    expect(validatePostInput(null)).toBe('Request body must be a JSON object')
  })
})
