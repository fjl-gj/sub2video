# React 精简创作空间：实现、发布与验收

完整执行计划、逐模块功能、验证边界及全部文件清单见
[全局改造完整执行清单](../engineering/react-studio-complete-execution-2026-11-10.md)。

2026-11-10，用户要求全局改造，前端实际使用
[satnaing/shadcn-admin](https://github.com/satnaing/shadcn-admin)，后端使用 Gin。
用户明确“人物”是“任务列表”，并允许将既有未发布的 Worker 并发、U30
代码与本轮客户接口一并验证后升级107。

## 结果与范围

- 107已发布新前端与Gin候选，入口仍为 `http://192.168.0.107:12000`。
- 用户端只保留创作、任务、资产、钱包；管理端只保留供应商、客户、任务。
- 新前端源码在 `frontend-react/`，React/TypeScript、TanStack Router/Query、
  Tailwind 4、Radix/shadcn。上游固定版本、MIT及字体许可证均保留。
- 旧 `frontend/` 以及原有未提交改动保持原样；未新建分支、提交或Git推送。
- 登录、注册、验证码开关、会话续期、钱包兑换、流水、任务、项目目录、
  素材上传与鉴权预览、成片下载/保存继续使用真实接口。
- 新增 `GET /api/v1/admin/customers`，只读查询既有用户、钱包和任务数量，
  无新表、充值、权限变更或用户启停写接口。
- Nginx上传体积上限由20MiB调整为64MiB，覆盖既有50MiB参考音频协议。

创作保持无扣费预估和确认后上传/提交。精确原请求与幂等键先持久化，
跨标签通过IndexedDB原子预留；网络异常、无效成功正文或核对时鉴权错误
均保留原请求。会话变化阻止跨账号继续上传/提交。草稿离开前保存，并
通过事务修订检测防止另一标签覆盖。

## 源码变更

- `frontend-react/`：新应用、原生shadcn基础组件、业务界面、测试与18张基线。
- `backend/internal/store/customers.go`、`backend/internal/handler/customers.go`、
  `backend/internal/server/router.go`，以及相应三个新测试文件。
- `AGENTS.md`、`README.md`、`.cursor/rules/frontend-architecture.mdc`、
  `.cursor/rules/sub2video-ui.mdc`、产品总览、设计系统与Nginx部署模板。
- 本记录及[桌面实页](./react-studio-20261110-desktop.png)、
  [手机实页](./react-studio-20261110-mobile.png)。

既有Worker/U30工作属于本轮明确授权携带的待发布代码，没有为界面重构
重写供应商执行、价格、账务或其他业务表。

## 验证

- 新前端 `pnpm lint:check`、`pnpm typecheck`、Vite生产构建通过。
- 完整80项Playwright用例及18项视觉检查通过；最后根据真实目录长文案
  增加2项手机控件边界回归，其所在26项创作/认证用例再次全部通过。
  没有放宽视觉容差。字体、44px侧栏及手机布局均已人工查看。
- 后端 `go test -count=1 ./...`、`go vet ./...` 通过。
- 专用测试库 `sub2video_react_ui_test_20261110` 中，客户HTTP集成1项、
  Store/U30/账务/幂等6项、Worker4项及13个子场景真实执行通过、无跳过。
  Worker覆盖170个合成任务、五种单/双Worker并发组合、租约竞争、
  提交不确定、一次扣费/退款及实际100秒处理期限。
- 本机缺少可用GCC，race构建失败；上述集成属于**非race**运行。
  普通 `go test ./...` 内未显式开启的其他数据库用例仍按配置跳过。
- 专用测试库、随机schema与专用SSH转发端口已清理。没有调用真实供应商。

## 发布事实

北京时间19:45发布，使用现有 `update-107-api.sh` 和
`update-107-frontend.sh`。发布过程加临时写入门禁，保留受控登录/续期/
预估和GET检查；确认零在途、零核对、零存储等待、零有效租约后备份。
首次门禁探针命中reload前worker并返回401，未进入API切换；恢复后添加
有界生效探针，第二次观察401→503后才继续。

发布前核对22条迁移版本及checksum全部与本地一致。保留
`SUB2VIDEO_SKIP_BOOTSTRAP=true`，不执行迁移或seed，不改变环境文件、
供应商凭据、价格和既有配置。U30执行代码随Gin更新；本轮不新增或启用
U30供给、不自动设置采购/售价规则。

| 项目 | 结果 |
| --- | --- |
| 前端index SHA256 | `dd5dcfbe31a4530354ad83fbc4fba60378bbb05625a8b30a71f7dc0030471333` |
| Gin SHA256 | `ad1ff729494a388bf5b32525c0625d61acf80ffae4633ca4a64446dcf4f70be3` |
| API状态 | active，PID1177767，2026-11-10 19:45:03 CST启动 |
| 发布目录 | `/opt/sub2video/releases/react-studio-20261110-01/` |
| 原API备份 | `/opt/sub2video/backend/sub2video-server.pre-20261110194503-1177717` |
| 原前端备份 | `/opt/sub2video/frontend/.dist-pre-20261110194504-1177789` |
| 数据库备份 | 发布目录内 `database-before.dump`，141483字节，0600；目录0700 |

发布及真实页面验收前后：3用户、3钱包、余额合计767.85元、3任务、
3订单、5条钱包流水，均未改变。临时Nginx写入门禁已撤，站点正常服务。
回滚只切换程序/静态文件并保留环境；不得恢复旧库覆盖后续新订单。

## 107真实浏览器验收

以独立登录会话在1440×1000和390×844浏览器中逐页检查：

- 四个用户页、三个管理页的实际GET接口全部200，无页面运行错误或
  document横向溢出。客户页读取真实新增Gin接口。
- 文生、首尾帧、多图的实际预估均200、available=true；每种尺寸各检查
  三次。图片仅在浏览器选择，没有上传、提交任务或消费供应商额度。
- 既有已交付视频在两种尺寸均实际播放，播放时间前进。
- 验收禁止其他业务写请求，没有触发意外写入；独立登录会话已退出。

这验证了新界面、真实读取、无扣费预估和既有交付播放，**不是新付费任务
生成验收**。新供给开通、实际供应商容量与新任务端到端生成不在本轮结论中。

本轮三个临时前端服务已停止；本地 `.tmp_shadcn_rebuild_20261110_a1`
及早先比较构建目录均已清理。临时上游克隆的隐藏/只读Git对象在限定的
任务目录内解除属性后删除，未涉及旧Vue或U30隔离候选。服务器版本包和
数据库/程序备份保留用于恢复，不进入Git。

下一步：用户刷新107查看新界面；如需验证新供应商或创建实际付费任务，
另行明确任务、预算和供给配置。
