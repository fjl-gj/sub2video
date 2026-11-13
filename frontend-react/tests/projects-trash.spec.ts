import { expect, test, type Page } from "@playwright/test";
import { mockApi } from "./fixtures";

const defaultProject = { id: "prj_default", name: "默认项目", desc: "", createdAt: "2026-11-10", trashed: false, isDefault: true, fileCount: 2 };
const project = { id: "prj_film", name: "冬日短片", desc: "", createdAt: "2026-11-12", trashed: false, isDefault: false, fileCount: 3 };
const projectTrash = { id: project.id, kind: "project", name: project.name, trashedAt: "2026-11-13T02:00:00Z", expiresAt: "2026-12-13T02:00:00Z" };
const taskTrash = { id: "tsk_trash", kind: "task", name: "旧镜头", taskKind: "video", trashedAt: "2026-11-12T02:00:00Z", expiresAt: "2026-12-12T02:00:00Z" };

async function setup(page: Page) {
  await mockApi(page, { admin: false });
  const state = { projects: [defaultProject, project], trash: [projectTrash, taskTrash], days: 30, writes: [] as { method: string; path: string; body: unknown }[], reject: "", malformed: "", gate: null as Promise<void> | null };
  await page.route("**/api/v1/client/projects**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace("/api/v1", "");
    if (req.method() !== "GET") {
      state.writes.push({ method: req.method(), path: path + url.search, body: req.postData() ? req.postDataJSON() : null });
      if (state.gate) await state.gate;
      if (state.reject) return route.fulfill({ status: 409, json: { code: "CONFLICT", message: state.reject } });
      if (state.malformed) return route.fulfill({ json: {} });
      if (path.endsWith("/trash")) { state.projects = state.projects.filter((item) => item.id !== project.id); return route.fulfill({ json: { project: { ...project, trashed: true } } }); }
      if (path.endsWith("/restore")) { state.trash = state.trash.filter((item) => item.id !== project.id); return route.fulfill({ json: { project: { ...project, trashed: false } } }); }
      state.trash = state.trash.filter((item) => item.id !== project.id);
      return route.fulfill({ json: { ok: true } });
    }
    if (path.endsWith("/nodes")) return route.fulfill({ json: { path: [], folders: [{ name: path.includes(project.id) ? "短片素材" : "资产", isSystem: true, desc: "", itemCount: 0 }], items: [] } });
    return route.fulfill({ json: { items: state.projects, currentProjectId: defaultProject.id } });
  });
  await page.route("**/api/v1/client/trash**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname.endsWith("/settings")) {
      if (req.method() === "PATCH") {
        state.writes.push({ method: req.method(), path: "/client/trash/settings", body: req.postDataJSON() });
        if (state.reject) return route.fulfill({ status: 403, json: { message: state.reject } });
        if (state.malformed) return route.fulfill({ json: {} });
        state.days = req.postDataJSON().retentionDays;
      }
      return route.fulfill({ json: { retentionDays: state.days, minRetentionDays: 1, maxRetentionDays: 365 } });
    }
    const kind = url.searchParams.get("kind") || "all";
    return route.fulfill({ json: { items: state.trash.filter((item) => kind === "all" || item.kind === kind), total: state.trash.filter((item) => kind === "all" || item.kind === kind).length, page: Number(url.searchParams.get("page") || 1), pageSize: 20 } });
  });
  await page.route("**/api/v1/client/tasks/tsk_trash**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    state.writes.push({ method: req.method(), path: url.pathname.replace("/api/v1", "") + url.search, body: null });
    if (state.reject) return route.fulfill({ status: 409, json: { message: state.reject } });
    if (state.malformed) return route.fulfill({ json: {} });
    state.trash = state.trash.filter((item) => item.id !== taskTrash.id);
    return route.fulfill({ json: { ok: true } });
  });
  return state;
}

async function openProjectTrash(page: Page) {
  await page.getByRole("button", { name: "冬日短片 的项目操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "移入回收站", exact: true }).click();
  return page.getByRole("dialog", { name: "将项目移入回收站？" });
}

test("projects are visible, selectable and the default project is protected", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/app/assets");
  const projects = page.getByRole("region", { name: "项目列表", exact: true });
  await expect(projects.getByRole("button", { name: "打开项目 默认项目" })).toHaveAttribute("aria-pressed", "true");
  await expect(projects.getByText("默认项目", { exact: true })).toHaveCount(2);
  await expect(page.getByRole("button", { name: "默认项目 的项目操作" })).toHaveCount(0);
  await projects.getByRole("button", { name: "打开项目 冬日短片" }).click();
  await expect(projects.getByRole("button", { name: "打开项目 冬日短片" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /短片素材/ })).toBeVisible();
  expect(state.writes).toHaveLength(0);
});

test("project trash requires confirmation and updates the project list", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/app/assets");
  const dialog = await openProjectTrash(page);
  await expect(dialog).toContainText("有进行中或待核对任务时暂不能移入");
  await expect(dialog).toContainText("此操作不退款");
  expect(state.writes).toHaveLength(0);
  await dialog.getByRole("button", { name: "移入回收站", exact: true }).click();
  await expect(page.getByRole("button", { name: "打开项目 冬日短片" })).toHaveCount(0);
  expect(state.writes).toEqual([{ method: "POST", path: "/client/projects/prj_film/trash", body: null }]);
});

