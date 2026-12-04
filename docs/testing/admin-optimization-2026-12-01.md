# 管理端与后台深入复查及优化（2026-12-01）

本记录接续同日 `admin-readiness-2026-12-01.md`，只列本次复查确认的缺陷及修复。不涉及 OSS 采购、支付接入、旧 Vue 应用或生产发布。

## 确认问题与实现

| 问题及触发条件 | 修复后的行为 |
| --- | --- |
| 开放注册配置非零初始余额时，钱包已有余额但没有对应流水 | 写入 `registration_credit`（注册初始额度），账号、钱包与流水同一事务；零额度不写流水，失败整体回滚 |
| 管理员取消退款已提交，但后续审计写入失败 | Store 内验证有效管理员；退款、订单、流水及 `task.cancel_refund` 审计一起提交；并发重放返回已有退款，不重复入账或审计 |
| 人工核对任务仍以普通“生成中”出现在列表 | 列表和详情返回 `reviewRequired`，管理端显示“待核对”并提供筛选；状态为 queued/running 且 submit_uncertain 或 SUBMIT_UNKNOWN 才纳入，历史已退款失败任务不混入 |
| 核对表单打开后，迟到的查询结果或恢复网络刷新改变任务对象，可能清掉填写内容 | 表单固定打开时的任务快照，编辑时停止自动查询；刷新失败保留详情，409 后保留草稿且必须显式成功重读才能再处理 |
| 发码已被受理但响应丢失，关闭弹窗再试可能发行第二张码 | 请求前在 IndexedDB 事务中登记同一管理会话的待核对记录，跨标签页串行检查；关闭和刷新保留限制。显示脱敏记录及停用入口，成功刷新并人工核对后再允许发行 |
| 浏览器存储失败时仍可能提交，或存储事件回调抛出未处理异常 | 无法保存核对记录则不发 POST；捕获 IndexedDB 回调内同步异常，回滚事务并显示可操作的错误 |
| 图片完成状态已经提交，进程在删除临时文件前退出；或退款前落盘结果未成功记录 | 完成时保留文件路径，物理删除成功后才清字段；退款事务登记任务专属残留路径。Worker 只查已登记终态文件，失败保留重试，不扫描磁盘 |
| 历史失败任务恢复与项目移入回收站同时发生 | 恢复先取既有用户回收站锁，再锁任务及复核项目状态；删除先完成则拒绝恢复，恢复先完成则拒绝删除含活动任务的项目 |
| 隐式 TLS SMTP 握手后服务器不返回欢迎信息、AUTH 或 DATA 响应 | 与 STARTTLS 共用连接截止时间，SMTP 读写阶段统一限定 20 秒；设置期限或读取欢迎信息失败时关闭连接 |

图片正常完成仍立即清理。补偿检查在 Worker 启动时执行，此后同一 Worker 最多每分钟一次，每批最多 20 条、数据库操作上下文最多 10 秒，避免随四秒任务领取周期重复检查。沿用现有路径边界及符号链接保护；没有新增表、迁移、服务或索引。

取消接口区分无权限 403、任务不存在 404、状态已变化或已经提交 409、取消结果暂未确认 500。500 不宣称退款失败或成功，允许读取实际状态后重试。

发码防误操作是浏览器管理会话内的保护，**不是服务端跨设备的幂等发行保证**。人工核对不能通过空列表证明极迟请求绝不会入账；必须核对实际发行记录，无法取回原码时先停用。完整兑换码仅保存在成功结果组件内存，核对记录不存凭据或完整码。

## 本次验证

