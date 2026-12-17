// Forwards the console's requests to the Vivara admin API (/admin/v1).
// The staff session token stays in an httpOnly cookie that page scripts cannot read.

import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';

const API_URL = (process.env.VIVARA_API_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const COOKIE = 'vivara_staff';

type Context = { params: Promise<{ path: string[] }> };

async function forward(req: NextRequest, context: Context): Promise<Response> {
  const { path } = await context.params;
  const target = `${API_URL}/admin/v1/${path.map(encodeURIComponent).join('/')}${req.nextUrl.search}`;
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;

  const headers: Record<string, string> = {};
  const contentType = req.headers.get('content-type');
  if (contentType) headers['content-type'] = contentType;
  if (token) headers.authorization = `Bearer ${token}`;
  const forwardedFor = req.headers.get('x-forwarded-for');
  if (forwardedFor) headers['x-forwarded-for'] = forwardedFor;

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.arrayBuffer(),
      cache: 'no-store',
    });
  } catch {
    return NextResponse.json({ error: { code: 'api_unreachable', message: 'The Vivara server cannot be reached' } }, { status: 502 });
  }

  const joined = path.join('/');
  const type = upstream.headers.get('content-type') ?? '';

  // Sign-in responses carry the session token: keep it in the cookie, not in the page.
  if ((joined === 'auth/login' || joined === 'auth/totp/confirm') && upstream.ok && type.includes('application/json')) {
    const body = (await upstream.json()) as { token?: string; expiresAt?: string };
    if (body.token) {
      const res = NextResponse.json({ signedIn: true, expiresAt: body.expiresAt });
      res.cookies.set(COOKIE, body.token, {
        httpOnly: true,
        sameSite: 'strict',
        secure: process.env.COOKIE_SECURE === 'true',
        path: '/',
        expires: body.expiresAt ? new Date(body.expiresAt) : undefined,
      });
      return res;
    }
    return NextResponse.json(body, { status: upstream.status });
  }

  const res = new NextResponse(upstream.status === 204 ? null : await upstream.arrayBuffer(), { status: upstream.status });
  for (const name of ['content-type', 'content-disposition']) {
    const value = upstream.headers.get(name);
    if (value) res.headers.set(name, value);
  }
  if (joined === 'auth/logout' || upstream.status === 401) res.cookies.delete(COOKIE);
  return res;
}

export const GET = forward;
export const POST = forward;
export const PATCH = forward;
export const DELETE = forward;

export const dynamic = 'force-dynamic';
