# 两端滚动统一修复与107验收 — 2026-11-11

## 结果和原因

已部署到正式107。范围是客户端创作、任务、资产、钱包和管理端供应商、客户、任务，以及共用表格、弹窗和原生滚动条。没有改变业务接口、账户权限、钱包计算、上传或生成流程。

这次先用显示原生滚动条的Chrome检查线上，再改源码。原Playwright默认包含 `--hide-scrollbars`，导致旧截图无法证明用户实际看到的原生灰条外观。已在配置中明确移除该启动参数。

问题来自两层：创作下方模板/最近任务和管理列表的纵向留白挤出了少量额外高度；模板横轨常驻原生横条。应用本身仍是100dvh外壳、56px固定顶栏和一个工作区纵向滚动容器，没有发现全局重复计算顶栏高度。另在320px存储弹窗中查出隐式grid列撑入padding，产生14px横向溢出。

## 修改文件与行为

以下路径均相对项目根目录 `E:/apps/github.com/sbu2video`，保留当前main所有既有协作者修改，未改旧Vue或后端。

| 文件 | 本轮变化 |
| --- | --- |
| `frontend-react/src/styles/scrollbars.css`、`index.css`、`theme.css` | 共用scroll-surface和thumb token；透明轨道、闲置透明滑块、悬停或焦点时显示细滑块；触屏保留必要滑块，高对比模式使用系统颜色。overflow仍由原容器负责 |
| `src/components/layout/workspace.tsx`（以下均位于frontend-react） | 工作区接入样式、命名region和键盘焦点，保留稳定gutter与原滚动位置机制 |
| `src/components/ui/table.tsx`、`button.tsx` | 三个管理列表共用compact表格（32px表头、8px单元格padding）和32px icon-sm分页；手机按钮仍44px；宽表容器命名且可聚焦 |
| `src/components/ui/dialog.tsx` | 原滚动容器接入共用样式；显式minmax(0,1fr)单列，修复窄屏X溢出 |
| `src/components/ui/dropdown-menu.tsx`、`select.tsx`、`sidebar.tsx`、`textarea.tsx`、`tabs.tsx` | 原有滚动拥有者接入共用样式，未增加滚动层 |
| `src/features/create/create.css`、`prompt-templates.css` | 缩减标题/编辑区/footer/下区多余留白；桌面模板3张完整16:9卡，足够宽时标题/类别/箭头同排，最近任务封面80×48；保留192px桌面/160px手机输入区和7:5分栏 |
| `src/features/create/index.tsx`、`prompt-templates.tsx`、`preferences.tsx`、`materials.tsx`、`asset-picker.tsx` | 提示词、分类和既有偏好/素材/资产局部滚动接入统一样式；模板横轨隐藏常驻原生条，保留箭头、键盘和触控操作 |
| `src/features/admin/SuppliersPage.tsx`、`CustomersPage.tsx`、`AdminTasksPage.tsx`、`admin-components.tsx`、`admin.css` | 三列表统一密度、16px区块间距，取消分页重复上边距；分页使用共享icon-sm，避免供应商/客户7行时多出6px |
| `src/features/tasks/index.tsx`、`src/features/library/library.css` | 状态筛选横轨接入样式；资产页grid显式零最小宽，避免隐式内容最小宽外溢 |
| `playwright.config.ts`、`tests/global-scroll.spec.ts`、`tests/snapshots/` | 原生条真实可见；新增26个滚动专项（1个仅桌面契约在手机跳过）；复核后更新25/44张有意基线，其余19张不变，容差未改 |
| `docs/ui/design-system.md`、本报告及4张正式截图 | 记录滚动、密度、窄屏grid契约及验收证据 |

## 验证层次

