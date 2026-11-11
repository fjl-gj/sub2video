import { expect, test, type Page } from "@playwright/test";
import { mockApi } from "./fixtures";

const imageBytes = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6sV0AAAAASUVORK5CYII=",
  "base64",
);
type Folder = {
  name: string;
  isSystem: boolean;
  desc: string;
  itemCount: number;
};
type FileItem = {
  id: string;
  name: string;
  type: string;
  size: string;
  time: string;
  url: string;
  folderPath?: string[];
};
type Project = {
  id: string;
  name: string;
  desc: string;
  createdAt: string;
  trashed: boolean;
  fileCount: number;
};

async function libraryApi(page: Page) {
  await mockApi(page);
  const state = {
    projects: [
      {
        id: "prj_library",
        name: "短片项目",
        desc: "",
        createdAt: "2026-11-10",
        trashed: false,
        fileCount: 0,
      },
    ] as Project[],
    current: "prj_library",
    folders: new Map<string, Folder[]>(),
    files: new Map<string, FileItem[]>(),
    calls: [] as Array<{
      method: string;
      path: string;
      body?: Record<string, unknown>;
    }>,
  };
  const key = (project: string, path: string[]) =>
    project + ":" + path.join("/");
  function standard(project: string) {
    const folder = (name: string): Folder => ({
      name,
      isSystem: true,
      desc: "",
      itemCount: 0,
    });
    state.folders.set(key(project, []), [folder("资产"), folder("视频")]);
    state.folders.set(
      key(project, ["资产"]),
      ["人物", "场景", "道具", "素材"].map(folder),
    );
    state.folders.set(key(project, ["视频"]), [folder("正片镜头")]);
    for (const path of [
      ["资产", "人物"],
      ["资产", "场景"],
      ["资产", "道具"],
      ["资产", "素材"],
      ["视频", "正片镜头"],
    ])
      state.folders.set(key(project, path), []);
  }
  standard(state.current);
  function tree(project: string, path: string[] = []): Record<string, unknown> {
    return Object.fromEntries(
      (state.folders.get(key(project, path)) ?? []).map((folder) => [
        folder.name,
        {
          isSystem: folder.isSystem,
          desc: folder.desc,
          items: state.files.get(key(project, [...path, folder.name])) ?? [],
          folders: tree(project, [...path, folder.name]),
        },
      ]),
    );
  }
  function relocate(project: string, source: string[], destination: string[]) {
    const previous = key(project, source),
      next = key(project, destination);
    for (const map of [state.folders, state.files])
      for (const [path, value] of [...map.entries()])
        if (path === previous || path.startsWith(previous + "/")) {
          map.delete(path);
          (map as Map<string, unknown>).set(
            next + path.slice(previous.length),
            value,
          );
        }
  }
  await page.route("**/api/v1/client/storage/usage", (route) =>
    route.fulfill({
      json: {
        usedGb: 0.01,
        quotaGb: 10,
        fileCount: [...state.files.values()].reduce(
          (sum, files) => sum + files.length,
          0,
        ),
        projectCount: state.projects.length,
      },
    }),
  );
  await page.route("**/api/v1/client/projects**", async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      method = request.method();
    const path = url.pathname.replace("/api/v1/client/projects", "");
    const parts = path.split("/").filter(Boolean),
      project = parts[0] || state.current,
      operation = parts.slice(1).join("/");
    const body =
      method === "POST" || method === "PATCH"
        ? request.headers()["content-type"]?.includes("application/json")
          ? (request.postDataJSON() as Record<string, unknown>)
          : undefined
        : undefined;
    state.calls.push({ method, path, body });
    if (!parts.length) {
      if (method === "POST") {
        const item = {
          id: "prj_new",
          name: String(body?.name),
          desc: "",
          createdAt: "2026-11-10",
          trashed: false,
          fileCount: 0,
        };
        state.projects.push(item);
        state.current = item.id;
        standard(item.id);
        return route.fulfill({ status: 201, json: { project: item } });
      }
      return route.fulfill({
        json: { items: state.projects, currentProjectId: state.current },
      });
    }
    if (operation === "nodes") {
      const path = (url.searchParams.get("path") || "")
        .split("/")
        .filter(Boolean);
      return route.fulfill({
        json: {
          path,
          folders: state.folders.get(key(project, path)) ?? [],
          items: state.files.get(key(project, path)) ?? [],
        },
      });
    }
    if (operation === "tree")
      return route.fulfill({
        json: {
          ...state.projects.find((item) => item.id === project),
          folders: tree(project),
        },
      });
    if (operation === "assets") {
      const needle = (url.searchParams.get("keyword") || "").toLowerCase(),
        type = url.searchParams.get("type");
      const items = [...state.files.entries()]
        .filter(([path]) => path.startsWith(project + ":"))
        .flatMap(([path, files]) =>
          files.map((file) => ({
            ...file,
            folderPath: path
              .slice(project.length + 1)
              .split("/")
              .filter(Boolean),
          })),
        )
        .filter(
          (file) =>
            (!needle || (file.name + file.id).toLowerCase().includes(needle)) &&
            (!type || file.type === type),
        );
      return route.fulfill({ json: { items, projectId: project } });
    }
    if (operation === "uploads") {
      const destination = (url.searchParams.get("path") || "")
        .split("/")
        .filter(Boolean);
      expect(request.headers()["content-type"]).toContain(
        "multipart/form-data",
      );
      const item: FileItem = {
        id: "ast_uploaded",
        name: "参考.png",
        type: "image",
        size: "1 KB",
        time: "11-10 12:00",
        url: "/api/v1/client/projects/" + project + "/files/ast_uploaded",
      };
      state.files.set(key(project, destination), [
        ...(state.files.get(key(project, destination)) ?? []),
        item,
      ]);
      return route.fulfill({ status: 201, json: { item, path: destination } });
    }
    if (operation.startsWith("files/")) {
      const id = parts[2];
      if (method === "DELETE") {
        for (const [path, files] of state.files)
          if (path.startsWith(project + ":"))
            state.files.set(
              path,
              files.filter((file) => file.id !== id),
            );
        return route.fulfill({ json: { ok: true } });
      }
      expect(request.headers()["authorization"]).toContain("Bearer ");
      return route.fulfill({ contentType: "image/png", body: imageBytes });
    }
    if (operation.startsWith("folders")) {
      const source = (body?.path ?? []) as string[],
        parent =
          operation === "folders" && method === "POST"
            ? (body?.parentPath as string[])
            : source.slice(0, -1);
      const siblings = state.folders.get(key(project, parent)) ?? [];
      if (operation === "folders" && method === "POST") {
        expect(parent.length).toBeGreaterThan(0);
        const folder = {
          name: String(body?.name),
          isSystem: false,
          desc: "",
          itemCount: 0,
        };
        siblings.push(folder);
        state.folders.set(key(project, parent), siblings);
        state.folders.set(key(project, [...parent, folder.name]), []);
        return route.fulfill({
          status: 201,
          json: { path: [...parent, folder.name], folder },
        });
      }
      const folder = siblings.find((folder) => folder.name === source.at(-1));
      if (!folder || folder.isSystem)
        return route.fulfill({
          status: 400,
          json: { message: "系统目录不可修改" },
        });
      if (operation === "folders/delete") {
        if (
          (state.files.get(key(project, source))?.length ?? 0) ||
          (state.folders.get(key(project, source))?.length ?? 0)
        )
          return route.fulfill({
            status: 409,
            json: {
              code: "FOLDER_NOT_EMPTY",
              message: "文件夹不为空，请先移走或删除内容",
            },
          });
        state.folders.set(
          key(project, parent),
          siblings.filter((item) => item !== folder),
        );
        state.folders.delete(key(project, source));
        return route.fulfill({ json: { ok: true, path: parent } });
      }
      const destination =
        operation === "folders/move"
          ? (body?.destinationPath as string[])
          : parent;
      const name =
        operation === "folders/move" ? folder.name : String(body?.name);
      const targetSiblings = state.folders.get(key(project, destination)) ?? [];
      if (targetSiblings.some((item) => item.name === name && item !== folder))
        return route.fulfill({
          status: 409,
          json: { code: "FOLDER_EXISTS", message: "同名文件夹已存在" },
        });
      state.folders.set(
        key(project, parent),
        siblings.filter((item) => item !== folder),
      );
      state.folders.set(key(project, destination), [
        ...(state.folders.get(key(project, destination)) ?? []),
        { ...folder, name },
      ]);
      relocate(project, source, [...destination, name]);
      return route.fulfill({
        json: { path: [...destination, name], folder: { ...folder, name } },
      });
    }
    return route.fulfill({
      status: 501,
      json: { message: "测试未覆盖该项目操作" },
    });
  });
  return { ...state, state, key, standard };
}

