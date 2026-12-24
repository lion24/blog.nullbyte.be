import { AVAILABLE_SCOPES, scopeAllows } from './service-account-scopes'

describe('scopeAllows', () => {
  it('includes posts:publish in the available scopes', () => {
    expect(AVAILABLE_SCOPES).toContain('posts:publish')
  })

  it('allows a scope that was granted', () => {
    expect(scopeAllows(['posts:read', 'posts:write'], 'posts:write')).toBe(true)
  })

  it('denies a scope that was not granted', () => {
    expect(scopeAllows(['posts:read', 'posts:write'], 'posts:publish')).toBe(false)
    expect(scopeAllows(['posts:read'], 'admin:full')).toBe(false)
    expect(scopeAllows([], 'posts:read')).toBe(false)
  })

  it.each(AVAILABLE_SCOPES)('admin:full grants %s', (scope) => {
    expect(scopeAllows(['admin:full'], scope)).toBe(true)
  })

  it('does not treat other scopes as wildcards', () => {
    expect(scopeAllows(['posts:*'], 'posts:read')).toBe(false)
  })
})
