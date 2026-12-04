# 邀请体验机制

入口：管理端“客户 → 邀请管理”；客户端“钱包 → 邀请好友”；注册页可直接输入邀请码，也支持 `/auth/register#invite=原码` 自动填入。分享链接由用户复制，不自动发送邮件或消息。

## 策略与额度

注册总开关 `registration_enabled` 继续生效，关闭时所有新注册都被拒绝，有邀请码也不能绕过。邀请策略是独立设置：

| 字段 | 范围 | 默认 |
| --- | --- | --- |
| required | 注册必须填写有效邀请码 | false |
| userInvitesEnabled | 允许已有账号邀请好友 | false |
| userInviteLimit | 每人累计成功邀请人数，0–100 | 3 |
| userInviteCredit | 每位好友体验额度，0–10000元，最多两位小数 | 0 |
| userInviteDays | 用户邀请码有效天数，1–90 | 7 |

迁移不自动启用邀请制或好友邀请。管理员可以单独发码，设置备注、可选绑定邮箱、1–100次使用、每人额度及未来90天以内的到期时间。用户只能填写备注及可选绑定邮箱；每码一次，额度和有效期取管理策略。

**邀请码额度替代普通注册赠额，不叠加；0元邀请码同样替代。** 管理员码额度按发码时确定。用户码实际额度取发码额度与注册时当前策略上限的较低者。已注册账号的入账不受后续停码或调策略影响；首版没有邀请人奖励、返佣或提现。

个人名额按累计成功使用数计算，未过期、未停用的未使用码预占名额；未使用码过期或停用后释放预占。停用好友邀请、降低名额或额度，对未使用的用户码同样生效。

## HTTP 合同

以下路径均以 `/api/v1` 为前缀，管理端需要管理员身份，客户端只允许查看/停用自己的邀请码。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET / PUT | /admin/invitation-settings | 读取/完整保存上表五项策略 |
| GET / POST | /admin/invitations | 分页列表 / 创建管理员码 |
| POST | /admin/invitations/:id/revoke | 停用 |
| GET | /admin/invitations/:id/uses | 使用记录 |
| GET / POST | /client/invitations | 个人列表、策略和名额 / 创建个人码 |
| POST | /client/invitations/:id/revoke | 停用本人码 |
| GET | /client/invitations/:id/uses | 本人码的脱敏使用记录 |

列表参数 `page`、`pageSize`，每页最多100项。创建回执为 `{invitation, code}`，**原码只返回这一次**；数据库保存哈希和脱敏码，列表不恢复原码。原码丢失需停用旧码后重新创建。接口不接受普通用户自定额度、人数或期限。

管理员创建请求示例：

```json
{
  "label": "首批创作者",
  "email": "guest@example.com",
  "maxUses": 1,
  "credit": 5,
  "expiresAt": "2026-12-01T04:00:00Z"
}
```

注册和发送邮箱验证码请求增加可选 `inviteCode`。公开设置增加 `invitationRequired`、`userInvitesEnabled`；关键设置不可读时返回503。发送验证码仅校验邀请码，不消费名额。注册事务同时写入账号、工作区、钱包、默认项目、核销记录及 `invite_credit` 流水；失败整体回滚。重复邮箱和失败请求不核销。注册事务提交后若登录令牌写入失败，返回 `REGISTRATION_SESSION_UNAVAILABLE`，明确提示账号已创建，应直接登录。

主要错误：`INVITATION_REQUIRED`、`INVITATION_INVALID`（含过期/停用/用完/邮箱不符）、`INVITATION_DISABLED`、`INVITATION_LIMIT`、`INVITATION_FORBIDDEN`。客户端创建回执不确定时保留输入，要求成功刷新列表核对后才能再次发码。

## 上线准备

执行迁移027，部署后端和前端，再由管理员设置邀请策略。启用邀请注册建议同时配置可用的邮箱验证服务，减少重复体验账号；该服务和邀请策略分别控制。新海外站需要设置正式 `frontend_url`、CORS和HTTPS域名。此文档不表示已修改任何线上开关或额度。
