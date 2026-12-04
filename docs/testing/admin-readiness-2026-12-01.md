# 管理端与后台补全验收（2026-12-01）

本轮完成任务诊断与异常恢复、客户账务查询、兑换码管理及密码重置可靠性修复。沿用 React 管理端、Go/Gin 接口、现有钱包流水与审计机制；不增加管理导航入口，不涉及 OSS 选型或支付接入。

## 使用入口与实际行为

| 入口 | 本轮新增行为 |
| --- | --- |
| 管理端 → 任务 → 详情 | 上游任务号、实际工作流、采购成本估算、退款/订单状态、查询次数及最近 100 条执行记录；运行中每 5 秒刷新，可手动刷新，填写处理表单时暂停轮询 |
| 任务详情 → 处理交付异常 | 以服务端返回的可用动作处理，填写核对依据并确认；状态冲突须重新读取，重复提交同一处理版本不会再次执行 |
| 管理端 → 客户 → 查看 → 查看账务流水 | 当前余额、变动金额、变动后余额、流水说明、关联任务号与分页 |
| 管理端 → 客户 → 兑换码管理 | 脱敏码列表、用途/尾号搜索、状态筛选、领取记录和停用；保留已有入账与使用历史 |
| 客户端 → 找回密码 | 校验密码至少 8 个字符、UTF-8 最多 72 字节；临时故障可使用原链接重试，成功后旧链接及旧会话失效 |

任务诊断仅展示选定业务字段，不直接输出原始请求、执行配置或未知快照字段。管理弹窗保持单层；短屏幕标题和关闭按钮固定，内容内部滚动，财务宽表内部横向滚动。

## 恢复规则

- 视频达到原有等待期限后先进行一次有界最终查询。明确成功正常交付；明确失败正常退款；其他结果进入 `EXECUTION_REVIEW`，等待管理员继续原任务查询或终止交付并退款，不重新提交生成。
- 已退款的历史超时视频可以继续查询并免费补交付；原退款和订单状态保留，不重复扣费。
- 图片已成功生成，但本地写盘、结果记录或交付失败，进入 `DELIVERY_REVIEW`。完整的服务器任务文件存在时可恢复交付；没有完整文件返回 `DELIVERY_FILE_UNAVAILABLE`，管理员核实后可选择退款，明确上游可能已产生成本。
- `recoveryVersion` 对应当前核对版本；旧请求迟到不会重新打开后来的一轮核对。退款、流水与处理审计在同一事务中。
- 客户端统一显示“任务正在核对”，不会把已生成但交付失败的图片描述为“无法确认是否受理”。
- 新密码重置链接绑定发出时的账号版本。密码修改、版本递增和旧刷新令牌撤销同一事务提交；无版本的旧链接拒绝使用并提示重新获取，不猜测其是否已经被管理员撤销。

## 验证与证据边界

| 检查 | 结果 |
| --- | --- |
| `pnpm lint:check`、`pnpm typecheck`、Vite 构建 | 通过 |
| 后端 `go test -json -count=1 ./...`，关闭集成开关 | 420 个通过事件、124 个跳过事件，包含子测试；跳过项不算验收完成 |
| 财务定向 Go 测试 | 6 个 store 测试和 1 个 handler 测试通过；其中真实 PostgreSQL 覆盖入账/停用竞争、权限、脱敏分页、审计回滚、消费/退款关联 |
| 密码重置真实 PostgreSQL/Redis | 4 组通过：输入与错 token 不消费链接、撤销会话阶段失败完整回滚并可重试、并发只成功一次、管理员改密与旧版链接失效；旧 access 返回 401，旧 refresh 无效 |
| 任务恢复定向 Go 回归 | 13 个顶层测试、11 个子项通过，无跳过；真实 PostgreSQL、模拟供应商与对象存储 |
| 管理端及相关旧流程浏览器功能回归 | 首轮 145 通过、1 项重复视口检查按既有配置跳过；补充短屏幕与客户异常提示 6 个双端用例通过 |
| 新增/变更双端视觉 | 26 项通过；先审查真实截图，修复手机日期列挤压，再更新本轮相关快照 |

浏览器使用项目 `frontend-react/playwright.config.ts` 的 Windows Chrome 安全启动参数，桌面 1440×1000、手机 390×844，并检查 560px 短屏幕滚动与键盘聚焦。业务 API 使用 Mock；没有把浏览器 Mock 当作真实供应商验收。

