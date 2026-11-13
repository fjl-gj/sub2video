import { expect, test, type Page } from "@playwright/test";
import { mockApi } from "./fixtures";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
const image = (index: number) => ({ name: `img-${String(index).padStart(2, "0")}.png`, mimeType: "image/png", buffer: png });
type Call = { name: string; project: string; path: string };
type Item = { id: string; name: string; type: string; url: string; size: string; time: string };

async function setup(page: Page, location = "/app/assets?project=prj_a&folder=资产/人物") {
  await mockApi(page, { admin: false });
  const state = { calls: [] as Call[], reads: [] as string[], saved: [] as (Call & { item: Item })[], failures: new Map<string, number>(), ack: "", networkFailure: false, gate: null as Promise<void> | null, active: 0, maxActive: 0 };
  await page.route("**/api/v1/client/projects**", async (route) => {
    const req = route.request(), url = new URL(req.url());
    const project = url.pathname.split("/")[5] || "";
    if (req.method() === "GET") {
      state.reads.push(url.pathname + url.search);
      if (url.pathname.includes("/files/")) return route.fulfill({ body: png, contentType: "image/png" });
      if (url.pathname.endsWith("/nodes")) return route.fulfill({ json: { path: (url.searchParams.get("path") || "").split("/").filter(Boolean), folders: [{ name: "子目录", isSystem: false, desc: "", itemCount: 0 }], items: state.saved.filter(item => item.project === project && item.path === (url.searchParams.get("path") || "")).map(item => item.item) } });
      if (url.pathname.endsWith("/assets")) return route.fulfill({ json: { projectId: project, items: [] } });
      return route.fulfill({ json: { currentProjectId: "prj_a", items: [{ id: "prj_a", name: "素材项目", isDefault: true, trashed: false, createdAt: "2026-11-13", fileCount: 0 }, { id: "prj_b", name: "其他项目", isDefault: false, trashed: false, createdAt: "2026-11-13", fileCount: 0 }] } });
    }
    expect(req.method()).toBe("POST");
    expect(url.pathname).toMatch(/\/uploads$/);
    const name = /filename="([^"]+)"/.exec(req.postDataBuffer()!.toString("utf8"))?.[1] || "";
    expect(name).not.toBe("");
    const call = { name, project, path: url.searchParams.get("path") || "" };
    state.calls.push(call);
    state.active++;
    state.maxActive = Math.max(state.maxActive, state.active);
    try {
      if (state.gate) await state.gate;
      if (state.networkFailure) return await route.abort("failed");
      if ((state.failures.get(name) || 0) > 0) {
        state.failures.set(name, state.failures.get(name)! - 1);
        return await route.fulfill({ status: 503, json: { message: "存储暂时不可用" } });
      }
      const id = `asset_${state.calls.length}`;
      const item = { id, name, type: "image", url: `/api/v1/client/projects/${project}/files/${id}`, size: "1 KB", time: "2026-11-13" };
      state.saved.push({ ...call, item });
      const response = { item: { ...item }, path: call.path.split("/") };
      if (state.ack === "id") response.item.id = "";
      if (state.ack === "path") response.path = ["资产", "其他目录"];
      if (state.ack === "project") response.item.url = `/api/v1/client/projects/prj_b/files/${id}`;
      if (state.ack === "asset") response.item.url = `/api/v1/client/projects/${project}/files/another_asset`;
      return await route.fulfill({ status: 201, json: response });
    } finally { state.active--; }
  });
  await page.goto(location);
  await expect(page.getByRole("button", { name: "打开项目 素材项目", exact: true })).toBeVisible();
  return state;
}
function changeSession(page: Page) {
  return page.evaluate(() => {
    const key = "s2v_client_auth_session";
    const session = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify({ ...session, id: "different-session" }));
  });
}