test("project creation, upload, authenticated download and file deletion complete through the real contracts", async ({
  page,
}) => {
  const { state } = await libraryApi(page);
  await page.goto("/app/assets");
  await page.getByRole("button", { name: "新建项目", exact: true }).click();
  await page.getByLabel("项目名称", { exact: true }).fill("新短片");
  await page.getByRole("button", { name: "创建项目", exact: true }).click();
  await expect(
    page.getByRole("navigation", { name: "资产目录" }),
  ).toContainText("新短片");
  await page
    .getByLabel("选择上传素材", { exact: true })
    .setInputFiles({
      name: "参考.png",
      mimeType: "image/png",
      buffer: imageBytes,
    });
  await expect(
    page.getByRole("button", { name: "预览 参考.png" }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "资产目录" }),
  ).toContainText("素材");
  expect(
    state.calls.some(
      (call) => call.method === "POST" && call.path === "/prj_new/uploads",
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "参考.png 的操作" }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "下载文件" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("参考.png");
  const stream = await download.createReadStream();
  if (!stream) throw new Error("浏览器没有提供下载内容");
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks)).toEqual(imageBytes);
  await page.getByRole("button", { name: "参考.png 的操作" }).click();
  await page.getByRole("menuitem", { name: "删除文件" }).click();
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(page.getByRole("button", { name: "预览 参考.png" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("heading", { name: "这个文件夹还空着" }),
  ).toBeVisible();
});

