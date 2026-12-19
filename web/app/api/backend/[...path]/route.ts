import { NextResponse, type NextRequest } from 'next/server';
import { API_URL, clearSession, readSession } from '@/lib/session';

const FORWARDED_HEADERS = ['content-type', 'idempotency-key', 'x-request-id'];

async function forward(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const session = await readSession();
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Not signed in' } }, { status: 401 });
  }

  const { path } = await context.params;
  const target = new URL(`${API_URL}/${path.map(encodeURIComponent).join('/')}`);
  target.search = request.nextUrl.search;

  const headers = new Headers({ Authorization: `Bearer ${session.token}`, Accept: 'application/json' });
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value) {
      headers.set(name, value);
    }
  }

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  const upstream = await fetch(target, {
    method: request.method,
    headers,
    body: hasBody ? await request.text() : undefined,
    cache: 'no-store',
  });

  if (upstream.status === 401) {
    await clearSession();
  }

  const responseHeaders = new Headers({ 'Content-Type': upstream.headers.get('content-type') ?? 'application/json' });
  const replayed = upstream.headers.get('idempotent-replayed');
  if (replayed) {
    responseHeaders.set('Idempotent-Replayed', replayed);
  }
  return new NextResponse(upstream.body, { status: upstream.status, headers: responseHeaders });
}

export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
