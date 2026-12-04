import { expect, test } from "@playwright/test";
import { mockApi } from "./fixtures";

test("wallet shows real response values, paginates the ledger and redeems a code", async ({
  page,
}) => {
  await mockApi(page);
  let balance = 88.5;
  await page.route("**/api/v1/client/wallet**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/redeem")) {
      expect(route.request().postDataJSON()).toEqual({ code: "TEST-CREDIT" });
      balance += 50;
      await route.fulfill({ json: { credited: 50, wallet: { balance } } });
    } else if (url.pathname.endsWith("/transactions")) {
      const secondPage = url.searchParams.get("page") === "2";
      await route.fulfill({
        json: {
          items: [
            {
              id: secondPage ? "ledger-11" : "ledger-1",
              type: "任务消费",
              amount: -2,
              desc: secondPage ? "较早的镜头消费" : "晨雾镜头消费",
              time: "11-10 12:00",
            },
          ],
          total: 11,
          page: secondPage ? 2 : 1,
          pageSize: 10,
        },
      });
    } else await route.fulfill({ json: { balance, products: [] } });
  });
  await page.goto("/app/wallet");
  await expect(
    page.getByRole("heading", { name: "钱包", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("可用余额")).toHaveText("¥88.50");
  await expect(page.getByText("晨雾镜头消费")).toBeVisible();
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(page.getByText("较早的镜头消费")).toBeVisible();
  await page.getByLabel("兑换码", { exact: true }).fill("TEST-CREDIT");
  await page.getByRole("button", { name: "确认兑换", exact: true }).click();
  await expect(page.getByLabel("可用余额")).toHaveText("¥138.50");
  await expect(page.getByRole("link", { name: /余额/ })).toContainText(
    "138.50",
  );
  await expect(page.getByLabel("兑换码", { exact: true })).toBeEmpty();
});

test("wallet separates a failed balance request from an empty ledger", async ({
  page,
}) => {
  await mockApi(page);
  await page.route("**/api/v1/client/wallet**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/transactions"))
      await route.fulfill({
        json: { items: [], total: 0, page: 1, pageSize: 10 },
      });
    else
      await route.fulfill({
        status: 503,
        json: { message: "余额服务暂不可用" },
      });
  });
  await page.goto("/app/wallet");
  await expect(page.getByText("余额服务暂不可用")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "还没有收支记录" }),
  ).toBeVisible();
  await expect(page.getByLabel("可用余额")).toHaveCount(0);
});