- `pnpm lint:check`、`pnpm typecheck`及生产构建通过。
- 最终候选在107:12002运行完整356项：**355通过、1跳过、0失败、0 flaky，160.7秒**。其中新增滚动专项25通过/1跳过。覆盖七入口短内容、两端长列表PageDown/Ctrl+End/滚轮、390/320宽表局部X滚动、320×568长存储弹窗、固定页头、滑块闲置/悬停/焦点和几何稳定；同时保留原有导航、筛选、上传、估价、提交、钱包、管理编辑、认证并发等回归。
- 自动化使用确定性fixture，预览API直接返回503、不转发正式业务；绿色测试不代表本轮重新执行了付费生成或账务写入。
- 44张桌面/手机快照全部在完整回归中通过。已逐张审阅实际变化，另补审多图素材预览，未用截图更新掩盖未修复的溢出。
- 正式107使用独立Chrome上下文、开启原生滚动条，以真实账号登录客户端及管理端，复查7入口×5视口（1920×1080、1440×900、1280×720、390×844、320×568）共35组，再补1280×800创作及触屏钱包页尾。

### 正式视口测量

下表为workspace纵向溢出像素，0表示无需纵滚；未用隐藏长内容强制清零。

| 真实页面/尺寸 | 修复前 | 修复后 |
| --- | ---: | ---: |
| 创作1440×900 | 57 | 0 |
| 创作1280×720 | 210 | 76 |
| 客户1280×720（5条） | 14 | 0 |
| 管理任务1280×720（7条） | 156 | 0 |
| 管理任务390×844 | 86 | 0 |
| 钱包1280×720（5条） | 0 | 0 |

创作1280×800也为0。35组均无文档溢出、无工作区X溢出。手机卡片堆叠、长列表、宽表和长表单保留必要滚动；触屏仍可能显示细滑块。模板类别切换前后区块高均260.89px，外部scrollTop保持0。320px偏好外框无X/Y溢出，仅设置body按需滚动82px；320px存储弹窗无X溢出，仅自身Y滚动573px、无嵌套Y，滚到底保存按钮完整可见、背景位置不变。真实手机宽表横向wheel到底；钱包触屏页尾下一页按钮44px、底边544px，完整位于568px视口内。

正式检查脚本错误0、失败API响应0、非认证写入0；余额前后均¥255.85。3次本轮登录和3次退出均200，全部独立测试浏览器已关闭。未上传、兑换、创建/修改客户、保存存储配置或发起生成。

## 发布、数据与清理

- 正式入口：[客户端](http://192.168.0.107:12000/app/create)、[管理端](http://192.168.0.107:12000/admin/suppliers)。
- 版本：`/opt/sub2video/releases/global-scroll-20261111-19/`。保留归档、manifest、检查摘要、基线清单和无token的前后滚动证据。
- 归档SHA256：`78a00324f53e35d0fc9f806c3f1e5c5066d21e56b6f389af0d51cb1b7a6be9fe`。
- 正式HTTP与磁盘index SHA256：`fe34f0e65e744fb43038596e7de0586de16144a03ae654682a1a1307aabaa64f`。
- 既有原子替换脚本、Nginx检查/重载、HTTP校验通过。归档根/目录755、文件644。保留回退目录 `/opt/sub2video/frontend/.dist-pre-20261111202616-3082753`。
- 后端未重启，active/PID1510862；二进制SHA256 `18bb613e85b98754a48e0af8008f04bd189aec3977117d77318a45477feacd68`、环境 `770634691643e0c5da50d403663869a0fa2bb4516e27402d2fa71b4b2d12823f`、Nginx配置 `30ec725ebc40efaded8d02c07c42d13ebcdd6d1a3d62275db1ab8df2024fb7c6` 均未改变。
- 无业务/账务数据变更，仅正常认证会话及访问日志。本轮会话已主动退出；未暂存、提交或推送。
- 本轮临时预览服务已停止，107:12002已关闭；远程与本地 `.tmp_global_scroll_20261111_s9` 构建/日志/诊断目录均已检查绝对路径和链接后删除。正式包、回退包和本报告截图保留，浏览器及JS运行时已关闭/清空。本机未启动Vite或后端，12001/12002/12080无监听。

风险边界：短屏和真实长内容仍需正常滚动，触屏显示必要滑块；该行为不再视为溢出bug。本轮不包含新视频生成或供应商/账务业务变更。下一步刷新107对应页面查看。

正式截图：[创作](./global-scroll-107-create-2026-11-11.png)、[管理任务1280](./global-scroll-107-admin-2026-11-11.png)、[触屏钱包页尾](./global-scroll-107-wallet-mobile-2026-11-11.png)、[存储弹窗页尾](./global-scroll-107-dialog-mobile-2026-11-11.png)。
