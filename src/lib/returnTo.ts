"use client";

import { useEffect, useState } from "react";

/**
 * Where to go after signing in. Carried as ?next=... on /login and /register.
 * Only job pages on this site are accepted: anything else (another site,
 * "//evil.com", "/\evil.com") falls back to chat.
 */
export const safeReturnPath = (path: string | null | undefined): string | null => {
  if (!path || path.length > 300 || !/^\/job\/[\w/?=&%.-]+$/.test(path) || path.includes("//") || path.includes("..")) return null;
  return path;
};

const currentNext = () =>
  typeof window === "undefined" ? null : safeReturnPath(new URLSearchParams(window.location.search).get("next"));

export const afterSignInPath = (): string => currentNext() || "/chat";

export const authPathFor = (page: "/login" | "/register", next: string) => {
  const safe = safeReturnPath(next);
  return safe ? `${page}?next=${encodeURIComponent(safe)}` : page;
};

/** Link between the login and register pages that keeps ?next=. */
export const useAuthHref = (page: "/login" | "/register") => {
  const [href, setHref] = useState<string>(page);
  useEffect(() => {
    const next = currentNext();
    if (next) setHref(authPathFor(page, next));
  }, [page]);
  return href;
};
