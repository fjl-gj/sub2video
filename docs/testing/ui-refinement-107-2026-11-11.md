# 107 界面精简与层级调整验收（2026-11-11）

本轮针对“废话、小字过多、组件缺少节奏”的反馈，只调整现有浅色 shadcn 工作台。用户端仍为创作、任务、资产、钱包；管理端仍为供应商、客户、任务。没有改动 Gin 业务代码、数据库结构或供应商配置。

## 页面变化

- 创作：标题缩为“视频创作”；删除英文眉题、口号、编辑器脚注和重复快捷入口。保留 + / @、模式、偏好、估价与生成。输入框、操作栏、模板、最近任务分出主次，金额与主按钮更突出。
- 模板：只显示插图和标题。桌面六张一排，手机横向滑动；说明、素材要求和应用确认保留在弹窗中。插图仍标为构图示意，不冒充用户生成结果。
- 偏好：删除通用说明，保留实际模型描述、文件限制和能力限制。保留固定标题、关闭按钮和内容滚动。
- 钱包：突出余额，弱化兑换区，流水移除重复包裹；任务、资产删掉口号和空态重复说明。
- 登录、注册：直接显示标题和表单；海报不再叠放宣传文案。管理端删除页面复述及泛化说明，保留操作后果、凭据规则和错误反馈。
- 导航：品牌去副句，账户邮箱移入菜单，页头只显示一个位置名称。

## 改动文件

| 范围 | 文件（均为原文件内调整） |
| --- | --- |
| 共享布局 | `frontend-react/src/components/layout/workspace.tsx`、`components/page-shell.css` |
| 创作 | `src/features/create/` 下 `index.tsx`、`create.css`、`preferences.tsx`、`prompt-templates.tsx`、`prompt-templates.css`、`asset-picker.tsx`、`recent-tasks.tsx` |
| 账户入口 | `src/features/auth/` 下 `auth-brand.tsx`、`login-page.tsx`、`register-page.tsx`、`recovery-page.tsx`、`login.css` |
| 用户列表 | `src/features/wallet/index.tsx`、`wallet.css`；`tasks/index.tsx`、`tasks.css`、`task-media.tsx`、`task-detail-page.tsx`；`library/index.tsx`、`library.css` |
| 管理端 | `src/features/admin/` 下 `SuppliersPage.tsx`、`CustomersPage.tsx`、`AdminTasksPage.tsx`、`customer-actions.tsx`、`catalog-management.tsx`、`supplier-configuration.tsx`、`storage-settings.tsx` |
| 测试 | `frontend-react/tests/` 下 `admin.spec.ts`、`admin-operations.spec.ts`、`create-auth.spec.ts`、`register.spec.ts`；桌面/手机相关视觉基线 |
| 发布及规范 | `deploy/sub2video-uat.nginx.conf`、`docs/ui/design-system.md`、本记录及两张真实 107 截图 |

表中 `src/` 均指 `frontend-react/src/`。没有覆盖旧 Vue 前端、其他后端变更和既有协作者修改。

## 验证

- `pnpm lint:check`、`pnpm typecheck`、生产构建通过。
- 浏览器用例运行在 **107:12002 的编译版本**，API 由确定性 fixture 接管。本地没有启动 Vite 或 API。
- 最后完整回归：**216/216 通过（3.7 分钟，无失败，不更新快照）**。此前的旧快捷入口定位器已改为“全部任务”；出现过的两项手机加载超时已在独立素材用例 4/4 中复测通过。
- 28 项视觉在有意调整并人工审阅后更新；随后不更新基线复跑 **28/28 通过**。未通过修改快照掩盖功能问题。
- 人工审阅桌面/手机创作、偏好、钱包、供应商和存储弹窗共 10 张基线；手机长偏好面板及 320×568 可见区域由回归用例检查。
- **107:12000 真实检查**：现有账号登录成功；真实估价返回 200（5 秒 / 768P / 16:9，¥0.15）；打开最终确认并选择继续编辑，没有点击确认提交。
- 真实检查创作、用户任务、资产、钱包、供应商、客户、管理任务的桌面页面及手机导航（用户任务通过抽屉进入后自动关闭）。创作页在 320、390、768、1024、1440、1920 像素宽度均无页面横向溢出；其余六页在桌面 1440 / 手机 390 宽度检查。手机模板在自己的轨道内横向滚动。
- 真实页面检查未记录到页面脚本异常或失败 HTTP 响应。验收账号余额保持 ¥255.85；退出登录返回 200，验收浏览器已关闭。
- 本轮没有重新调用付费生成。此前供应商真实生成/退款/交付证据仍见 [完整业务验收记录](./complete-studio-107-2026-11-10.md)。

## 107 发布证据

- 生效地址：<http://192.168.0.107:12000/app/create>。
- 发布目录：`/opt/sub2video/releases/ui-rhythm-20261111-04/`。
- 前端包：`frontend-root755.tgz`，SHA-256 `b959b9136ae96558dacd1056637150a97f94010da9281dc561e2303db8779460`。
- 本地构建、服务器文件及 HTTP 入口内容 SHA-256 一致：`781ce49f03f86a1f355a137ca9c5439001f57698a947ba6183fe89eeb6cc95f6`。
- 旧前端回退目录：`/opt/sub2video/frontend/.dist-pre-20261111015202-1641223/`。内容寻址的旧资源继续保留，供已打开页面加载。
- 首次包遗漏根目录权限记录，触发 403；既有发布脚本自动恢复旧版并验证 200。包补齐 `.` 的 755 权限后重新发布成功；失败候选及中间包已清理。
- 增加入口页面 `Cache-Control: no-cache`，要求浏览器复用入口前重新验证；哈希资源仍为 `public, max-age=31536000, immutable`。Nginx 语法检查和重载通过。
- Nginx 配置 SHA-256：`30ec725ebc40efaded8d02c07c42d13ebcdd6d1a3d62275db1ab8df2024fb7c6`；原配置备份 `nginx-before.conf` 位于本轮发布目录。
- Gin 保持 active，PID **1510862**；二进制 SHA-256 保持 `18bb613e85b98754a48e0af8008f04bd189aec3977117d77318a45477feacd68`；环境文件 SHA-256 保持 `770634691643e0c5da50d403663869a0fa2bb4516e27402d2fa71b4b2d12823f`。未重启后端、未执行迁移或初始化。

## 数据与收尾

没有新增生成任务、上传、兑换、账本或供应商设置修改；登录/退出更新认证会话，页面访问和估价会产生访问日志。Git 保持原 `main` 分支和已有工作区修改，未暂存、提交或推送。

107 临时测试服务已停止，12002 端口不再监听；远程和本地 `.tmp_ui_rhythm_20261111_e6` 已清理，失败候选和中间打包产物已移除。保留正式发布包、清单、Nginx 配置备份及旧前端回退目录。验收登录会话已退出，浏览器关闭，临时内存已重置。无未解决的功能或发布阻塞。

桌面实拍： [ui-refinement-107-desktop-2026-11-11.png](./ui-refinement-107-desktop-2026-11-11.png)。手机实拍： [ui-refinement-107-mobile-2026-11-11.png](./ui-refinement-107-mobile-2026-11-11.png)。截图使用真实账号数据与只读估价，没有虚构生成结果。

下一步：刷新 107 创作页查看本轮界面。