test("asset deep links restore a directory and preview an authenticated image", async ({
  page,
}) => {
  await mockApi(page);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6sV0AAAAASUVORK5CYII=",
    "base64",
  );
  await page.route("**/api/v1/client/projects**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/files/ast_character"))
      await route.fulfill({ contentType: "image/png", body: png });
    else if (url.pathname.endsWith("/assets")) {
      await route.fulfill({ json: { items: [], projectId: "prj_client" } });
    } else if (url.pathname.endsWith("/nodes")) {
      expect(url.searchParams.get("path")).toBe("资产/人物");
      await route.fulfill({
        json: {
          path: ["资产", "人物"],
          folders: [],
          items: [
            {
              id: "ast_character",
              name: "阿璃.png",
              type: "image",
              size: "1 KB",
              time: "11-10 12:00",
              url: "/api/v1/client/projects/prj_client/files/ast_character",
            },
          ],
        },
      });
    } else
      await route.fulfill({
        json: {
          items: [
            {
              id: "prj_client",
              name: "短片项目",
              desc: "",
              createdAt: "2026-11-10",
              trashed: false,
              fileCount: 1,
            },
          ],
          currentProjectId: "prj_client",
        },
      });
  });
  await page.goto(
    "/app/assets?project=prj_client&folder=%E8%B5%84%E4%BA%A7%2F%E4%BA%BA%E7%89%A9",
  );
  await expect(
    page.getByRole("heading", { name: "资产", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "资产目录" }),
  ).toContainText("人物");
  await page
    .getByRole("button", { name: "预览 阿璃.png", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByRole("dialog").getByRole("img", { name: "阿璃.png" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByLabel("搜索当前项目全部文件").fill("不存在的文件");
  await expect(
    page.getByRole("heading", { name: "没有找到匹配的素材" }),
  ).toBeVisible();
});

test("asset deletion requires confirmation and surfaces server refusal", async ({
  page,
}) => {
  await mockApi(page);
  let deleteRequests = 0;
  await page.route("**/api/v1/client/projects**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "DELETE") {
      deleteRequests += 1;
      await route.fulfill({
        status: 409,
        json: { message: "此文件正在使用，请稍后重试" },
      });
    } else if (url.pathname.endsWith("/nodes"))
      await route.fulfill({
        json: {
          path: ["资产", "素材"],
          folders: [],
          items: [
            {
              id: "ast_audio",
              name: "环境音.wav",
              type: "audio",
              size: "2 MB",
              time: "11-10 12:00",
              url: "/api/v1/client/projects/prj_client/files/ast_audio",
            },
          ],
        },
      });
    else
      await route.fulfill({
        json: {
          items: [
            {
              id: "prj_client",
              name: "短片项目",
              desc: "",
              createdAt: "2026-11-10",
              trashed: false,
              fileCount: 1,
            },
          ],
          currentProjectId: "prj_client",
        },
      });
  });
  await page.goto(
    "/app/assets?project=prj_client&folder=%E8%B5%84%E4%BA%A7%2F%E7%B4%A0%E6%9D%90",
  );
  await page.getByRole("button", { name: "环境音.wav 的操作" }).click();
  await page.getByRole("menuitem", { name: "删除文件" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(deleteRequests).toBe(0);
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(
    page.getByRole("dialog").getByText("此文件正在使用，请稍后重试"),
  ).toBeVisible();
  expect(deleteRequests).toBe(1);
  await page.getByRole("button", { name: "保留文件", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "预览 环境音.wav" }),
  ).toBeVisible();
});

test("tasks paginate, filter by status and keep empty results explicit", async ({
  page,
}) => {
  await mockApi(page);
  await page.route("**/api/v1/client/tasks**", async (route) => {
    const url = new URL(route.request().url());
    const secondPage = url.searchParams.get("page") === "2";
    const empty = url.searchParams.get("status") === "失败";
    await route.fulfill({
      json: {
        items: empty
          ? []
          : [
              {
                id: secondPage ? "tsk_second" : "tsk_first",
                title: secondPage ? "夜景镜头" : "晨雾镜头",
                mode: "文生视频",
                status: "已完成",
                progress: 100,
                duration: "6 秒",
                resolution: "768P",
                cost: 1.2,
                time: "11-10 12:00",
              },
            ],
        total: empty ? 0 : 11,
        page: secondPage ? 2 : 1,
        pageSize: 10,
        counts: { 全部: 11, 排队中: 0, 生成中: 0, 已完成: 11, 失败: 0 },
      },
    });
  });
  await page.goto("/app/tasks");
  await expect(
    page.getByRole("heading", { name: "任务", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("晨雾镜头", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(page.getByText("夜景镜头", { exact: true })).toBeVisible();
  if (await page.getByRole("combobox", { name: "任务状态" }).isVisible()) {
    await page.getByRole("combobox", { name: "任务状态" }).click();
    await page.getByRole("option", { name: "失败", exact: true }).click();
  } else await page.getByRole("button", { name: /失败/ }).click();
  await expect(
    page.getByRole("heading", { name: "暂无失败的任务" }),
  ).toBeVisible();
});

test("delivered task saves to the chosen project and links to its real destination", async ({
  page,
}) => {
  await mockApi(page);
  await page.route("**/api/v1/mock-video", (route) =>
    route.fulfill({ contentType: "video/mp4", body: "" }),
  );
  let saved = false;
  const detail = () => ({
    id: "tsk_delivery",
    title: "完成的镜头",
    mode: "文生视频",
    status: "已完成",
    progress: 100,
    duration: "6 秒",
    resolution: "768P",
    aspectRatio: "16:9",
    generateAudio: false,
    cost: 1.2,
    time: "",
    refundAmount: 0,
    failureReason: "",
    executionWaiting: false,
    deliveryStatus: "ready",
    downloadUrl: "/api/v1/mock-video",
    createdAt: "2026-11-10T12:00:00+08:00",
    updatedAt: "2026-11-10T12:00:00+08:00",
    savedToProject: saved,
    ...(saved
      ? {
          savedDestination: {
            projectId: "prj_client",
            folderPath: ["视频", "正片镜头"],
          },
        }
      : {}),
  });
  await page.route("**/api/v1/client/tasks/tsk_delivery**", async (route) => {
    if (route.request().url().endsWith("/save-to-project")) {
      expect(route.request().postDataJSON()).toEqual({
        projectId: "prj_client",
        folderPath: ["视频", "正片镜头"],
      });
      saved = true;
      await route.fulfill({
        json: { asset: { id: "ast_saved" }, path: ["视频", "正片镜头"] },
      });
    } else await route.fulfill({ json: detail() });
  });
  await page.route(/\/api\/v1\/client\/projects(?:\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: "prj_client",
            name: "短片项目",
            desc: "",
            createdAt: "2026-11-10",
            trashed: false,
            fileCount: 0,
          },
        ],
        currentProjectId: "prj_client",
      },
    }),
  );
  await page.goto("/app/tasks/tsk_delivery");
  await expect(page.getByRole("heading", { name: "完成的镜头" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "下载成片", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "保存到资产", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("短片项目");
  await page.getByRole("button", { name: "保存成片", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "在资产中查看" }),
  ).toHaveAttribute(
    "href",
    "/app/assets?project=prj_client&folder=%E8%A7%86%E9%A2%91%2F%E6%AD%A3%E7%89%87%E9%95%9C%E5%A4%B4",
  );
});

test("cancel only reports a refund after the server confirms it", async ({
  page,
}) => {
  await mockApi(page);
  let cancelled = false;
  await page.route("**/api/v1/client/tasks/tsk_cancel**", async (route) => {
    if (route.request().url().endsWith("/cancel")) {
      cancelled = true;
      await route.fulfill({
        json: {
          task: { id: "tsk_cancel", status: "失败" },
          refundAmount: 2,
          wallet: { balance: 102 },
        },
      });
    } else
      await route.fulfill({
        json: {
          id: "tsk_cancel",
          title: "排队的镜头",
          mode: "文生视频",
          status: cancelled ? "失败" : "排队中",
          progress: 0,
          duration: "6 秒",
          resolution: "768P",
          aspectRatio: "16:9",
          generateAudio: false,
          cost: 2,
          time: "",
          refundAmount: cancelled ? 2 : 0,
          failureReason: cancelled ? "用户取消" : "",
          executionWaiting: false,
          canCancel: !cancelled,
          deliveryStatus: "not_ready",
          downloadUrl: "",
          createdAt: "2026-11-10T12:00:00+08:00",
          updatedAt: "2026-11-10T12:00:00+08:00",
        },
      });
  });
  await page.goto("/app/tasks/tsk_cancel");
  await expect(page.getByRole("button", { name: "下载成片" })).toBeDisabled();
  await page.getByRole("button", { name: "取消任务", exact: true }).click();
  expect(cancelled).toBe(false);
  await page.getByRole("button", { name: "确认取消任务", exact: true }).click();
  await expect(page.getByText("已退款 ¥2.00", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "取消任务", exact: true }),
  ).toHaveCount(0);
});

test("visual wallet workspace", async ({ page }) => {
  await mockApi(page);
  await page.goto("/app/wallet");
  await expect(page.getByLabel("可用余额")).toHaveText("¥256.00");
  await expect(page.getByText("海边的一镜", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await expect(page).toHaveScreenshot("client-wallet.png", {
    fullPage: true,
    animations: "disabled",
  });
});

test("visual task list workspace", async ({ page }) => {
  await mockApi(page);
  await page.goto("/app/tasks");
  await expect(page.getByText("海边的一镜", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await expect(page).toHaveScreenshot("client-tasks.png", {
    fullPage: true,
    animations: "disabled",
  });
});

test("visual asset workspace", async ({ page }) => {
  await mockApi(page);
  await page.goto("/app/assets");
  await expect(
    page.getByRole("navigation", { name: "资产目录" }),
  ).toContainText("我的第一部短片");
  await expect(
    page.getByRole("button", { name: "打开文件夹 资产", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await expect(page).toHaveScreenshot("client-assets.png", {
    fullPage: true,
    animations: "disabled",
  });
});

test("visual task detail workspace", async ({ page }) => {
  await mockApi(page);
  await page.route("**/api/v1/client/tasks/tsk_visual", (route) =>
    route.fulfill({
      json: {
        id: "tsk_visual",
        title: "雨后城市的长镜头",
        mode: "文生视频",
        status: "生成中",
        progress: 68,
        duration: "6 秒",
        resolution: "768P",
        aspectRatio: "16:9",
        generateAudio: true,
        prompt: "雨后街道上的倒影与暖色路灯，镜头缓缓向前推进。",
        cost: 0.18,
        time: "",
        refundAmount: 0,
        failureReason: "",
        executionWaiting: false,
        deliveryStatus: "not_ready",
        downloadUrl: "",
        createdAt: "2026-11-10T02:00:00Z",
        updatedAt: "2026-11-10T02:01:00Z",
      },
    }),
  );
  await page.goto("/app/tasks/tsk_visual");
  await expect(
    page.getByRole("heading", { name: "雨后城市的长镜头" }),
  ).toBeVisible();
  await expect(
    page.getByRole("progressbar", { name: "生成进度" }),
  ).toHaveAttribute("aria-valuenow", "68");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await expect(page).toHaveScreenshot("client-task-detail.png", {
    fullPage: true,
    animations: "disabled",
  });
});
