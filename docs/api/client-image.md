# AI-Image首版接口

客户端使用现有登录与Gin `/api/v1` 前缀。模型、图片任务、项目画布归属与视频任务保持同一账户体系；客户端不接触供应商凭据。

## 管理配置

`GET /admin/image-settings` 返回 `{revision,enabled,baseUrl,apiKeyConfigured,models}`。模型包含 `{id,name,enabled,sizes,qualities,supportsReference,prices:[{size,quality,pricePerImage}]}`。

`PUT /admin/image-settings` 提交当前revision、完整配置和可选apiKey。密钥只写且加密，不在GET或响应中回显；留空保持。已配置密钥后更换接口地址，必须同时填写新密钥。旧revision返回409。未配置正价的模型不可启用。客户售价精确到分，后续新任务使用保存后的配置。

## 客户端创作

- `GET /client/images/catalog`：`{available,reason,pricingRevision,models,maxCount:1,maxReferences:4}`。目录只公开已开放且有合法售价的模型；总开关、密钥、存储或模型未就绪时available=false。
- `POST /client/images/estimate`：提交 `{modelId,size,quality,count:1,sourceMeta?:{refs:[{type:'asset'|'upload',id}]}}`；返回 `{available,pricingRevision,billing:{basis:'image',pricePerImage,estimatedTotal,currency:'CNY'},selection}`。只估价，不创建消费单。
- `POST /client/images/tasks`：以上参数加 `{projectId,prompt,title,clientRequestId,pricingRevision}`，返回 `{task,orderId,balance,alreadyDone}`。每任务单张，clientRequestId固定保存用于精确恢复。创建、订单和扣费同事务。
- `GET /client/images/tasks?clientRequestId=...`：按当前用户的原请求精确查找；也支持page/pageSize/status/q分页筛选。
- `GET /client/images/tasks/:id`：任务与当前状态、`imageParams`、`results`、`failureReason`、`reviewRequired`、`deliveryStatus`。结果使用真实MIME及像素尺寸，不能用请求尺寸伪装实际输出。
- `GET /client/images/tasks/:id/result?download=true`：鉴权图片内容。地址不会携带上游密钥或供应商临时URL。

旧 `/client/tasks`、`/client/tasks/:id` 与管理端任务接口统一增加kind=image/video，分页与状态计数在服务端统一；客户端不拼接两个独立分页。图片保存资产继续使用 `POST /client/tasks/:id/save-to-project`，返回的asset.id可以作为后续图片或视频的引用。

`GET /client/tasks`与`GET /admin/tasks`支持可选`kind=image|video`；省略或空值查询全部，其他值（包括字符串all）返回`400 INVALID_TASK_KIND`。items、total和counts使用同一kind与keyword范围；status只缩窄items／total，各状态counts不被当前status截断。原page/pageSize、排序和用户归属范围保留，管理端响应增加counts字段。

## 错误与恢复

| HTTP/code | 客户端处理 |
| --- | --- |
| 400 BAD_REQUEST | 明确未创建，清保留记录、占位卡与旧报价，修正后重新估价 |
| 402 INSUFFICIENT_BALANCE | 明确未创建，充值或调整后重新估价 |
| 409 PRICING_CHANGED | 明确未创建，重新读取目录与报价，再由用户确认 |
| 409 IDEMPOTENCY_CONFLICT | 保留原编号并查询原任务，不自动换编号重发 |
| 409 CANVAS_CONFLICT | 保留本页状态，明确选择读取最新画布 |
| 503 IMAGE_UNAVAILABLE | 明确配置未开放的收据，清创建保留记录并更新目录 |
| 500 IMAGE_REQUEST_UNCERTAIN或网络未知 | 保留原请求；精确查询并使用原编号恢复，不能生成新的编号绕过 |

GET后未找到时，仅重用同一编号与原始body。不同类型或不同内容复用编号会被拒绝。供应商同步调用已经开始而响应不确定时，任务进入核对；用户和管理员均不能直接重发该图片请求。管理员只有在核对明确未受理后才可确认退款。

## 项目画布

`GET /client/projects/:id/canvas` 返回 `{projectId,revision,nodes,viewport,draft}`；每项目一张画布。

`PUT /client/projects/:id/canvas` 提交 `{expectedRevision,nodes,viewport,draft}`。节点只保存 `{id,type,x,y,width,height,assetId?,assetProjectId?,taskId?,clientRequestId?,text?}`；draft保存prompt/modelId/size/quality与引用ID。引用必须归当前账户，坐标/文档有界。assetProjectId是图片的真实来源项目；保存时由服务端校验并填充缺失值，允许同账户跨项目引用，伪造来源或没有assetId却指定来源会被拒绝。旧画布无需迁移，GET仅为仍存在且归属正确的资产补全响应中的来源，不修改数据库文档或revision；已删除／不可访问素材仍返回未知来源。禁止把base64、供应商密钥或签名URL作为画布媒体数据。成功返回新revision，冲突409，不静默覆盖。

资产页通过`/app/create/image?project=...&fromAsset=...&assetAction=canvas|reference`传递选择意图。画布先从该账户项目资产中查找对应图片并确认，再添加节点／参考；URL本身不能绕过归属校验，也不会创建付费任务。

## 执行与验收边界

图片独立执行器按跨进程租约处理，视频Worker不接图片。明确失败使用既有账本幂等退款；响应不确定进入人工核对。成功图片先写可恢复spool，再进入对象存储；存储重试不再次调用付费图片接口，交付总截止1小时。输出在尺寸限制后完整解码，截断PNG即使HTTP200也不能算成功。

本轮上游实测：gpt-image-2.6-flare JSON文生图返回200；参考编辑的multipart文件part设置image/png后返回200，application/octet-stream首次被400拒绝。请求1024×1024的首次输出实际1536×1024，故必须记录真实尺寸。其他型号的存在通过模型目录核对，不等同于逐个付费生成验收。