test("custom folders can be created, renamed, moved and deleted without changing system folders", async ({
  page,
}) => {
  const { state } = await libraryApi(page);
  await page.goto("/app/assets?project=prj_library&folder=资产/素材");
  await page.getByRole("button", { name: "新建文件夹", exact: true }).click();
  await page.getByLabel("文件夹名称", { exact: true }).fill("镜头参考");
  await page.getByRole("button", { name: "创建文件夹", exact: true }).click();
  await expect(
    page.getByRole("navigation", { name: "资产目录" }),
  ).toContainText("镜头参考");
  await page.getByRole("button", { name: "返回上一级目录" }).click();
  await page.getByRole("button", { name: "镜头参考 文件夹操作" }).click();
  await page.getByRole("menuitem", { name: "重命名文件夹" }).click();
  await page.getByLabel("文件夹名称", { exact: true }).fill("镜头草图");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "确认", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "打开文件夹 镜头草图" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "镜头草图 文件夹操作" }).click();
  await page.getByRole("menuitem", { name: "移动文件夹" }).click();
  await page.getByLabel("目标目录", { exact: true }).click();
  await expect(
    page.getByRole("option", { name: "资产 / 素材 / 镜头草图", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("option", { name: "资产 / 场景", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "确认", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "打开文件夹 镜头草图" }),
  ).toHaveCount(0);
  expect(
    state.calls.some(
      (call) =>
        call.path === "/prj_library/folders/move" &&
        JSON.stringify(call.body?.destinationPath) === '["资产","场景"]',
    ),
  ).toBe(true);
  await page.goto("/app/assets?project=prj_library&folder=资产/场景");
  await page.getByRole("button", { name: "镜头草图 文件夹操作" }).click();
  await page.getByRole("menuitem", { name: "删除文件夹" }).click();
  await page
    .getByRole("button", { name: "确认删除文件夹", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "打开文件夹 镜头草图" }),
  ).toHaveCount(0);
  await page.goto("/app/assets?project=prj_library&folder=资产");
  await expect(
    page.getByRole("button", { name: "人物 文件夹操作" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "打开文件夹 人物" }),
  ).toBeVisible();
});