恢复故障注入覆盖：最终查询成功/明确失败/503；生成成功后 mkdir 失败、结果数据库写入失败；已有图片恢复时供应商累计调用仍为一次；同版本并发核对、再次超时、迟到旧请求、已退款任务补交付、审计失败整体回滚。

初次视觉运行的失败为新增快照缺失和有意新增入口造成的差异；检查中发现并修复手机兑换码日期列过窄。客户图片提示测试首次误用视频下载按钮名称，修正定位器后定向复核通过，未修改业务行为来迎合测试。

## 本轮变更文件

后端实现：

- `backend/internal/auth/service.go`
- `backend/internal/mail/service.go`
- `backend/internal/handler/auth.go`
- `backend/internal/handler/admin_finance.go`（新增）
- `backend/internal/handler/provider_reconciliation.go`
- `backend/internal/server/router.go`
- `backend/internal/store/user.go`
- `backend/internal/store/wallet.go`
- `backend/internal/store/admin_finance.go`（新增）
- `backend/internal/store/task_recovery.go`（新增）
- `backend/internal/store/admin_ops.go`
- `backend/internal/store/provider_reconciliation.go`
- `backend/internal/worker/provider.go`
- `backend/internal/worker/images.go`
- `backend/migrations/028_redeem_code_revocation.sql`（新增可空 `revoked_at`）

前端实现：

- `frontend-react/src/features/admin/{AdminTasksPage,CustomersPage}.tsx`
- `frontend-react/src/features/admin/{task-actions,issue-code}.tsx`
- `frontend-react/src/features/admin/{contracts.ts,admin.css}`
- `frontend-react/src/features/admin/{task-diagnostics,customer-transactions,redeem-codes}.tsx`（新增）
- `frontend-react/src/features/auth/recovery-page.tsx`
- `frontend-react/src/features/tasks/task-detail-page.tsx`（仅本轮异常核对文案）

测试与规范：

- `backend/internal/store/admin_finance{,_integration}_test.go`（新增）
- `backend/internal/handler/admin_finance_integration_test.go`（新增）
- `backend/internal/handler/password_reset_integration_test.go`（新增）
- `backend/internal/handler/invitations_integration_test.go`（匹配 Mailer 方法签名）
- `backend/internal/store/task_recovery{,_integration}_test.go`（新增）
- `backend/internal/handler/task_recovery{,_integration}_test.go`（新增）
- `backend/internal/worker/task_recovery_integration_test.go`（新增）
- `backend/internal/worker/{provider,images}_integration_test.go`
- `frontend-react/tests/{admin-delivery-finance,password-reset-recovery}.spec.ts`（新增）
- `frontend-react/tests/snapshots/{desktop,mobile}/admin-{task-diagnostics,customer-ledger,redeem-codes}.png`（新增）
- `frontend-react/tests/snapshots/{desktop,mobile}/admin-{customers,customer-operations}.png`（本轮入口差异）
- `frontend-react/tests/snapshots/desktop/admin-invitations.png`（背后客户页入口差异）
- `docs/ui/design-system.md`、本验收记录

原工作区已有改动保留。本轮未创建分支、暂存、提交或推送，未修改旧 Vue 应用。

## 部署、数据与清理

本轮未替换 107 线上前后端、未运行生产迁移、未改真实钱包或任务。107 仅运行带本任务标签的临时 PostgreSQL/Redis，源代码在本机测试，经专用隧道连接。验收后已核对名称及标签并删除两个临时容器，关闭隧道；本机临时构建、诊断脚本与测试输出清理，只保留正式测试、视觉基准及本文档。

发布需包含迁移 `028_redeem_code_revocation.sql`，按现有迁移流程应用此前尚未执行的迁移；新增可空字段不改变历史已领取金额。正式前后端须成套发布，兼容保留原 `resume/refund` 核对动作。

本轮没有真实付费生成、真实 SMTP 投递和线上验收结论。没有完整本地文件的图片无法凭空恢复；超时进入人工核对后需要管理员处理。

下一步：按现有部署流程发布到 107，并做管理端实际环境验收；部署、真实邮件和真实供应商成片分别记录结果。
