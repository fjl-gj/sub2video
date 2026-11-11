# Sub2Video 全局改造：完整执行计划与实际交付清单

日期：2026-11-10。本文将用户确认范围、执行顺序、实际实现、验证层级、部署和未执行项放在同一份清单中。本文是本轮交付盘点，不代表重新执行了一次部署。

> 本文记录首次精简版发布时的状态。用户随后要求补齐缺口并改为“浅色极简创作工具”；
> 后续代码、真实流程、最终发布与未验证边界以 [完整闭环验收记录](../testing/complete-studio-107-2026-11-10.md) 为准。
> 下方“未实现/未验证”的旧状态保留作历史记录，不代表最新版本。

## 1. 用户确认的目标与完成口径

1. 全局替换旧界面，实际采用 [satnaing/shadcn-admin](https://github.com/satnaing/shadcn-admin) 的 React 组件和视觉体系。
2. 用户端仅保留创作、任务、资产、钱包。用户已明确「人物」是「任务列表（生成记录）」。
3. 管理端仅保留供应商、客户、任务，提供基本管理。
4. 后端继续使用现有 Gin，不新建网关或其他后端服务。
5. 用户明确允许把已有未发布的 Worker 并发、U30 代码连同本轮客户接口一起验证并升级107。
6. 保留现有业务数据、价格、凭据、环境配置和其他协作者改动。
7. 以实现、测试、发布、真实环境验收分别报告；未请求 Git 提交或推送。

本轮约定功能的代码与107部署已完成。真实业务写入、新付费生成和 race 检测的验证边界详见第7节，不能把这些项目写成已完成。

## 2. 完整执行计划与执行结果

| 阶段 | 执行内容 | 交付与验收标准 | 实际状态 |
| --- | --- | --- | --- |
| 01 当前状态与保护 | 读取规则、检查main分支/未提交改动；核对107服务与版本 | 明确现有Vue与后端未发布改动，不覆盖协作者文件 | 已完成 |
| 02 产品收敛 | 确认四个用户入口、三个管理入口及认证辅助页面；澄清任务名称 | 页面职责、路由、写权限与保留能力明确 | 已完成 |
| 03 上游与架构 | 获取shadcn-admin，保留MIT来源；建立frontend-react独立入口 | React/Tailwind/Radix/TanStack实际使用，旧Vue保留 | 已完成 |
| 04 全局视觉 | 重建侧栏、页头、表格、表单、弹窗、空/错/加载状态、手机导航与主题 | 统一组件与字体，桌面/手机可使用 | 已完成 |
| 05 用户业务 | 接入认证、创作、任务、资产、钱包真实接口 | 无假余额/假价格/假成功；保留扣费、幂等、归属合同 | 已实现并上线；验证层级见第7节 |
| 06 基础管理 | 供应商创建/编辑/启停；客户与任务只读管理；新增customers接口 | 管理员权限、凭据不回显、服务端分页 | 已实现并上线 |
| 07 可靠性修复 | 修复鉴权跳转循环、余额同步、资产菜单焦点、草稿与原请求恢复 | 对具体回归有测试，不以放宽断言掩盖问题 | 已完成 |
| 08 本地与隔离验证 | 前端检查/浏览器/视觉；Go检查；独立数据库中的账务与Worker | 区分Mock、真实数据库、真实供应商证据 | 常规与指定集成通过；race未完成 |
| 09 发布准备 | 核对22条迁移checksum、在途/核对/租约、备份及维护门禁 | 无在途任务，环境和数据可保护，候选有哈希 | 已完成 |
| 10 成对发布 | 先Gin后前端，使用原发布脚本，核对二进制和页面入口 | 两端候选匹配、健康检查通过、门禁撤除 | 已完成 |
| 11 107实页验收 | 桌面/手机逐页读取、三模式无扣费预估、既有成片播放 | 真实接口200，无运行错误/页面横向溢出 | 已完成 |
| 12 文档与清理 | 记录来源、文件、测试、版本、备份和限制；清理任务临时产物 | 源码与恢复材料可核对，不残留本地临时服务 | 已完成 |

## 3. 实际技术结构

- 活跃前端：`frontend-react/`，React + TypeScript + Vite。
- 组件和样式：原生shadcn/Radix组件、Tailwind CSS 4、class-variance-authority、Lucide React。
- 路由/服务状态：TanStack Router、TanStack Query；统一认证HTTP封装。
- 字体：复用项目已有自托管思源黑体，保留SIL OFL许可，避免远程字体依赖。
- 上游：shadcn-admin 2.2.1，固定commit `e16c87f213a5ba5e45964e9b67c792105ec74d26`。
- Gin继续连接现有PostgreSQL、Redis、Worker与对象存储；没有新建表、服务或客户端API Key体系。
- 旧 `frontend/` 保留，包括本轮开始前已有的未提交代码和测试改动。

浏览器 → React业务页面 → 同源 `/api/v1` → Gin认证/业务接口 → 既有数据库、Worker和对象存储。供应商凭据与上游执行信息继续受管理员及服务端边界保护。

## 4. 用户端完整执行内容

| 页面/入口 | 已实现内容 | 重要约束 |
| --- | --- | --- |
| 登录 `/auth/login` | 邮箱密码、条款勾选、密码显示、错误反馈、安全内部跳转 | 外部redirect拒绝；网络/5xx不直接证明会话失效 |
| 注册 `/auth/register` | 注册开关、昵称邮箱密码、条款、可选邮箱验证码与倒计时、错误保留 | 设置未加载/失败时不开放注册；验证码倒计时按服务端响应 |
| 创作 `/app/create` | 文生、首尾帧、多图；真实目录、智能推荐/模型、时长、分辨率、画幅、自动音频与可选参考音频 | 可选参数来自实际能力，不伪造供给或报价 |
| 创作素材 | 本地图片/音频选择、预览、删除、大小与格式检查 | 确认生成后才上传；图片12MiB、音频50MiB；未提供资产库选图界面 |
| 费用与提交 | 显式无扣费预估、参数改变清除旧估价、最终确认、原子扣费接口对接、任务跳转 | 服务器提交时重新计算；客户端不提交价格/供应商快照 |
| 草稿与恢复 | 浏览器保留文本与素材、冲突检测、离开前保存、未决请求恢复 | IndexedDB原子预留；响应丢失或无效成功正文仍按原幂等键核对 |
| 任务 `/app/tasks` | 状态筛选、服务端分页、本页名称/编号搜索、进度与详情入口 | 名称/编号搜索仅当前页，不是跨页全局搜索 |
| 任务详情 `/app/tasks/:id` | 进度轮询、失败/退款/待核对提示、已交付视频播放、下载、保存到所选项目 | 仅服务端canCancel=true才显示取消确认；交付未就绪不能假装可下载 |
| 资产 `/app/assets` | 项目选择、新建项目、标准目录浏览、面包屑、深链恢复、当前目录搜索、类型筛选、单文件上传、预览/下载、确认删除、容量 | 新项目由服务端生成标准目录；没有自定义文件夹增删改名/移动功能 |
| 鉴权媒体 | 用认证请求读取私有素材，再创建浏览器ObjectURL并回收 | 不把Bearer Token拼入图片/音频/视频查询串 |
| 钱包 `/app/wallet` | 真实余额、分页流水、兑换码、失败反馈、页头余额同步 | 在线支付/订阅未开放，不放置虚假支付入口 |

任务保存后按返回的真实项目与目录跳转到资产页。旧 `/app/works` 与旧任务详情链接重定向到新任务路由，`/app/overview` 重定向到创作。

原项目里的广场、导演台、工单、回收站等入口不进入新导航。相应旧服务端能力和数据没有因此删除。新版未接找回/重置密码页面，也没有一键重生成、恢复原任务参数或跨项目全局资产搜索。

## 5. 管理端完整执行内容

| 页面 | 已实现内容 | 未纳入本轮的操作 |
| --- | --- | --- |
| 供应商 `/admin/suppliers` | 服务端搜索/分页、创建、编辑名称/地址、替换凭据、启停确认、配置状态 | 删除供应商、清空现有凭据、自动开通模型供给 |
| 客户 `/admin/customers` | 服务端分页/搜索、角色/状态、余额/任务数、资料弹窗 | 充值/扣款、冻结/解冻、改角色、重置密码、新建客户 |
| 任务 `/admin/tasks` | 状态+关键字联合筛选、服务端分页、基本执行和费用详情 | 管理端取消、退款、重试、上游核对写操作 |

客户列表读取未软删除账号，包含管理员账号并显示角色。供应商凭据只写，已有值不回填；留空保留已有凭据，保存/关闭后清空本地表单；后端继续使用原有加密存储。管理端任务不渲染原始路由快照或上游结果URL。

简化界面没有模型供给、执行映射、采购成本、平台售价或对象存储设置页面。这些沿用已有配置；新增供应商基础记录不会自动完成这些配置，也不证明供应商实际执行可用。旧管理API仍在原鉴权下保留。

## 6. Gin实际变更及业务约束

### 本轮新增客户功能

- `backend/internal/store/customers.go`
- `backend/internal/handler/customers.go`
- `backend/internal/handler/customers_test.go`
- `backend/internal/handler/customers_integration_test.go`
- `backend/internal/server/customers_test.go`
- `backend/internal/server/router.go`：增加管理员GET路由。

接口：`GET /api/v1/admin/customers?keyword&page&pageSize`。

响应字段：`id`、`email`、`displayName`、`role`、`status`、`balance`、`taskCount`、`createdAt`，另有分页总量。默认20条，上限100条；关键字按ID、邮箱、显示名字面包含查询；排除软删除账号；返回 `Cache-Control: private, no-store`。不返回密码哈希或Token。

该接口复用既有users、wallets、generation_tasks；不执行数据迁移或账户写入。认证沿用有效JWT、账号状态、TokenVersion和管理员校验。

### 经用户明确授权一并发布的既有代码

- Worker并发调度、租约、提交结果不确定处理、轮询/交付共享超时。
- U30相关执行支持、路由与目录种子代码。
- 本轮没有重新编写账务体系、供应商框架或定价体系。

部署保持 `SUB2VIDEO_SKIP_BOOTSTRAP=true`。U30代码进入运行程序，但本轮不新建/启用U30供给、不自动补采购/售价规则。现有供应商凭据、价格、对象存储与其他设置保持原样。

### 不可破坏的合同

1. 估价不扣费、不创建订单/任务、不生成锁价quote。
2. 首次提交在服务端重新路由，并在同一事务完成钱包扣费、订单、流水与任务。
3. 未决提交必须重放原payload和原Idempotency-Key，不能因网络或鉴权错误生成新键。
4. 明确失败按既有规则幂等退款；结果待核对时不能宣称已失败或再次提交。
5. 上传、任务、项目和资产继续验证账号归属。
6. 已提交任务按不可变执行快照运行，不因管理员后续改价而改路由。

## 7. 完整验证清单与证据层级

| 层级 | 实际执行 | 结果/边界 |
| --- | --- | --- |
| 前端静态 | lint:check、typecheck、生产构建 | 通过 |
| 前端交互/视觉 | 完整80项Playwright用例，包含18项桌面/手机视觉检查 | 全部通过；视觉项目已经包含在80项中，不重复累计 |
| 最后新增回归 | 真实目录长模式名称的2个尺寸回归，其所在26项创作/认证用例重跑 | 全部通过；最终82个独立用例的证据由完整80项及这次增量重跑组成，不声称单次82项全量运行 |
| Go常规检查 | go test -count=1 ./...、go vet ./... | 通过；默认未开启的其他数据库用例仍可能跳过 |
| 真实客户HTTP/PG | 独立测试库中的客户查询、鉴权、分页/搜索、无金融副作用 | 通过，无跳过 |
| 真实Store/PG/Redis | 指定6项：U30目录保留、路由、账务、快照、并发幂等等 | 通过，无跳过 |
| 真实Worker/PG | 4项顶层和13子场景，170个合成任务，五种并发组合和100秒期限 | 通过，无跳过；供应商和对象存储端是本机受控模拟 |
| race竞态检测 | 尝试开启race构建 | 因缺少可用C编译器失败，未完成，不作为已通过 |
| 107真实读取 | 两种视口下四用户页、三管理页的GET接口 | 全200，无页面运行错误/页面横向溢出 |
| 107真实预估 | 文生/首尾帧/多图，两种视口各三次 | 全200且available=true；不上传、不扣费、不提交任务 |
| 107既有视频 | 已交付任务的实际视频播放 | 两种视口均播放，时间前进 |
| 107真实业务写入 | 注册/邮件、兑换、新项目、上传/删除、取消、保存、真实下载落盘、新付费生成 | 本轮没有执行，不能从界面已接入或Mock通过推导为真实验收通过 |

前端兑换、取消退款反馈、保存目录、删除拒绝、注册验证码、确认后上传、原请求恢复等合同有Mock覆盖。资产新建项目、独立上传和下载已实现，但本轮没有完整专项写入验收证据。

没有以隔离账务测试替代真实107业务写入验收，也没有以旧视频播放替代新供应商生成验收。

## 8. 实际发布顺序与当前复核

1. 核对候选哈希、生产环境标志、22条迁移及checksum。
2. 增加仅本项目生效的临时写入门禁，保留GET及受控认证/估价通道。
3. 探针确认门禁已经实际生效；首次reload旧worker返回401时未切换服务，补充有界探针后观察401→503再继续。
4. 复核零在途、零待核对、零存储等待、零有效租约。
5. 创建私有数据库备份；保留原二进制、原静态文件和原Nginx配置。
6. 使用原 `update-107-api.sh` 激活Gin，检查健康及二进制哈希。
7. 使用原 `update-107-frontend.sh` 激活前端，保留历史哈希资源以兼容旧打开标签。
8. 核对实际HTTP入口哈希、环境文件、业务数量和钱包合计不变。
9. 撤销维护门禁；逐页真实浏览器验收。
10. 在本次完整清单编写时，再次核对页面200、健康200、运行PID和版本哈希一致。

| 项目 | 实际值 |
| --- | --- |
| 新版创作页 | http://192.168.0.107:12000/app/create |
| 管理端 | http://192.168.0.107:12000/admin/suppliers |
| API启动 | 2026-11-10 19:45:03 CST，PID1177767，active |
| 前端index SHA256 | dd5dcfbe31a4530354ad83fbc4fba60378bbb05625a8b30a71f7dc0030471333 |
| Gin SHA256 | ad1ff729494a388bf5b32525c0625d61acf80ffae4633ca4a64446dcf4f70be3 |
| 发布目录 | /opt/sub2video/releases/react-studio-20261110-01/ |
| 原API备份 | /opt/sub2video/backend/sub2video-server.pre-20261110194503-1177717 |
| 原前端备份 | /opt/sub2video/frontend/.dist-pre-20261110194504-1177789 |
| 数据库备份 | 发布目录内database-before.dump，141483字节，0600；目录0700 |
| 上传限制 | Nginx从20MiB调整为64MiB，匹配既有最大50MiB音频合同 |
| 维护门禁 | 已撤除 |

本次文档盘点没有重新部署或重启服务。当前入口、程序哈希与上一轮发布记录一致。

## 9. 数据、源码、清理和回滚

发布与真实只读验收前后：3用户、3钱包、钱包合计767.85元、3任务、3订单、5条流水，均未改变。认证验收产生并退出独立会话；本轮没有新建付费任务、上传素材、兑换或消费真实供应商额度。

- 数据库结构和种子没有重放；价格、凭据、环境文件未修改。
- 旧Vue及协作者改动未覆盖、未重置、未暂存。
- Git仍在main；没有新建项目分支、commit或push。服务器部署和Git推送是独立状态。
- 三个本轮本地前端进程已停止；本地临时构建、上游临时克隆、测试输出和比较目录已清理。
- 独立测试数据库、随机schema和专用SSH转发端口已清理；没有操作原U30隔离环境。
- 服务器候选包、程序/静态文件/数据库备份保留，用于恢复，不进入Git。

回滚时先阻止新业务写入并检查新版在途任务，再恢复经过兼容性核对的程序及静态文件；保留当前环境配置，核对健康、入口哈希和业务读取后开放。不要用旧数据库覆盖发布后新增的订单、任务或流水。

## 10. 完成状态与下一步

已完成：确认范围内的界面重构、真实API接入、基础客户接口、常规与指定隔离验证、107前后端发布、桌面/手机真实读取和预估/播放验收、文档与临时产物清理。

未执行或未纳入：第4、5、7节明确列出的扩展管理功能、107真实业务写入/付费生成、race检测、Git提交和推送。它们不应被表述为已经通过。

下一步：用户直接查看107新版及本清单。需要真实付费生成、资金/资产写入或扩展管理功能时，按具体任务、数据范围、预算和验收标准另行形成可核对工作包。

相关证据：[原发布验收记录](../testing/react-studio-2026-11-10.md)、[桌面实页](../testing/react-studio-20261110-desktop.png)、[手机实页](../testing/react-studio-20261110-mobile.png)、[当前设计系统](../ui/design-system.md)、[上游来源](../../frontend-react/UPSTREAM.md)。

## 附录A：本次前端完整文件清单

以下98个文件为当前新前端源码、配置、许可、静态字体、测试和视觉基线；不包含node_modules、环境文件和构建产物。

- `frontend-react/.gitignore`
- `frontend-react/LICENSE`
- `frontend-react/UPSTREAM.md`
- `frontend-react/eslint.config.js`
- `frontend-react/index.html`
- `frontend-react/package.json`
- `frontend-react/playwright.config.ts`
- `frontend-react/pnpm-lock.yaml`
- `frontend-react/public/favicon.svg`
- `frontend-react/public/fonts/OFL-SourceHanSans.txt`
- `frontend-react/public/fonts/source-han-sans-sc-medium.woff2`
- `frontend-react/public/fonts/source-han-sans-sc-regular.woff2`
- `frontend-react/src/components/layout/workspace.css`
- `frontend-react/src/components/layout/workspace.tsx`
- `frontend-react/src/components/navigation.tsx`
- `frontend-react/src/components/page-shell.css`
- `frontend-react/src/components/page-shell.tsx`
- `frontend-react/src/components/ui/alert-dialog.tsx`
- `frontend-react/src/components/ui/alert.tsx`
- `frontend-react/src/components/ui/avatar.tsx`
- `frontend-react/src/components/ui/badge.tsx`
- `frontend-react/src/components/ui/button.tsx`
- `frontend-react/src/components/ui/card.tsx`
- `frontend-react/src/components/ui/checkbox.tsx`
- `frontend-react/src/components/ui/collapsible.tsx`
- `frontend-react/src/components/ui/dialog.tsx`
- `frontend-react/src/components/ui/dropdown-menu.tsx`
- `frontend-react/src/components/ui/input.tsx`
- `frontend-react/src/components/ui/label.tsx`
- `frontend-react/src/components/ui/popover.tsx`
- `frontend-react/src/components/ui/radio-group.tsx`
- `frontend-react/src/components/ui/scroll-area.tsx`
- `frontend-react/src/components/ui/select.tsx`
- `frontend-react/src/components/ui/separator.tsx`
- `frontend-react/src/components/ui/sheet.tsx`
- `frontend-react/src/components/ui/sidebar.tsx`
- `frontend-react/src/components/ui/skeleton.tsx`
- `frontend-react/src/components/ui/sonner.tsx`
- `frontend-react/src/components/ui/switch.tsx`
- `frontend-react/src/components/ui/table.tsx`
- `frontend-react/src/components/ui/tabs.tsx`
- `frontend-react/src/components/ui/textarea.tsx`
- `frontend-react/src/components/ui/tooltip.tsx`
- `frontend-react/src/features/admin/AdminTasksPage.tsx`
- `frontend-react/src/features/admin/CustomersPage.tsx`
- `frontend-react/src/features/admin/SuppliersPage.tsx`
- `frontend-react/src/features/admin/admin-components.tsx`
- `frontend-react/src/features/admin/contracts.ts`
- `frontend-react/src/features/auth/login-page.tsx`
- `frontend-react/src/features/auth/login.css`
- `frontend-react/src/features/auth/register-page.tsx`
- `frontend-react/src/features/create/create.css`
- `frontend-react/src/features/create/index.tsx`
- `frontend-react/src/features/create/pending.ts`
- `frontend-react/src/features/create/types.ts`
- `frontend-react/src/features/create/use-draft.ts`
- `frontend-react/src/features/library/asset-media.tsx`
- `frontend-react/src/features/library/index.tsx`
- `frontend-react/src/features/library/types.ts`
- `frontend-react/src/features/tasks/index.tsx`
- `frontend-react/src/features/tasks/task-detail-page.tsx`
- `frontend-react/src/features/tasks/task-status.tsx`
- `frontend-react/src/features/tasks/types.ts`
- `frontend-react/src/features/wallet/index.tsx`
- `frontend-react/src/hooks/use-mobile.tsx`
- `frontend-react/src/lib/api.ts`
- `frontend-react/src/lib/auth-session.ts`
- `frontend-react/src/lib/auth.tsx`
- `frontend-react/src/lib/http.ts`
- `frontend-react/src/lib/utils.ts`
- `frontend-react/src/main.tsx`
- `frontend-react/src/styles/index.css`
- `frontend-react/src/styles/theme.css`
- `frontend-react/tests/admin.spec.ts`
- `frontend-react/tests/client.spec.ts`
- `frontend-react/tests/create-auth.spec.ts`
- `frontend-react/tests/fixtures.ts`
- `frontend-react/tests/register.spec.ts`
- `frontend-react/tests/snapshots/desktop/admin-customers.png`
- `frontend-react/tests/snapshots/desktop/admin-suppliers.png`
- `frontend-react/tests/snapshots/desktop/admin-tasks.png`
- `frontend-react/tests/snapshots/desktop/client-assets.png`
- `frontend-react/tests/snapshots/desktop/client-create.png`
- `frontend-react/tests/snapshots/desktop/client-task-detail.png`
- `frontend-react/tests/snapshots/desktop/client-tasks.png`
- `frontend-react/tests/snapshots/desktop/client-wallet.png`
- `frontend-react/tests/snapshots/desktop/login.png`
- `frontend-react/tests/snapshots/mobile/admin-customers.png`
- `frontend-react/tests/snapshots/mobile/admin-suppliers.png`
- `frontend-react/tests/snapshots/mobile/admin-tasks.png`
- `frontend-react/tests/snapshots/mobile/client-assets.png`
- `frontend-react/tests/snapshots/mobile/client-create.png`
- `frontend-react/tests/snapshots/mobile/client-task-detail.png`
- `frontend-react/tests/snapshots/mobile/client-tasks.png`
- `frontend-react/tests/snapshots/mobile/client-wallet.png`
- `frontend-react/tests/snapshots/mobile/login.png`
- `frontend-react/tsconfig.json`
- `frontend-react/vite.config.ts`

## 附录B：前端之外的交付文件

- `backend/internal/store/customers.go`
- `backend/internal/handler/customers.go`
- `backend/internal/handler/customers_test.go`
- `backend/internal/handler/customers_integration_test.go`
- `backend/internal/server/customers_test.go`
- `backend/internal/server/router.go`
- `.cursor/rules/frontend-architecture.mdc`
- `.cursor/rules/sub2video-ui.mdc`
- `AGENTS.md`
- `README.md`
- `deploy/sub2video-uat.nginx.conf`
- `docs/ui/design-system.md`
- `docs/产品方案总览.md`
- `docs/testing/react-studio-2026-11-10.md`
- `docs/testing/react-studio-20261110-desktop.png`
- `docs/testing/react-studio-20261110-mobile.png`
- `docs/engineering/react-studio-complete-execution-2026-11-10.md`

另有本轮开始前已经存在、用户授权随版本发布的Worker/U30源文件与测试；它们在发布包中，但不能归因为本轮新界面重构编写的文件。既有旧Vue改动和其他项目文件不列入本轮新增源码。

