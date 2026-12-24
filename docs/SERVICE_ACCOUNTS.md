# Service Account Authentication

Service accounts provide a secure way for external services (n8n, CI/CD pipelines, scripts, etc.) to authenticate with the blog's admin API using bearer tokens.

## Overview

- **Authentication Method**: Bearer tokens in `Authorization` header
- **Token Format**: `sa_<64_hex_chars>` (e.g., `sa_a1b2c3d4e5f6...`)
- **Storage**: Tokens are stored only as a bcrypt hash plus a SHA-256 lookup key
- **Scopes**: Fine-grained permissions for different operations
- **Lifecycle**: Tokens can be revoked but not regenerated

## Quick Start

### 1. Create a Service Account (account needs admin privileges)

```bash
curl -X POST http://localhost:3000/api/admin/service-accounts \
  -H "Content-Type: application/json" \
  -H "Cookie: next-auth.session-token=<your-session-token>" \
  -d '{
    "name": "n8n Automation",
    "description": "Service account for n8n workflow automation",
    "scopes": ["posts:read", "posts:write", "tags:read"]
  }'
```

Response:
```json
{
  "serviceAccount": {
    "id": "clx...",
    "name": "n8n Automation",
    "description": "Service account for n8n workflow automation",
    "scopes": ["posts:read", "posts:write", "tags:read"],
    "revoked": false,
    "createdAt": "2024-01-15T10:30:00Z",
    "createdBy": {
      "id": "user123",
      "name": "Admin",
      "email": "admin@example.com"
    }
  },
  "token": "sa_a1b2c3d4e5f6789...",
  "warning": "This token will not be shown again. Save it securely."
}
```

**⚠️ IMPORTANT**: Save the token immediately! It will never be shown again.

### 2. Use the Token

Include the token in the `Authorization` header:

```bash
curl http://localhost:3000/api/admin/posts \
  -H "Authorization: Bearer sa_a1b2c3d4e5f6789..."
```

## Available Scopes

Service accounts use scopes to limit what operations they can perform. Scopes are
**enforced** on the posts, users and service-account admin endpoints and on the MCP
server. The read-only API docs (`/api/admin/docs/openapi.json`) accept any valid token.
Browser sessions of an admin are not scoped and keep full access.

| Scope | Description |
|-------|-------------|
| `posts:read` | Read posts, including drafts (GET endpoints, `list_posts`, `get_post`) |
| `posts:write` | Create and update **draft** posts |
| `posts:publish` | Publish or unpublish posts, and edit or delete posts that are published. Combine with `posts:write` / `posts:delete` |
| `posts:delete` | Delete **draft** posts (deleting a published post also needs `posts:publish`) |
| `tags:read` | No effect: tag endpoints are public. Kept for compatibility |
| `tags:write` | Create **new** tags and categories when creating or updating a post. Attaching existing ones needs only the post scopes |
| `users:read` | Read user information (`GET /api/admin/users`) |
| `admin:full` | Full admin access: grants every scope above, plus user-role and service-account management |

### Drafts-only semantics

Without `posts:publish`, a token is strictly drafts-only:

- it can create posts only with `published: false` (the default);
- it can edit only posts that are currently drafts, and cannot change `published`;
- with `posts:delete`, it can delete only drafts.

Independently of `posts:publish`, a token without `tags:write` can only attach tags and
categories that already exist; naming a new one returns `403` (the MCP tools return an
error) naming the tag and `tags:write`, and nothing is written.

Anything else returns `403 Forbidden` with the missing scope(s) in the error message.

If a draft is published by someone else between the permission check and a drafts-only edit or delete, the write is not applied and the API returns `409 Conflict` (the MCP tools return an error).

### Admin-only operations

Changing user roles (`PATCH /api/admin/users`) and managing service accounts
(`/api/admin/service-accounts`) require an admin browser session or a token with
`admin:full`. A scoped token can never mint new tokens or promote users.

### Breaking change: scopes are now enforced

Scopes used to be stored but not checked, so every token behaved like `admin:full`.
Tokens now get `403` for any operation outside their scopes. Review existing tokens:

- a token that publishes posts (such as the GitHub Actions example below) needs `posts:publish`;
- a token that manages users or service accounts needs `admin:full`;
- a token that creates new tags or categories through posts needs `tags:write`.

Scopes can't be edited after creation: create a new token with the right scopes and revoke the old one.

## API Endpoints

### List Service Accounts

```bash
GET /api/admin/service-accounts
```

Returns all service accounts (without token hashes).

### Get Service Account Details

```bash
GET /api/admin/service-accounts/{id}
```

Get details about a specific service account.

### Create Service Account

