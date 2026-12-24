import { missingPostScopes } from './post-permissions'

const DRAFTS = ['posts:read', 'posts:write']
const DRAFTS_DELETE = ['posts:read', 'posts:write', 'posts:delete']
const PUBLISHER = ['posts:read', 'posts:write', 'posts:publish', 'posts:delete']
const FULL = ['admin:full']

describe('missingPostScopes', () => {
  it('allows everything for interactive sessions (scopes undefined)', () => {
    expect(missingPostScopes(undefined, 'read', {})).toEqual([])
    expect(missingPostScopes(undefined, 'create', { willBePublished: true })).toEqual([])
    expect(missingPostScopes(undefined, 'update', { currentlyPublished: true, willBePublished: false })).toEqual([])
    expect(missingPostScopes(undefined, 'delete', { currentlyPublished: true })).toEqual([])
  })

  it('treats an empty scope list as no permissions (not as a session)', () => {
    expect(missingPostScopes([], 'read', {})).toEqual(['posts:read'])
    expect(missingPostScopes([], 'create', { willBePublished: true })).toEqual(['posts:write', 'posts:publish'])
  })

  describe('read', () => {
    it.each([
      [DRAFTS, []],
      [['posts:write'], ['posts:read']],
      [FULL, []],
    ])('scopes %j -> missing %j', (scopes, missing) => {
      expect(missingPostScopes(scopes, 'read', {})).toEqual(missing)
    })
  })

  describe('create', () => {
    it.each([
      [DRAFTS, false, []],
      [DRAFTS, true, ['posts:publish']],
      [PUBLISHER, true, []],
      [['posts:read'], false, ['posts:write']],
      [['posts:read'], true, ['posts:write', 'posts:publish']],
      [['posts:publish'], true, ['posts:write']],
      [FULL, true, []],
    ])('scopes %j, willBePublished=%s -> missing %j', (scopes, willBePublished, missing) => {
      expect(missingPostScopes(scopes, 'create', { willBePublished })).toEqual(missing)
    })
  })

  describe('update', () => {
    it.each([
      // draft -> draft
      [DRAFTS, false, false, []],
      // publish a draft
      [DRAFTS, false, true, ['posts:publish']],
      // unpublish
      [DRAFTS, true, false, ['posts:publish']],
      // edit an already-published post
      [DRAFTS, true, true, ['posts:publish']],
      [PUBLISHER, true, true, []],
      [PUBLISHER, true, false, []],
      [['posts:read'], false, false, ['posts:write']],
      [FULL, true, false, []],
    ])(
      'scopes %j, currentlyPublished=%s, willBePublished=%s -> missing %j',
      (scopes, currentlyPublished, willBePublished, missing) => {
        expect(missingPostScopes(scopes, 'update', { currentlyPublished, willBePublished })).toEqual(missing)
      }
    )
  })

  describe('delete', () => {
    it.each([
      [DRAFTS, false, ['posts:delete']],
      [DRAFTS_DELETE, false, []],
      [DRAFTS_DELETE, true, ['posts:publish']],
      [DRAFTS, true, ['posts:delete', 'posts:publish']],
      [PUBLISHER, true, []],
      [FULL, true, []],
    ])('scopes %j, currentlyPublished=%s -> missing %j', (scopes, currentlyPublished, missing) => {
      expect(missingPostScopes(scopes, 'delete', { currentlyPublished })).toEqual(missing)
    })
  })
})
