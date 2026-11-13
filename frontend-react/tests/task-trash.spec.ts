import { expect, test, type Page } from "@playwright/test";
import { fixtureTask, mockApi } from "./fixtures";

async function setup(page: Page, status = "已完成", reviewRequired = false, initialURL = "/app/tasks") {
  await mockApi(page, { admin: false });
  const state = { items: [{ ...fixtureTask, status, reviewRequired }], writes: [] as string[], reads: [] as string[], failure: "", malformed: false };
  await page.route("**/api/v1/client/tasks**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === "GET") { state.reads.push(req.url()); return route.fulfill({ json: { items: state.items, total: initialURL.includes("project=") ? 25 : state.items.length, page: Number(new URL(req.url()).searchParams.get("page") || 1), pageSize: 10, counts: { 全部: state.items.length, [status]: state.items.length } } }); }
    state.writes.push(path);
    if (state.failure) return route.fulfill({ status: 409, json: { message: state.failure } });
    if (state.malformed) return route.fulfill({ json: {} });
    state.items = [];
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(initialURL);
  await page.getByRole("button", { name: "海边的一镜 的操作", exact: true }).click();
  return state;
}

test("terminal task moves only after confirmation and keeps assets and ledger", async ({ page }) => {
  const state = await setup(page);
  await page.getByRole("menuitem", { name: "移入回收站", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "将任务移入回收站？" });
  await expect(dialog).toContainText("此操作不退款，财务流水保留");
  await expect(dialog).toContainText("已保存到项目的资产不受影响");
  expect(state.writes).toHaveLength(0);
  await dialog.getByRole("button", { name: "移入回收站", exact: true }).click();
  await expect(page.getByRole("heading", { name: "暂无任务", exact: true })).toBeVisible();
  expect(state.writes).toEqual(["/api/v1/client/tasks/tsk_1/trash"]);
});

test("project scope survives type, status, search and pagination changes", async ({ page }) => {
  const state = await setup(page, "已完成", false, "/app/tasks?project=prj_film&kind=video");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: "返回项目资产", exact: true })).toHaveAttribute("href", /project=prj_film/);
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect.poll(() => new URL(state.reads.at(-1)!).searchParams.get("page")).toBe("2");
  await page.getByRole("group", { name: "按任务类型筛选" }).getByRole("button", { name: "AI-Image", exact: true }).click();
  await expect.poll(() => new URL(state.reads.at(-1)!).searchParams.get("kind")).toBe("image");
  await page.getByRole("button", { name: /^已完成/ }).click();
  await expect.poll(() => new URL(state.reads.at(-1)!).searchParams.get("status")).toBe("已完成");
  await page.getByRole("textbox", { name: "搜索全部任务", exact: true }).fill("冬日");
  await expect.poll(() => new URL(state.reads.at(-1)!).searchParams.get("keyword")).toBe("冬日");
  expect(state.reads.every((url) => new URL(url).searchParams.get("projectId") === "prj_film")).toBe(true);
  await expect(page).toHaveURL(/project=prj_film/);
  expect(state.writes).toHaveLength(0);
});

test("canceling task trash sends no write", async ({ page }) => {
  const state = await setup(page, "失败");
  await page.getByRole("menuitem", { name: "移入回收站", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
  expect(state.writes).toHaveLength(0);
});

for (const status of ["排队中", "生成中", "未知状态"]) test(`${status} task cannot be moved`, async ({ page }) => {
  const state = await setup(page, status);
  await expect(page.getByRole("menuitem", { name: "任务结束后可移入回收站", exact: true })).toBeDisabled();
  expect(state.writes).toHaveLength(0);
});

test("review-required overrides a seemingly terminal status", async ({ page }) => {
  const state = await setup(page, "失败", true);
  await expect(page.getByRole("menuitem", { name: "核对完成后可移入回收站", exact: true })).toBeDisabled();
  expect(state.writes).toHaveLength(0);
});

for (const malformed of [false, true]) test(`task trash ${malformed ? "malformed acknowledgement" : "server conflict"} does not hide task`, async ({ page }) => {
  const state = await setup(page);
  state.malformed = malformed;
  state.failure = malformed ? "" : "任务状态已变化，暂不能删除";
  await page.getByRole("menuitem", { name: "移入回收站", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "移入回收站", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(malformed ? "未能确认" : state.failure);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByText("任务已移入回收站", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "海边的一镜", exact: true })).toBeVisible();
});