| 检查 | 结果 |
| --- | --- |
| `pnpm lint:check`、`pnpm typecheck`、最终 Vite 构建 | 通过 |
| 后端全量非集成 `go test -json -count=1 ./...` | 运行时 426 个 pass、130 个 skip 事件，包含子测试；集成开关关闭，跳过项不计通过 |
| Store 取消/筛选及原图片提交围栏、任务类型筛选回归 | 4 项真实 PostgreSQL 测试通过；审计故障全部回滚，四并发取消仅一笔退款、一条审计，统计/筛选/分页一致 |
| 注册及邀请额度 | 4 项真实 PostgreSQL/Redis 回归通过，含零额度、重复注册、失败回滚后重试、客户端与管理端流水 |
| 图片补偿清理、退款文件登记、恢复/回收站竞争 | 5 个顶层测试及 9 个子项通过；用 `pg_blocking_pids` 确认实际等待锁，既有图片恢复未再次调用付费生成接口 |
| 取消及 reviewRequired HTTP 合同 | 1 个顶层测试及 5 个子项通过，真实 Gin 路由/JWT/数据库；验证 403/404/409/500、审计回滚、重放及 JSON 字段 |
| SMTP 超时 | 2 个顶层测试、3 个子项通过；本地真实 TLS 握手，模拟欢迎信息、AUTH、DATA 卡住与设置期限失败 |
| 图片清理节奏 | 定向单测通过，验证启动检查、四秒领取不触发重复清理、长任务后不补跑多个过期周期 |
| 管理端浏览器功能 | 138 项通过，含桌面/手机各 11 项新增优化场景；最终 IndexedDB 异常捕获改动后复核新增场景，存储失败无 pageerror；首次详情读取的测试前置时序修正后双端各重复 3 次全部通过 |
| 现有管理端视觉 | 22 项通过，未修改既有基准 |
| 新增双端视觉 | 4 项通过；审查“待核对任务列表”和“发码结果核对弹窗”桌面/手机截图后建立基准，再以禁止更新基准模式复核通过 |

浏览器复用项目 Playwright 配置及 Windows Chrome 安全启动参数，桌面 1440×1000、手机 390×844。新增发码核对弹窗复用现有固定标题、内部纵向滚动及宽表内部横向滚动；未新建嵌套弹窗。浏览器业务 API 为 Mock，数据库测试使用 107 的独立临时 PostgreSQL/Redis；供应商、对象存储使用模拟接口，没有真实付费生成或真实 SMTP 投递。

新增视觉初次检查的 4 项失败均为尚未存在基准。最终优化测试复核曾有 1 项手机用例失败：弹窗已打开但首次详情尚未返回，测试提前切换到故障响应，实际触发首次读取失败而非预期的后台刷新失败。根据失败页面状态，补充等待首份上游任务号可见，再注入故障；没有修改产品代码来迎合测试。

## 本次文件范围

后端实现：

- `backend/internal/handler/{admin,provider_reconciliation}.go`
- `backend/internal/store/{admin_ops,commerce,image_tasks,invitations,provider_reconciliation,task_recovery,wallet}.go`
- `backend/internal/worker/images.go`
- `backend/internal/mail/service.go`

前端实现：

- `frontend-react/src/features/admin/{AdminTasksPage,admin-components,issue-code,redeem-codes,task-actions,task-diagnostics}.tsx`
- `frontend-react/src/features/admin/contracts.ts`
- `frontend-react/src/features/admin/redeem-issue-pending.ts`（新增）

测试及规范：

- `backend/internal/store/{admin_optimization,registration_credit,recovery_trash_lock}_integration_test.go`（新增）
- `backend/internal/handler/admin_optimization_integration_test.go`（新增）
- `backend/internal/worker/{image_spool_cleanup_integration_test,image_cleanup_schedule_test}.go`（新增）
- `backend/internal/mail/smtp_deadline_test.go`（新增）
- `backend/internal/store/image_integration_test.go`、`backend/internal/handler/task_recovery_integration_test.go`
- `frontend-react/tests/admin-optimization.spec.ts`（新增）及对应桌面/手机视觉基准
- `docs/ui/design-system.md`、本记录

## 发布、数据及剩余边界

本次没有提交、推送、生产部署或生产数据修改；原有未提交修改全部保留。源码在本机执行，仅通过专用 SSH 隧道使用 107 的隔离数据库。验收后核对专用标签并删除两个临时容器，关闭对应隧道；本机临时构建、脚本、日志、测试输出及本轮基线备份已清理，仅保留正式源码、测试、视觉基准和文档。

注册初始额度只为新注册写流水，不追补历史记录；历史已经失去数据库路径的终态图片残留不全盘追扫。Windows 不允许当前测试进程创建符号链接，因此符号链接分支未实测，已验证外部路径保护，复用原有删除保护实现。

下一步：前后端成套发布到 107 后，进行真实管理端操作验收。上一轮的 `028_redeem_code_revocation.sql` 仍需按现有迁移机制应用，本次没有新迁移。
