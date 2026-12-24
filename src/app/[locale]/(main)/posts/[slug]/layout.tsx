import { findPostBySlug } from '@/lib/post-queries'
import { getFullUrl } from '@/lib/url'

type Props = {
  params: Promise<{ slug: string; locale: string }>
  children: React.ReactNode
}

async function getPost(slug: string) {
  try {
    // Shared with the page and its generateMetadata (one query per request).
    const post = await findPostBySlug(slug)

    if (!post) {
      return null
    }

    return post
  } catch (error) {
    console.error('Error fetching post for metadata:', error)
    return null
  }
}

export default async function PostLayout({ children, params }: Props) {
  const { slug, locale } = await params
  const post = await getPost(slug)

  // Drafts 404 in the page, but the layout still wraps that response: emit no
  // structured data for them, or the draft's title and excerpt would leak.
  if (!post || !post.published) {
    return children
  }

  const postUrl = getFullUrl(`/${locale}/posts/${slug}`)

  // Build JSON-LD structured data for BlogPosting (recommended for blog posts)
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: post.title,
    ...(post.excerpt && {
      description: post.excerpt,
    }),
    ...(post.featuredImage && {
      image: {
        '@type': 'ImageObject',
        url: post.featuredImage,
      },
    }),
    datePublished: post.createdAt.toISOString(),
    dateModified: post.updatedAt.toISOString(),
    author: {
      '@type': 'Person',
      name: post.author?.name || 'Anonymous',
      ...(post.author?.email && {
        email: post.author.email,
      }),
    },
    publisher: {
      '@type': 'Organization',
      name: 'NullByte',
      logo: {
        '@type': 'ImageObject',
        url: getFullUrl('/logo.png'),
      },
    },
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': postUrl,
    },
    url: postUrl,
    ...(post.tags && post.tags.length > 0 && {
      keywords: post.tags.map((tag) => tag.name).join(', '),
    }),
    inLanguage: locale,
    isAccessibleForFree: true,
  }

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }}
      />
      {children}
    </>
  )
}