for (const mode of ["reject", "malformed"] as const) test(`project ${mode} response cannot report success`, async ({ page }) => {
  const state = await setup(page);
  state[mode] = mode === "reject" ? "项目内仍有进行中的任务" : "yes";
  await page.goto("/app/assets");
  const dialog = await openProjectTrash(page);
  await dialog.getByRole("button", { name: "移入回收站", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(mode === "reject" ? state.reject : "未能确认");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("button", { name: "打开项目 冬日短片" })).toBeVisible();
  await expect(page.getByText("项目已移入回收站", { exact: true })).toHaveCount(0);
});

test("navigation opens unified trash with fixed deadlines and kind filters", async ({ page }) => {
  await setup(page);
  await page.goto("/app/assets");
  if ((page.viewportSize()?.width ?? 1440) < 768) await page.getByRole("button", { name: "展开或收起导航", exact: true }).click();
  await page.locator('[data-sidebar="content"]').getByRole("link", { name: "回收站", exact: true }).click();
  await expect(page.getByRole("heading", { name: "回收站", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "冬日短片" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "旧镜头" })).toBeVisible();
  await expect(page.getByText("永久删除时间：2026/12/13 10:00")).toBeVisible();
  await page.getByRole("button", { name: "项目", exact: true }).click();
  await expect(page.getByRole("heading", { name: "旧镜头" })).toHaveCount(0);
  await page.getByRole("button", { name: "任务", exact: true }).click();
  await expect(page.getByRole("heading", { name: "旧镜头" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "冬日短片" })).toHaveCount(0);
});

test("project and task restore use their existing response contracts", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/app/trash");
  await page.getByRole("button", { name: "恢复 冬日短片", exact: true }).click();
  await expect(page.getByRole("heading", { name: "冬日短片" })).toHaveCount(0);
  await page.getByRole("button", { name: "恢复 旧镜头", exact: true }).click();
  await expect(page.getByRole("heading", { name: "回收站为空", exact: true })).toBeVisible();
  expect(state.writes.map(({ path }) => path)).toEqual(["/client/projects/prj_film/restore", "/client/tasks/tsk_trash/restore"]);
});

test("malformed restore acknowledgements never remove entries or report success", async ({ page }) => {
  const state = await setup(page);
  state.malformed = "yes";
  await page.goto("/app/trash");
  await page.getByRole("button", { name: "恢复 冬日短片", exact: true }).click();
  await expect(page.getByText("未能确认已恢复，请刷新回收站核对", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "恢复 旧镜头", exact: true }).click();
  await expect(page.getByRole("heading", { name: "旧镜头" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "冬日短片" })).toBeVisible();
  await expect(page.getByText("已恢复", { exact: true })).toHaveCount(0);
});

test("restore conflict keeps content in trash and explains parent recovery", async ({ page }) => {
  const state = await setup(page);
  state.reject = "请先恢复所属项目";
  await page.goto("/app/trash");
  await page.getByRole("button", { name: "恢复 旧镜头", exact: true }).click();
  await expect(page.getByText(state.reject, { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "旧镜头" })).toBeVisible();
});

test("permanent deletion names its scope and requires explicit acknowledgement", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/app/trash");
  await page.getByRole("button", { name: "永久删除 冬日短片", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "永久删除项目？" });
  await expect(dialog).toContainText("画布和所属任务");
  await expect(dialog).toContainText("另存到其他项目的资产不受影响");
  await expect(dialog.getByRole("button", { name: "永久删除", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  expect(state.writes).toHaveLength(0);
  await page.getByRole("button", { name: "永久删除 冬日短片", exact: true }).click();
  await dialog.getByRole("checkbox", { name: "我已了解此操作无法撤销" }).check();
  await dialog.getByRole("button", { name: "永久删除", exact: true }).click();
  await expect(page.getByRole("heading", { name: "冬日短片" })).toHaveCount(0);
  expect(state.writes).toEqual([{ method: "DELETE", path: "/client/projects/prj_film?permanent=true", body: null }]);
});

test("task permanent delete preserves saved assets and sends only its delete endpoint", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/app/trash");
  await page.getByRole("button", { name: "永久删除 旧镜头", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "永久删除任务？" });
  await expect(dialog).toContainText("已保存到项目的资产不受影响");
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "永久删除", exact: true }).click();
  await expect(page.getByRole("heading", { name: "旧镜头" })).toHaveCount(0);
  expect(state.writes).toEqual([{ method: "DELETE", path: "/client/tasks/tsk_trash?permanent=true", body: null }]);
});