test("ten images are selected once and uploaded sequentially without a new batch API", async ({ page }) => {
  const state = await setup(page);
  const input = page.getByLabel("选择上传素材", { exact: true });
  await expect(input).toHaveAttribute("multiple", "");
  await input.setInputFiles(Array.from({ length: 10 }, (_, index) => image(index + 1)));
  await expect(page.getByText("已上传 10/10 个素材", { exact: true })).toBeVisible();
  expect(state.calls.map(item => item.name)).toEqual(Array.from({ length: 10 }, (_, index) => image(index + 1).name));
  expect(state.calls.every(item => item.project === "prj_a" && item.path === "资产/人物")).toBe(true);
  expect(state.maxActive).toBe(1);
});

test("an unchanged root view navigates only once after the complete batch", async ({ page }) => {
  const state = await setup(page, "/app/assets?project=prj_a");
  let release!: () => void;
  state.gate = new Promise<void>(resolve => { release = resolve; });
  await page.getByLabel("选择上传素材", { exact: true }).setInputFiles([image(1), image(2)]);
  await expect.poll(() => state.calls.length).toBe(1);
  expect(new URL(page.url()).searchParams.get("folder")).toBeNull();
  let finish!: () => void;
  state.gate = new Promise<void>(resolve => { finish = resolve; });
  release();
  await expect.poll(() => state.calls.length).toBe(2);
  expect(new URL(page.url()).searchParams.get("folder")).toBeNull();
  finish();
  await expect(page.getByText("已上传 2/2 个素材", { exact: true })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("folder")).toBe("资产/素材");
  expect(state.calls.every(item => item.path === "资产/素材")).toBe(true);
  await expect(page.getByText("img-01.png", { exact: true })).toBeVisible();
  await expect(page.getByText("img-02.png", { exact: true })).toBeVisible();
});

test("pending batches disable duplicate selection and keep a synchronous lock", async ({ page }) => {
  const state = await setup(page);
  let release!: () => void;
  state.gate = new Promise<void>(resolve => { release = resolve; });
  const input = page.getByLabel("选择上传素材", { exact: true });
  await input.setInputFiles([image(1), image(2)]);
  await expect.poll(() => state.calls.length).toBe(1);
  await expect(input).toBeDisabled();
  await expect(page.getByRole("button", { name: "上传素材", exact: true })).toBeDisabled();
  await input.setInputFiles([image(3)]);
  expect(state.calls).toHaveLength(1);
  release();
  await expect(page.getByText("已上传 2/2 个素材", { exact: true })).toBeVisible();
  expect(state.calls.map(item => item.name)).toEqual([image(1).name, image(2).name]);
});

for (const change of ["project", "directory", "search"] as const) test(`changing ${change} preserves the view and the original batch destination`, async ({ page }) => {
  const state = await setup(page);
  let release!: () => void;
  state.gate = new Promise<void>(resolve => { release = resolve; });
  await page.getByLabel("选择上传素材", { exact: true }).setInputFiles([image(1), image(2)]);
  await expect.poll(() => state.calls.length).toBe(1);
  if (change === "project") await page.getByRole("button", { name: "打开项目 其他项目", exact: true }).click();
  if (change === "directory") await page.getByRole("button", { name: "打开文件夹 子目录", exact: true }).click();
  if (change === "search") await page.getByRole("textbox", { name: "搜索当前项目全部文件", exact: true }).fill("保留搜索");
  release();
  await expect(page.getByText("已上传 2/2 个素材", { exact: true })).toBeVisible();
  expect(state.calls.every(item => item.project === "prj_a" && item.path === "资产/人物")).toBe(true);
  if (change === "project") expect(new URL(page.url()).searchParams.get("project")).toBe("prj_b");
  if (change === "directory") expect(new URL(page.url()).searchParams.get("folder")).toBe("资产/人物/子目录");
  if (change === "search") await expect(page.getByRole("textbox", { name: "搜索当前项目全部文件", exact: true })).toHaveValue("保留搜索");
});

