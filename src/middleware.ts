import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

// Behind nginx, `next start -H 127.0.0.1` makes request.url's host
// "localhost:3001", so `new URL(path, request.url)` sent visitors of
// aarikaai.in to https://localhost:3001. Build redirects from the host the
// browser actually used (nginx forwards it in Host / X-Forwarded-Host).
function redirectTo(request: NextRequest, path: string) {
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  const proto = request.headers.get('x-forwarded-proto') || request.nextUrl.protocol.replace(':', '');
  const base = host && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? `${proto}://${host}` : request.url;
  return NextResponse.redirect(new URL(path, base));
}

// Add new signed-in pages here. (Pages also check the session themselves.)
const PROTECTED_PREFIXES = [
  '/admin', '/agent', '/career-discovery', '/chat', '/dashboard', '/exam-calendar', '/exam-simulator',
  '/internships', '/job', '/journey', '/learning', '/linkedin', '/mock-interview', '/notifications',
  '/otp-verification', '/phone-verification', '/profile', '/resume-builder', '/skill-score',
  '/subscription', '/tools', '/verification',
];

export function middleware(request: NextRequest) {
  // Read the authToken from the cookies
  const authToken = request.cookies.get('authToken')?.value;
  
  const { pathname } = request.nextUrl;
  // Only pages that need an account send visitors to the login page. Anything
  // else is public, or doesn't exist and must show the 404 page.
  const isProtectedPage = PROTECTED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  // "/" is the public landing page; signed-in users skip it and go straight to the app.
  const isAuthOnlyPage = 
    request.nextUrl.pathname === '/' || 
    request.nextUrl.pathname === '/login' || 
    request.nextUrl.pathname === '/register' || 
    request.nextUrl.pathname === '/forgot-password';

  // If there's no auth token and the user is trying to access a protected route
  if (!authToken && isProtectedPage) {
    // A shared job link comes back to the job after signing in.
    const next = pathname.startsWith('/job/') ? `?next=${encodeURIComponent(pathname + request.nextUrl.search)}` : '';
    return redirectTo(request, `/login${next}`);
  }

  // If there IS an auth token and they are on login/register pages, redirect to chat
  if (authToken && isAuthOnlyPage) {
    return redirectTo(request, '/chat');
  }

  return NextResponse.next();
}

export const config = {
  // Match all routes except static assets, API routes, images, sitemap, robots, etc.
  matcher: ['/((?!api|_next/static|_next/image|worklets/|favicon.ico|sitemap\\.xml|robots\\.txt|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|xml|txt)$).*)'],
};