test("pending permanent delete locks the confirmation against duplicate submission", async ({ page }) => {
  const state = await setup(page);
  let release!: () => void;
  state.gate = new Promise<void>((resolve) => { release = resolve; });
  await page.goto("/app/trash");
  await page.getByRole("button", { name: "永久删除 冬日短片", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "永久删除项目？" });
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "永久删除", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "永久删除", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  expect(state.writes).toHaveLength(1);
  release();
  await expect(dialog).not.toBeVisible();
});

test("trash pagination and delayed filters prevent actions on stale entries", async ({ page }) => {
  await setup(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let delay = true;
  const reads: URL[] = [];
  await page.route("**/api/v1/client/trash?**", async (route) => {
    const url = new URL(route.request().url());
    reads.push(url);
    if (url.searchParams.get("page") === "2" && delay) await gate;
    const item = url.searchParams.get("page") === "2" ? taskTrash : projectTrash;
    await route.fulfill({ json: { items: [item], total: 21, page: Number(url.searchParams.get("page")), pageSize: 20 } });
  });
  await page.goto("/app/trash");
  await expect(page.getByRole("heading", { name: "冬日短片" })).toBeVisible();
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect.poll(() => reads.at(-1)?.searchParams.get("page")).toBe("2");
  await expect(page.getByRole("button", { name: "恢复 冬日短片", exact: true, includeHidden: true })).toBeDisabled();
  delay = false;
  release();
  await expect(page.getByRole("heading", { name: "旧镜头" })).toBeVisible();
  await page.getByRole("button", { name: "项目", exact: true }).click();
  await expect.poll(() => reads.at(-1)?.searchParams.get("page")).toBe("1");
  expect(reads.at(-1)?.searchParams.get("kind")).toBe("project");
});

for (const mode of ["reject", "malformed"] as const) test(`permanent delete ${mode} keeps confirmation and content`, async ({ page }) => {
  const state = await setup(page);
  state[mode] = mode === "reject" ? "当前账号没有删除权限" : "yes";
  await page.goto("/app/trash");
  await page.getByRole("button", { name: "永久删除 冬日短片", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "永久删除项目？" });
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "永久删除", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(mode === "reject" ? state.reject : "未能确认");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("heading", { name: "冬日短片" })).toBeVisible();
});

test("retention validates integer bounds and preserves existing deadlines", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/app/trash");
  await page.getByRole("button", { name: "保留时间", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "回收站保留时间", exact: true });
  for (const invalid of ["0", "366", "1.5", ""]) { await dialog.getByRole("spinbutton", { name: "保留天数" }).fill(invalid); await expect(dialog.getByRole("button", { name: "保存设置" })).toBeDisabled(); }
  await dialog.getByRole("spinbutton", { name: "保留天数" }).fill("7");
  await dialog.getByRole("button", { name: "保存设置" }).click();
  await expect(page.getByText("新移入内容保留 7 天")).toBeVisible();
  await expect(page.getByText("永久删除时间：2026/12/13 10:00")).toBeVisible();
  expect(state.writes).toEqual([{ method: "PATCH", path: "/client/trash/settings", body: { retentionDays: 7 } }]);
});

test("retention permission failure remains visible and does not claim success", async ({ page }) => {
  const state = await setup(page);
  state.reject = "保留时间更新失败";
  await page.goto("/app/trash");
  await page.getByRole("button", { name: "保留时间", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "回收站保留时间", exact: true });
  await dialog.getByRole("spinbutton", { name: "保留天数" }).fill("7");
  await dialog.getByRole("button", { name: "保存设置" }).click();
  await expect(dialog.getByRole("alert")).toContainText(state.reject);
  await expect(page.getByText("保留时间已保存", { exact: true })).toHaveCount(0);
});

for (const view of ["projects", "trash"] as const) test(`visual ${view} lifecycle layout`, async ({ page }) => {
  await setup(page);
  await page.goto(view === "projects" ? "/app/assets" : "/app/trash");
  await expect(page.getByRole("heading", { name: view === "projects" ? "资产" : "回收站", exact: true })).toBeVisible();
  if (view === "projects") await expect(page.getByRole("button", { name: "打开项目 冬日短片" })).toBeVisible();
  else await expect(page.getByRole("heading", { name: "旧镜头", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page).toHaveScreenshot(`${view}-lifecycle.png`, { fullPage: true });
});