```bash
POST /api/admin/service-accounts
Content-Type: application/json

{
  "name": "My Service Account",
  "description": "Optional description",
  "scopes": ["posts:read", "posts:write"]
}
```

Returns the service account details and the token (only shown once).

### Revoke Service Account

```bash
PATCH /api/admin/service-accounts/{id}
Content-Type: application/json

{
  "revoked": true
}
```

Revokes the service account. The token will no longer work.

### Delete Service Account

```bash
DELETE /api/admin/service-accounts/{id}
```

Permanently deletes the service account.

## Integration Examples

### n8n Workflow

In your n8n workflow, add an HTTP Request node with:

1. **Authentication**: None (we'll use custom header)
2. **Headers**:
   - Name: `Authorization`
   - Value: `Bearer sa_your_token_here`

### GitHub Actions

`PUT /api/admin/posts/{id}` replaces the whole post, so fetch it first and send every
field back with `published: true`. Tags and categories are sent back as names:

```yaml
name: Publish Blog Post
on:
  workflow_dispatch:
    inputs:
      post_id:
        description: Post id
        required: true

jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - name: Publish post
        env:
          TOKEN: ${{ secrets.SERVICE_ACCOUNT_TOKEN }}
          POST_URL: https://blog.nullbyte.be/api/admin/posts/${{ inputs.post_id }}
        run: |
          curl -fsS "$POST_URL" -H "Authorization: Bearer $TOKEN" \
            | jq '{title, content, excerpt, featuredImage,
                   tags: [.tags[].name], categories: [.categories[].name],
                   published: true}' \
            | curl -fsS -X PUT "$POST_URL" \
                -H "Authorization: Bearer $TOKEN" \
                -H "Content-Type: application/json" \
                --data-binary @-
```

Store the token in GitHub Secrets as `SERVICE_ACCOUNT_TOKEN`. It needs `posts:read` (to
fetch the post), `posts:write` **and** `posts:publish` (to publish it).

### Node.js Script

```javascript
const BLOG_API = 'https://blog.nullbyte.be/api/admin'
const TOKEN = process.env.SERVICE_ACCOUNT_TOKEN

async function getPosts() {
  const response = await fetch(`${BLOG_API}/posts`, {
    headers: {
      'Authorization': `Bearer ${TOKEN}`,
    },
  })
  
  if (!response.ok) {
    throw new Error(`API error: ${response.status}`)
  }
  
  return response.json()
}

getPosts().then(console.log)
```

### Python Script

```python
import os
import requests

BLOG_API = 'https://blog.nullbyte.be/api/admin'
TOKEN = os.environ['SERVICE_ACCOUNT_TOKEN']

def get_posts():
    headers = {
        'Authorization': f'Bearer {TOKEN}'
    }
    
    response = requests.get(f'{BLOG_API}/posts', headers=headers)
    response.raise_for_status()
    
    return response.json()

if __name__ == '__main__':
    posts = get_posts()
    print(posts)
```

## Drafts-only Agent Identity

For an AI agent (or any automation) that should prepare posts for human review but
never publish them, create a dedicated service account without `posts:publish`:

```bash
curl -X POST https://blog.nullbyte.be/api/admin/service-accounts \
  -H "Content-Type: application/json" \
  -H "Cookie: next-auth.session-token=<your-session-token>" \
  -d '{
    "name": "Drafts agent",
    "description": "Agent that writes drafts; a human publishes them",
    "scopes": ["posts:read", "posts:write"]
  }'
```

Add `posts:delete` if the agent should also be able to delete its drafts, and
`tags:write` if it may create new tags or categories (without it, it can only use
existing ones). The agent can read every post but can't publish, unpublish, edit or
delete anything published. An admin publishes from the admin UI.

## MCP Server

The blog exposes a remote [MCP](https://modelcontextprotocol.io) server (Streamable HTTP) so agents can manage posts with a service-account token:

```
https://blog.nullbyte.be/api/admin/mcp
```

- **Auth**: `Authorization: Bearer sa_...` only. Session cookies are ignored. Invalid
  or missing tokens get `401`. Tokens whose creator is no longer an admin are rejected.
- **No OAuth**: configure the client to send the token as a static `Authorization`
  header (see below). There is no OAuth flow: the `401` challenge points at
  `/.well-known/oauth-protected-resource`, which lists no authorization server, so
  clients that try OAuth discovery have nothing to log in to.
- **Scopes**: each tool checks the token's scopes with the same rules as the REST API.
  A missing scope returns a tool error naming it.
- **Rate limiting**: the endpoint is under `/api/admin`, so the admin API rate limit applies.

| Tool | Required scopes |
|------|-----------------|
| `list_posts` `{ published?, limit? }` | `posts:read` |
| `get_post` `{ id }` (includes markdown `content`) | `posts:read` |
| `create_post` `{ title, content, excerpt?, featuredImage?, tags?, categories?, published? }` | `posts:write` (+ `posts:publish` if `published: true`) |
| `update_post` `{ id, ...fields }`: only the fields you pass change | `posts:write` (+ `posts:publish` if the post is or becomes published) |
| `delete_post` `{ id }` | `posts:delete` (+ `posts:publish` if the post is published) |

Post `content` is markdown (max 200,000 characters). Tags and categories are passed by name (max 20, 50 characters each); missing ones are created only if the token has `tags:write`. `featuredImage` must be an `https://` URL.

### Claude Code

```bash
export BLOG_MCP_TOKEN=sa_...
claude mcp add --transport http blog https://blog.nullbyte.be/api/admin/mcp \
  --header "Authorization: Bearer $BLOG_MCP_TOKEN"
```

### Other MCP clients

Clients that support remote HTTP servers with custom headers:

```json
{
  "mcpServers": {
    "blog": {
      "type": "http",
      "url": "https://blog.nullbyte.be/api/admin/mcp",
      "headers": {
        "Authorization": "Bearer sa_your_token_here"
      }
    }
  }
}
```

Use a drafts-only token (see above) unless the agent really needs to publish.

## Security Best Practices

### Token Storage

- **Never commit tokens** to version control
- Store tokens in environment variables or secrets managers
- Use different tokens for different environments (dev, staging, prod)

### Scope Management

- **Principle of least privilege**: Only grant necessary scopes
- Create separate tokens for different use cases
- Example: Read-only token for monitoring, write token for automation

### Token Lifecycle

- **Revoke unused tokens** immediately
- Rotate tokens periodically (create new, update systems, revoke old)
- Monitor `lastUsedAt` to identify stale tokens

### Monitoring

Service accounts track:
- `lastUsedAt`: Last successful authentication
- `createdAt`: When the token was created
- `createdBy`: Which admin created the token

Review these regularly to detect anomalies.

## Troubleshooting

### 401 Unauthorized

- Check token format starts with `sa_`
- Verify token is exactly 67 characters (3 prefix + 64 hex)
- Confirm token hasn't been revoked
- Check `Authorization: Bearer` header format

### 403 Forbidden

- Service account is valid but lacks required scopes; the error message names the missing scope(s)
- Publishing, unpublishing, or editing or deleting a published post needs `posts:publish`
- User-role and service-account management need `admin:full`
- Ask an admin to create a new account with the right scopes

### Token Leaked?

If a token is compromised:

1. **Immediately revoke** the token via API or admin UI
2. Create a new service account with different token
3. Update all systems using the old token
4. Review access logs for suspicious activity

## Technical Details

### Token Generation

- Tokens use cryptographically secure random bytes (`crypto.randomBytes`)
- Format: `sa_` prefix + 32 bytes (64 hex characters)
- Hashed with bcrypt (12 rounds) before storage; its SHA-256 is stored as `tokenLookup` for an indexed lookup (safe unsalted because the token is 256-bit random)
- Plain-text token never stored in database

### Authentication Flow

1. Client sends `Authorization: Bearer sa_...` header
2. Server extracts and validates token format
3. Server looks the account up by the token's SHA-256 (`tokenLookup`), rejects it if revoked, and still verifies the token against its bcrypt hash
4. Only if no account has that `tokenLookup` (accounts created before it existed), the server compares the token against each such active account's bcrypt hash, and on a match stores its `tokenLookup`
5. On match, updates `lastUsedAt` and authenticates as creating user
6. The creator must still be an admin, and the operation must be allowed by the token's scopes

### Database Schema

```prisma
model ServiceAccount {
  id          String    @id @default(cuid())
  name        String
  description String?
  tokenHash   String    @unique
  tokenLookup String?   @unique
  scopes      String[]
  revoked     Boolean   @default(false)
  lastUsedAt  DateTime?
  createdAt   DateTime  @default(now())
  updatedAt   DateTime  @updatedAt
  createdById String
  createdBy   User      @relation(fields: [createdById], references: [id], onDelete: Cascade)
  
  @@index([revoked])
  @@index([createdById])
}
```

## Future Enhancements

Potential features for future versions:

- [ ] Token expiration dates
- [ ] Rate limiting per service account
- [ ] Audit logs for service account actions
- [ ] IP allowlisting
- [ ] Token rotation without downtime
- [ ] Webhook notifications for token usage
- [ ] Admin UI for service account management