test("partial failures retry only their files and preserve all successful uploads", async ({ page }) => {
  const state = await setup(page);
  state.failures.set(image(3).name, 1);
  state.failures.set(image(7).name, 1);
  await page.getByLabel("选择上传素材", { exact: true }).setInputFiles(Array.from({ length: 10 }, (_, index) => image(index + 1)));
  await expect(page.getByText("已上传 8/10 个素材，2 个失败", { exact: true })).toBeVisible();
  await expect(page.getByText(/img-03.png：存储暂时不可用；img-07.png：存储暂时不可用/)).toBeVisible();
  await page.getByRole("button", { name: "仅重试失败", exact: true }).click();
  await expect(page.getByText("已上传 10/10 个素材", { exact: true })).toBeVisible();
  expect(state.calls.slice(10).map(item => item.name)).toEqual([image(3).name, image(7).name]);
  expect(state.saved).toHaveLength(10);
  expect(state.maxActive).toBe(1);
  await expect(page.getByRole("button", { name: "仅重试失败", exact: true })).toHaveCount(0);
});

test("invalid single-file sizes name the files and leave valid images uploadable", async ({ page }) => {
  const state = await setup(page);
  await page.getByLabel("选择上传素材", { exact: true }).setInputFiles([image(1), { name: "too-large.png", mimeType: "image/png", buffer: Buffer.alloc(12 * 1024 * 1024 + 1) }, { name: "empty.png", mimeType: "image/png", buffer: Buffer.alloc(0) }]);
  await expect(page.getByText("已上传 1/3 个素材，2 个失败", { exact: true })).toBeVisible();
  await expect(page.getByText(/too-large.png：请选择非空且不超过 12MB 的文件；empty.png：请选择非空且不超过 12MB 的文件/)).toBeVisible();
  expect(state.calls.map(item => item.name)).toEqual([image(1).name]);
});

for (const ack of ["id", "path", "project", "asset"]) test(`invalid ${ack} acknowledgement is never counted as success or blindly retried`, async ({ page }) => {
  const state = await setup(page);
  state.ack = ack;
  await page.getByLabel("选择上传素材", { exact: true }).setInputFiles([image(1)]);
  await expect(page.getByText("已上传 0/1 个素材，1 个失败", { exact: true })).toBeVisible();
  await expect(page.getByText(/img-01.png：上传结果未确认，请先核对原项目目录/)).toBeVisible();
  await expect(page.getByRole("button", { name: "仅重试失败", exact: true })).toHaveCount(0);
  expect(state.calls).toHaveLength(1);
});

test("network uncertainty retains a named warning instead of offering a duplicate upload", async ({ page }) => {
  const state = await setup(page);
  state.networkFailure = true;
  await page.getByLabel("选择上传素材", { exact: true }).setInputFiles([image(1)]);
  await expect(page.getByText(/img-01.png：上传结果未确认，请先核对原项目目录/)).toBeVisible();
  await expect(page.getByRole("button", { name: "仅重试失败", exact: true })).toHaveCount(0);
  expect(state.calls).toHaveLength(1);
});

test("a session change stops the remaining files and skips old-batch cache refresh", async ({ page }) => {
  const state = await setup(page);
  let release!: () => void;
  state.gate = new Promise<void>(resolve => { release = resolve; });
  await page.getByLabel("选择上传素材", { exact: true }).setInputFiles([image(1), image(2)]);
  await expect.poll(() => state.calls.length).toBe(1);
  const reads = state.reads.length;
  await changeSession(page);
  release();
  await expect(page.getByRole("button", { name: "上传素材", exact: true })).toBeEnabled();
  expect(state.calls).toHaveLength(1);
  expect(state.reads).toHaveLength(reads);
  await expect(page.getByRole("button", { name: "仅重试失败", exact: true })).toHaveCount(0);
  await expect(page.getByText(/已上传 \d/)).toHaveCount(0);
});

test("a failed-batch retry cannot send old project files under a new session", async ({ page }) => {
  const state = await setup(page);
  state.failures.set(image(1).name, 1);
  await page.getByLabel("选择上传素材", { exact: true }).setInputFiles([image(1)]);
  await expect(page.getByRole("button", { name: "仅重试失败", exact: true })).toBeVisible();
  const reads = state.reads.length;
  await changeSession(page);
  await page.getByRole("button", { name: "仅重试失败", exact: true }).click();
  await expect(page.getByRole("button", { name: "仅重试失败", exact: true })).toHaveCount(0);
  expect(state.calls).toHaveLength(1);
  expect(state.reads).toHaveLength(reads);
});
