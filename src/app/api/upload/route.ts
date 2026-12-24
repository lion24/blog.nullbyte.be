import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { NextResponse } from 'next/server';
import { requireAdminScope, UnauthorizedError, ForbiddenError } from '@/lib/auth';
import { createErrorResponse } from '@/lib/errors';

/**
 * Client-side direct upload to Vercel Blob
 *
 * This bypasses Vercel's 4.5MB serverless function body limit by:
 * 1. Client requests a secure upload token from this API route
 * 2. Client uploads file directly to Vercel Blob using the token
 * 3. Supports files up to 5TB
 *
 * The file never goes through the serverless function, only metadata does.
 *
 * Only token generation is authenticated (admin session, or a token with
 * posts:write). Vercel Blob's upload-completed callback hits this route without
 * cookies; handleUpload verifies its signature instead.
 */
export async function POST(request: Request): Promise<NextResponse> {
  let body: HandleUploadBody;
  try {
    body = (await request.json()) as HandleUploadBody;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  try {
    const jsonResponse = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async () => {
        // Throws UnauthorizedError/ForbiddenError, so no token is generated
        await requireAdminScope('posts:write');

        return {
          // Allowed MIME types for upload
          allowedContentTypes: [
            'image/jpeg',
            'image/jpg',
            'image/png',
            'image/gif',
            'image/webp',
            'image/svg+xml',
            'image/avif',
            'video/mp4',
            'video/webm',
            'video/quicktime',
            'audio/mpeg',
            'audio/wav',
            'audio/webm',
            'application/pdf',
            'text/plain',
          ],
          // Add random suffix to prevent filename collisions
          addRandomSuffix: true,
        };
      },
      onUploadCompleted: async ({ blob }) => {
        // Called when upload completes successfully
        // This is where you can save metadata to your database
        console.log('Upload completed:', {
          url: blob.url,
          pathname: blob.pathname,
          contentType: blob.contentType,
        });

        // Optional: Save to database
        // try {
        //   await prisma.upload.create({
        //     data: {
        //       url: blob.url,
        //       pathname: blob.pathname,
        //       size: blob.size,
        //       contentType: blob.contentType,
        //     },
        //   });
        // } catch (error) {
        //   console.error('Failed to save upload metadata:', error);
        // }
      },
    });

    return NextResponse.json(jsonResponse);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return NextResponse.json(createErrorResponse(error.code, error.message), { status: 401 });
    }
    if (error instanceof ForbiddenError) {
      return NextResponse.json(createErrorResponse(error.code, error.message), { status: 403 });
    }

    console.error('Upload error:', error);
    return NextResponse.json(
      { error: 'Upload failed' },
      { status: 400 }
    );
  }
}
