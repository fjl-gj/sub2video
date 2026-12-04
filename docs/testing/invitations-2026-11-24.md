# 邀请机制实现与验收（2026-11-24）

## 结果与边界

本轮实现管理员发码、邀请码注册赠送体验额度、已有用户邀请好友。入口为“客户 → 邀请管理”“钱包 → 邀请好友”和注册页邀请码字段。没有返佣、支付、订阅或新增侧栏。

迁移027默认保留原有注册行为，不启用必填邀请码和好友邀请。未提交、推送、部署，未修改107应用、注册开关、真实用户、额度或存量资产。没有发送邮件/邀请消息，没有调用付费生成。

## 验证

| 层次 | 证据 |
| --- | --- |
| 前端 | `pnpm lint:check`、`pnpm typecheck`（构建内执行）、`pnpm build` 通过 |
| Go回归 | `go test ./...` 通过；沙箱不允许连接自身模拟HTTP服务，放开本机测试网络后通过 |
| Store真实集成 | `go test ./internal/store -run '^TestInvitation' -count=1 -v`：3个单元、6个真实PG/Redis集成通过 |
| HTTP真实集成 | `go test ./internal/handler -run '^TestInvitation' -count=1 -v` 通过，包括提交账号后令牌存储故障再登录恢复 |
| 浏览器 | 本地静态生产构建、模拟业务API；邀请、注册、客户和钱包交互及视觉回归：**51通过、1跳过**（手机项目跳过重复的额外宽度轮询） |
| 部署/实站验收 | 未执行，不将上述检查报告为已上线 |

数据库测试从本机通过SSH隧道连接107的任务专用PG/Redis容器，数据库名含`test`，测试再分独立schema；不连接生产库。测试环境用完删除容器和临时卷。原计划上传源码包被自动审批拒绝后，改用此方法；项目源码和前端构建未上传107。

真实数据库覆盖：初始策略与迁移幂等、额度替代普通注册赠额（含0元）、核销/工作区/钱包/默认项目同事务、缺码/错码/绑邮箱/过期/停用/冻结账户、一次码并发只成功一次、跨发码人的重复邮箱竞争不烧码、个人累计配额与预占/释放、降策略限制旧码、使用记录隐私、最后一步流水失败全回滚。

HTTP覆盖：管理员权限、用户不可自定人数/额度、原码仅发码回执返回、验证码预检不消费、普通用户访问他人邀请码统一404、注册总开关优先、设置读取失败503、注册已提交但令牌写入失败的恢复。

视觉已审阅：新管理员邀请/用户邀请/邀请注册页的桌面和手机截图，以及客户和钱包新增入口的4张旧基线。仅更新这两处明确增加按钮的旧基线。额外检查320、768、1024、1920宽度及短手机的标题、底部按钮和滚动区域。

额外宽度测试最初在缩小窗口后的200ms CSS过渡中立即取尺寸，导致瞬间负坐标。采样证实最终320×540时两端弹窗均为`y=16、height=508`；测试改为等待连续稳定且严格在视口内的尺寸后再检查，没有修改CSS或放宽阈值。本机静态测试服务曾因资源并发连接队列太小出现模块加载失败；调整任务临时服务的连接队列后最终回归全部通过，产品代码未因此改动。

## 文件范围

后端：

- `backend/internal/auth/service.go`、`backend/internal/auth/invitations_test.go`
- `backend/internal/handler/auth.go`、`backend/internal/handler/invitations.go`、`backend/internal/handler/invitations_test.go`、`backend/internal/handler/invitations_integration_test.go`
- `backend/internal/server/router.go`、`backend/internal/store/wallet.go`
- `backend/internal/store/invitations.go`、`backend/internal/store/invitations_test.go`、`backend/internal/store/invitations_integration_test.go`
- `backend/migrations/027_invitations.sql`

前端：

- `frontend-react/src/lib/auth.tsx`、`frontend-react/src/features/auth/register-page.tsx`
- `frontend-react/src/features/admin/CustomersPage.tsx`、`frontend-react/src/features/wallet/index.tsx`
- `frontend-react/src/features/invitations/index.tsx`、`frontend-react/src/features/invitations/contracts.ts`、`frontend-react/src/features/invitations/invitations.css`
- `frontend-react/tests/invitations.spec.ts`、`frontend-react/tests/invitation-register.spec.ts`
- `frontend-react/tests/snapshots/{desktop,mobile}/{admin-invitations,client-invitations,invitation-registration,admin-customers,client-wallet}.png`

文档：`docs/api/invitations.md`、`docs/overseas-invitation-storage.md`、`docs/ui/design-system.md`、本文。

## 数据、清理与限制

保留仓库中已有其他任务的脏工作区和旧临时目录。本任务临时构建包、缓存、日志、源码备份、浏览器trace及测试脚本清理后不纳入提交。截图基线作为测试资产保留。

本轮没有真实SMTP投递验收、海外站部署或R2账号兼容性验收。策略变化会在后续注册校验时应用，已经读取旧策略的在途事务可能完成；停码不会追缴已入账额度。使用历史保留实际入账额度。

下一步：将本功能部署到测试站供管理员体验，再选择正式海外桶并单独验收上传、签名续期、视频拖动、下载和删除。
