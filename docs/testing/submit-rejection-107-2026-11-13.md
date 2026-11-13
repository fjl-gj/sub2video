# 参数拒绝误入待核对与原额退款（2026-11-13）

## 已确认原因

107任务`tsk_20261113_9932e70c7de1`（2026-11-13 15:26:18创建，内部ID12），锁定`minimax_h3_zm_u08`。15:26:20 Worker日志、任务fail_reason及submit_unknown事件一致记录：

```text
autodl submit failed status=200 code=RequestParameterIsWrong
参数 prompt 中引用了 <Audio 7>，但本工作流最多支持 3 个音频，请删除提示词中多余的音频引用后重试。
```

任务没有upstream_task_id/provider_request_id，状态却是running、progress=1、submit_uncertain=true、upstream_status=SUBMIT_UNKNOWN，next_poll_at被清空。原提示词实际含Audio 2/7/7引用；Worker直接传递原prompt，没有重写编号。关联订单`ord_20261113_0ae60c10cd71`为paid，费用0.90元、退款流水0条，所属钱包253.10元。

旧适配器把所有非Success回执统一归为未知，包括此明确参数校验拒绝；未知提交保护路径按设计停止轮询/重提并等待管理员核对，因此一直保持待核对而不会自动退款。

[供应商ComfyUI文档](https://autodl.art/docs/comfyui_api/)给出了Success及task_id的受理合同；该页面没有定义完整拒绝码枚举。本轮仅根据上述已确认的真实参数拒绝回执收窄分类，不声称建立了完整供应商错误码体系。

## 实现边界

- 仅HTTP200、精确`RequestParameterIsWrong`、且顶层/data的task_id/id/status/state均缺省、null或空白字符串，判为明确拒绝；不解析中文msg来决定是否受理。
- 非空ID/状态、异常字段类型、其他业务码、HTTP4xx/5xx、网络或读响应错误、损坏响应继续保留未知提交保护，防止已受理任务被重复生成或误退款。
- 明确拒绝沿原Worker失败事务退回原任务金额，更新订单、记录失败事件，不重提、不轮询。
- 参数错误不计入供应商故障次数，避免连续三次错误输入停用正常供给。健康判断只排除确切适配器HTTP200错误前缀及保留该原因的管理员核对退款。
- 核对退款保留原始fail_reason，沿用行锁、单次退款、已受理ID保护及审计合同；不加新表、迁移或退款接口，不直接SQL修单。

## 隔离验证

107专用PostgreSQL容器25433、Redis容器26380运行全套Go测试，假供应商HTTP服务也运行在107；没有启动本地应用或发起真实供应商生成。535项测试/子场景通过，3项条件跳过，0失败；`go vet ./...`和Linux生产构建通过。

新增适配器分类边界、供应商健康边界、旧核对退款原始错误保留与健康/幂等集成，以及实际Runner连续三次参数拒绝：每笔一次提交、一次原额退款、订单refunded、无submit_unknown/轮询/重提，供给健康保持不变。已有未知提交、已受理响应持久化失败、禁止退款已受理ID、事务/审计失败回滚等回归通过。

跳过项为`TestRealObjectStorageMediaRoundTripIntegration`、`TestWorkerPollDeadlineIntegration`、`TestWorkerTargetDeliveryIntegration`；不把未运行项计入通过。候选SHA-256：`11657d6529bb3b0bc07b3a4114e3860f205f0e79b6c6e2cc6f588b43cf19281f`。

## 正式发布与旧单修复

107已通过既有`deploy/update-107-api.sh`发布上述候选，目录为`/opt/sub2video/releases/submit-rejection-20261113-s1/`。激活时代码提交为`eb7f336c9ecf56251e96285056c57183e2ff8ff1`，后续只补本文和两张正式截图，构建代码不再变化。

发布前验证没有未封存的在途生成任务，`SUB2VIDEO_SKIP_BOOTSTRAP=true`保持不变；本轮没有迁移、初始化数据或服务环境变更，审查原版回退兼容后使用既有脚本留存旧二进制备份。发布前后项目/任务/订单/流水/余额、视频与图片配置及执行配置健康摘要均一致。新后端SHA-256为`11657d6529bb3b0bc07b3a4114e3860f205f0e79b6c6e2cc6f588b43cf19281f`，旧版为`cfef701de447e7172496f404740633c86bc3d374a1b2840b607935f74146128b`。前端未重建/发布，HTTP入口SHA-256仍为`ec79b35fc0bf8fb287515487e3ecde233d9960ba6f23ec6e2eb31c73044704a4`。

旧单仅调用一次现有管理员核对接口`POST /api/v1/admin/tasks/tsk_20261113_9932e70c7de1/reconcile`，以原始错误、事件、时间、缺少上游ID及未退款订单为依据，明确执行refund，没有直接SQL改业务数据。结果：

- 任务从生成中/待核对变为失败，进度0、reviewRequired=false，保留原始参数拒绝原因。
- 订单从paid变为refunded；新增且仅新增一条0.90元退款流水、一次task.reconcile审计和一次reconciled事件。
- 原提交事件仍只有一次，没有向供应商重提、轮询或新建生成任务。
- 所属钱包253.10→254.00元；全库余额1021.75→1022.65元，流水16→17；项目10、任务12、订单12保持不变，供给健康及定价/图片配置摘要不变。

真实账号桌面/手机2/2只读浏览器验收通过：任务卡为失败、不再有待核对/旋转加载，生成中数量为0；详情显示“生成失败，费用已退回”。页面没有业务写请求，验收前后钱包保持254.00元。正式截图已逐图检查：[桌面](submit-rejection-107-desktop-2026-11-13.png)、[手机](submit-rejection-107-mobile-2026-11-13.png)。本轮没有付费生成来复现拒绝；新分类与自动退款由107真实PostgreSQL/Redis加假供应商的Runner集成验证，正式环境验收验证的是原问题旧单及其真实账务修复。

## 清理与交付边界

发布包、源代码归档、Go日志、构建/检查记录、退款接口结果、数据库复核摘要及浏览器证据留存在上述发布目录，目录0700、文件0600。专属PostgreSQL/Redis测试容器按任务标签核对后停止并删除，25433/26380端口关闭，远程任务临时目录已删除；本地`.tmp_submit_rejection_20261113_s1`移入回收站。清理后正式后端健康及前端摘要再次通过。

代码改动限AutoDL提交分类、供应商健康判断、核对退款原始原因保留及相应测试。原有45项用户/协作者未提交变更保留，未推送Git远程。无已知阻断问题。真实网络超时或无法判定是否受理的回执仍需核对，不能据此自动退款或重新提交；用户应先修正提示词与实际参考音频的对应关系，再明确发起新的预估/生成。