test("nonempty directory deletion stays rejected and preserves every item", async ({
  page,
}) => {
  const { state, key } = await libraryApi(page);
  state.folders.set(key("prj_library", ["资产", "素材"]), [
    { name: "已有素材", isSystem: false, desc: "", itemCount: 1 },
  ]);
  state.folders.set(key("prj_library", ["资产", "素材", "已有素材"]), []);
  state.files.set(key("prj_library", ["资产", "素材", "已有素材"]), [
    {
      id: "ast_keep",
      name: "保留.png",
      type: "image",
      size: "1 KB",
      time: "",
      url: "/api/v1/client/projects/prj_library/files/ast_keep",
    },
  ]);
  await page.goto("/app/assets?project=prj_library&folder=资产/素材");
  await page.getByRole("button", { name: "已有素材 文件夹操作" }).click();
  await page.getByRole("menuitem", { name: "删除文件夹" }).click();
  await page.getByRole("button", { name: "确认删除文件夹" }).click();
  await expect(
    page.getByRole("dialog").getByText("文件夹不为空，请先移走或删除内容"),
  ).toBeVisible();
  expect(
    state.files.get(key("prj_library", ["资产", "素材", "已有素材"])),
  ).toHaveLength(1);
  expect(state.calls.some((call) => call.method === "DELETE")).toBe(false);
});

test("asset search reaches another directory in the same project and opens its real location", async ({
  page,
}) => {
  const { state, key } = await libraryApi(page);
  state.files.set(key("prj_library", ["资产", "场景"]), [
    {
      id: "ast_mountain",
      name: "远山.png",
      type: "image",
      size: "1 KB",
      time: "",
      url: "/api/v1/client/projects/prj_library/files/ast_mountain",
    },
  ]);
  await page.goto("/app/assets?project=prj_library&folder=资产/素材");
  await expect(
    page.getByRole("heading", { name: "这个文件夹还空着" }),
  ).toBeVisible();
  await page.getByLabel("搜索当前项目全部文件").fill("远山");
  await expect(
    page.getByRole("button", { name: "预览 远山.png" }),
  ).toBeVisible();
  await page.getByTitle("打开所在目录", { exact: true }).click();
  await expect(
    page.getByRole("navigation", { name: "资产目录" }),
  ).toContainText("场景");
  await expect(page.getByLabel("搜索当前项目全部文件")).toBeEmpty();
  await expect(
    page.getByRole("button", { name: "预览 远山.png" }),
  ).toBeVisible();
});

