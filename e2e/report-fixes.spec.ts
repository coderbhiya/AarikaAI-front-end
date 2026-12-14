import { test, expect, type Page } from "@playwright/test";
import { createUser, login, closeShareModalIfShown, PASSWORD } from "./support/stack";

// Regression tests for the 13 Dec 2026 E2E report. Ids in the titles match the report.

const shown = (page: Page, text: string | RegExp) => page.getByText(text).and(page.locator(":visible")).first();

test("A9/A12/D4: public pages have their own title and canonical, unknown pages are 404, security headers are set", async ({ page, request }) => {
  for (const path of ["register", "open-jobs", "updates-faq", "reviews", "api-docs"]) {
    // Read the server's HTML: some of these pages send visitors to /login once loaded.
    const html = await (await request.get(`/${path}`)).text();
    expect(html).toMatch(/<title>[^<]+ \| Aarika\.AI<\/title>/);
    expect(html).toContain(`rel="canonical" href="https://aarikaai.in/${path}"`);
  }
  const missing = await page.goto("/this-page-does-not-exist");
  expect(missing?.status()).toBe(404);
  expect(page.url()).toContain("/this-page-does-not-exist");
  expect((await request.get("/chat", { maxRedirects: 0 })).status()).toBe(307);

  const headers = (await request.get("/")).headers();
  expect(headers["x-powered-by"]).toBeUndefined();
  expect(headers["x-frame-options"]).toBe("SAMEORIGIN");
  expect(headers["strict-transport-security"]).toContain("max-age=");
});

test("B6/C4: Apply on a public job → register → back on that job; a bad phone number is refused first", async ({ page }) => {
  await page.goto("/open-jobs");
  await page.getByRole("button", { name: /^Apply$/ }).first().click();
  await page.waitForURL(/\/register\/?\?next=/);
  const next = new URL(page.url()).searchParams.get("next")!;
  expect(next).toMatch(/^\/job\/detail\/\?id=\d+&source=public$/);

  let accountCalls = 0;
  page.on("request", (r) => { if (r.url().includes("accounts:signUp")) accountCalls++; });
  await page.getByPlaceholder("John Doe").fill("Asha Pw");
  await page.getByPlaceholder("name@example.com").fill(`pw-next.${Date.now().toString(36)}@e2e.test`);
  await page.getByPlaceholder("+91 00000 00000").fill("12345");
  const pw = page.getByPlaceholder("••••••••");
  await pw.nth(0).fill(PASSWORD);
  await pw.nth(1).fill(PASSWORD);
  await page.getByRole("button", { name: /create account/i }).click();
  await expect(shown(page, /10-digit mobile number/)).toBeVisible();
  expect(accountCalls).toBe(0);

  // An existing member uses the login link instead, and still lands on the job.
  const u = await createUser("jobSeeker");
  await page.getByRole("link", { name: /log in|sign in/i }).first().click();
  await page.waitForURL(/\/login\/?\?next=/);
  await page.getByPlaceholder("name@example.com").fill(u.email);
  await page.getByPlaceholder("••••••••").fill(PASSWORD);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL(/\/job\/detail\/?\?id=\d+&source=public/);
});

test("H3/H5: a search with no results closes the old job; a new search opens its own first result", async ({ page }) => {
  const u = await createUser("professional");
  await login(page, u.email);
  await closeShareModalIfShown(page);
  await page.goto("/jobs");
  const search = page.getByPlaceholder("Search jobs, skills, companies...");
  const detail = page.getByRole("button", { name: /apply/i }).and(page.locator(":visible"));
  await expect(detail.first()).toBeVisible();
  await search.fill("zzqqxxnothing");
  await expect(detail).toHaveCount(0);
  await search.fill("software engineer");
  await expect(detail.first()).toBeVisible();
});

test("G4/G5/G6: login email is read-only, journey wording, leaderboard without duplicates or credits", async ({ page }) => {
  const u = await createUser("professional");
  await login(page, u.email);
  await closeShareModalIfShown(page);
  await page.goto("/profile");
  const email = page.locator('input[name="email"]');
  await expect(email).toHaveValue(u.email);
  await expect(email).toBeDisabled();
  await page.getByRole("button", { name: /leaderboard/i }).click();
  await expect(shown(page, "Member")).toBeVisible();
  await page.getByRole("button", { name: /journey/i }).first().click();
  await expect(page.locator("body")).not.toContainText("psychological state");
});

test("L7/L12: exam defaults to the person's own goal; skill test asks for a skill first", async ({ page }) => {
  const college = await createUser("college");
  await login(page, college.email);
  await closeShareModalIfShown(page);
  await page.goto("/exam-simulator");
  await expect(page.locator("select").first()).toHaveValue("Campus Placement Aptitude Test");
  await page.goto("/skill-score/detail");
  await expect(page.getByTestId("choose-skill")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(/00:\d\d/);
});

test("L7: a govt aspirant gets their own exam", async ({ page }) => {
  const govt = await createUser("govt");
  await login(page, govt.email);
  await page.goto("/exam-simulator");
  await expect(page.locator("select").first()).toHaveValue("SSC CGL");
});

test("F5/E6: asking chat for jobs returns AarikaAI's own jobs with a link inside the app @llm", async ({ page }) => {
  const u = await createUser("professional");
  await login(page, u.email);
  await closeShareModalIfShown(page);
  const box = page.locator("textarea:visible").first();
  await box.fill("show me software engineer jobs in Bangalore");
  await box.press("Enter");
  const link = page.getByRole("link", { name: /View job and apply/ }).first();
  await expect(link).toBeVisible({ timeout: 60_000 });
  expect(await link.getAttribute("href")).toMatch(/^\/job\/detail\/\?id=\d+/);
});