test("task search sends a server keyword and finds a task beyond the loaded page", async ({
  page,
}) => {
  await mockApi(page);
  const calls: Array<{ keyword: string; page: string }> = [];
  await page.route(/\/api\/v1\/client\/tasks(?:\?.*)?$/, async (route) => {
    const url = new URL(route.request().url()),
      keyword = url.searchParams.get("keyword") ?? "",
      pageNumber = url.searchParams.get("page") ?? "1";
    calls.push({ keyword, page: pageNumber });
    const item = {
      id: keyword ? "tsk_far" : "tsk_first",
      title: keyword ? "远山镜头" : "第一页镜头",
      mode: "文生视频",
      status: "已完成",
      progress: 100,
      duration: "6 秒",
      resolution: "768P",
      cost: 0.18,
      time: "11-10 12:00",
    };
    await route.fulfill({
      json: {
        items: [item],
        total: keyword ? 1 : 25,
        page: Number(pageNumber),
        pageSize: 10,
        counts: { 全部: keyword ? 1 : 25, 已完成: keyword ? 1 : 25 },
      },
    });
  });
  await page.goto("/app/tasks");
  await expect(page.getByText("第一页镜头", { exact: true })).toBeVisible();
  await page.getByLabel("搜索全部任务").fill("远山");
  await expect(page.getByText("远山镜头", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "下一页", exact: true }),
  ).toBeDisabled();
  expect(
    calls.some((call) => call.keyword === "远山" && call.page === "1"),
  ).toBe(true);
  await expect(page.getByText("第一页镜头", { exact: true })).toHaveCount(0);
});

test("task reconfiguration opens a confirmation in creation without buying a new task", async ({
  page,
}) => {
  await mockApi(page);
  let paidRequests = 0;
  await page.route("**/api/v1/client/tasks", async (route) => {
    if (route.request().method() === "POST") paidRequests += 1;
    await route.fallback();
  });
  await page.route("**/api/v1/client/tasks/tsk_restore", (route) =>
    route.fulfill({
      json: {
        id: "tsk_restore",
        title: "可重新配置的镜头",
        mode: "文生视频",
        modeId: "mode_text",
        modelId: "model_h3",
        prompt: "清晨的山谷",
        status: "失败",
        progress: 0,
        duration: "6 秒",
        durationSeconds: 6,
        resolution: "768p",
        aspectRatio: "16:9",
        generateAudio: false,
        cost: 0.18,
        time: "",
        refundAmount: 0.18,
        failureReason: "已失败",
        executionWaiting: false,
        deliveryStatus: "not_ready",
        downloadUrl: "",
        sourceMeta: {},
        createdAt: "2026-11-10T02:00:00Z",
      },
    }),
  );
  await page.goto("/app/tasks/tsk_restore");
  await page.getByRole("link", { name: "重新配置", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/create\?fromTask=tsk_restore$/);
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(paidRequests).toBe(0);
});

test("a duplicate folder name leaves the rename form and both original directories intact", async ({
  page,
}) => {
  const { state, key } = await libraryApi(page);
  state.folders.set(key("prj_library", ["资产", "素材"]), [
    { name: "旧目录", isSystem: false, desc: "", itemCount: 0 },
    { name: "已有目录", isSystem: false, desc: "", itemCount: 0 },
  ]);
  state.folders.set(key("prj_library", ["资产", "素材", "旧目录"]), []);
  state.folders.set(key("prj_library", ["资产", "素材", "已有目录"]), []);
  await page.goto("/app/assets?project=prj_library&folder=资产/素材");
  await page.getByRole("button", { name: "旧目录 文件夹操作" }).click();
  await page.getByRole("menuitem", { name: "重命名文件夹" }).click();
  await page.getByLabel("文件夹名称", { exact: true }).fill("已有目录");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "确认", exact: true })
    .click();
  await expect(
    page.getByRole("dialog").getByText("同名文件夹已存在"),
  ).toBeVisible();
  await expect(page.getByLabel("文件夹名称", { exact: true })).toHaveValue(
    "已有目录",
  );
  expect(
    state.folders
      .get(key("prj_library", ["资产", "素材"]))
      ?.map((folder) => folder.name),
  ).toEqual(["旧目录", "已有目录"]);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "取消", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "打开文件夹 旧目录" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "打开文件夹 已有目录" }),
  ).toBeVisible();
});
