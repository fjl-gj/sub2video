import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import {
  ArrowDownToLine,
  ArrowLeft,
  Clapperboard,
  Folder,
  FolderInput,
  ImageIcon,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { refreshAssetQueries } from "@/lib/asset-invalidation";
import { EmptyState, PageError, PageHeader } from "@/components/page-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import type { ProjectList } from "@/features/library/types";
import { downloadAsset, useAssetBlob } from "@/features/library/asset-media";
import { TaskProgress, TaskStatus } from "./task-status";
import { TaskKindBadge } from "./task-kind";
import type { TaskDetail } from "./types";
import "./tasks.css";

function assetLocation(projectId: string, folderPath: string[]) {
  return `/app/assets?${new URLSearchParams({ project: projectId, folder: folderPath.join("/") })}`;
}

function ImageTaskPreview({ url, title }: { url: string; title: string }) {
  const internal = url.startsWith("/api/v1/");
  const blob = useAssetBlob(internal ? url : undefined);
  const source = internal ? blob.url : url;
  const [failedUrl, setFailedUrl] = useState("");
  if (blob.error || (source && failedUrl === source)) return <EmptyState variant="plain" icon={ImageIcon} title="图片暂时无法预览" description="可下载图片，或刷新重试。" />;
  if (!source) return <Loader2 className="size-6 animate-spin" aria-label="图片读取中" />;
  return <img src={source} alt={title || "生成图片"} className="size-full object-contain" onError={() => setFailedUrl(source)} />;
}

export function TaskDetailPage({ taskId }: { taskId?: string }) {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const id =
    taskId ||
    decodeURIComponent(
      window.location.pathname.split("/").filter(Boolean).at(-1) ?? "",
    );
  const queryClient = useQueryClient();
  const [saveOpen, setSaveOpen] = useState(false);
  const [projectId, setProjectId] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [mediaErrorUrl, setMediaErrorUrl] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [savedLocation, setSavedLocation] = useState("");
  const task = useQuery({
    queryKey: ["task", id],
    queryFn: () =>
      api.get<TaskDetail>(`/client/tasks/${encodeURIComponent(id)}`),
    enabled: !!id,
    refetchInterval: (query) =>
      ["排队中", "生成中"].includes(query.state.data?.status ?? "") ||
      query.state.data?.deliveryStatus === "pending_storage"
        ? 5000
        : false,
  });
  const isImage = task.data?.kind === "image";
  const projects = useQuery({
    queryKey: ["projects"],
    queryFn: () => api.get<ProjectList>("/client/projects", { trashed: false }),
    enabled: saveOpen,
  });
  const selectedProjectId = projects.data?.items.some(
    (item) => item.id === projectId,
  )
    ? projectId
    : projects.data?.currentProjectId || projects.data?.items[0]?.id || "";

  const save = useMutation({
    mutationFn: () =>
      api.post<{ path: string[] }>(
        `/client/tasks/${encodeURIComponent(id)}/save-to-project`,
        { projectId: selectedProjectId },
      ),
    onSuccess: async (result) => {
      setSavedLocation(assetLocation(selectedProjectId, result.path));
      setSaveOpen(false);
      toast.success("已保存到资产");
      await refreshAssetQueries(queryClient, selectedProjectId, id);
    },
  });

  const cancel = useMutation({
    mutationFn: () =>
      api.post<{ refundAmount: number }>(
        `/client/tasks/${encodeURIComponent(id)}/cancel`,
      ),
    onSuccess: async (result) => {
      setCancelOpen(false);
      toast.success(
        result.refundAmount > 0
          ? `任务已取消，退回 ¥${result.refundAmount.toFixed(2)}`
          : "任务已取消",
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["task", id] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["wallet"] }),
        queryClient.invalidateQueries({ queryKey: ["wallet-transactions"] }),
      ]);
    },
  });

  async function download() {
    if (downloading) return;
    setDownloading(true);
    setDownloadError("");
    try {
      const result = await api.get<TaskDetail>(
        `/client/tasks/${encodeURIComponent(id)}`,
        { download: true },
      );
      if (result.deliveryStatus !== "ready" || !result.downloadUrl)
        throw new Error(isImage ? "图片尚未交付，请稍后再试" : "成片尚未交付，请稍后再试");
      const mime = result.results?.[0]?.mimeType;
      const imageExtensions: Record<string, string> = { "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
      const extension = isImage ? (imageExtensions[mime || ""] || "png") : "mp4";
      if (result.downloadUrl.startsWith("/api/v1/")) {
        await downloadAsset(result.downloadUrl, `${result.title || id}.${extension}`);
        return;
      }
      const link = document.createElement("a");
      link.href = result.downloadUrl;
      link.download = `${result.title || id}.${extension}`;
      link.rel = "noopener noreferrer";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (error) {
      setDownloadError(errorMessage(error, "下载地址暂时不可用"));
    } finally {
      setDownloading(false);
    }
  }

  const data = task.data;
  const savedHref =
    savedLocation ||
    (data?.savedDestination
      ? assetLocation(
          data.savedDestination.projectId,
          data.savedDestination.folderPath,
        )
      : "");
  const ready = data?.deliveryStatus === "ready" && !!data.downloadUrl;
  const savedSearch = savedHref
    ? Object.fromEntries(new URLSearchParams(savedHref.split("?")[1]))
    : undefined;

  return (
    <div className="space-y-6">
      <Button variant="ghost" size="sm" asChild>
        <Link to="/app/tasks" search={{ ...(search.kind === "image" || search.kind === "video" ? { kind: search.kind } : {}), ...(typeof search.project === "string" ? { project: search.project } : {}) }}>
          <ArrowLeft />
          返回任务
        </Link>
      </Button>
      <PageHeader
        title={data?.title || "任务详情"}
        actions={
          <Button
            variant="outline"
            onClick={() => void task.refetch()}
            disabled={task.isFetching}
          >
            <RefreshCw className={task.isFetching ? "animate-spin" : ""} />
            刷新状态
          </Button>
        }
      />
      {task.isPending ? (
        <Skeleton className="h-96 w-full" />
      ) : task.isError ? (
        <PageError
          error={errorMessage(task.error, "任务详情暂时无法读取")}
          retry={() => void task.refetch()}
        />
      ) : data ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <TaskKindBadge kind={data.kind} />
            <TaskStatus
              status={data.status}
              reviewRequired={data.reviewRequired}
            />
            {data.refundAmount > 0 && (
              <span className="text-sm text-muted-foreground">
                已退款 ¥{data.refundAmount.toFixed(2)}
                {data.refundedAt
                  ? ` · ${new Date(data.refundedAt).toLocaleString("zh-CN")}`
                  : ""}
              </span>
            )}
          </div>
          {data.reviewRequired && (
            <Alert>
              <AlertTitle>提交结果正在核对</AlertTitle>
              <AlertDescription>
                目前无法确认生成是否受理，请保留此任务编号，等待管理员核对。不要重复提交相同任务。
              </AlertDescription>
            </Alert>
          )}
          {data.failureReason && (
            <Alert variant={data.status === "失败" ? "destructive" : "default"}>
              <AlertTitle>
                {data.status === "失败" ? "任务未完成" : "任务状态说明"}
              </AlertTitle>
              <AlertDescription>{data.failureReason}</AlertDescription>
            </Alert>
          )}

          <div className="task-detail-layout">
            <section className="space-y-4" aria-label="生成结果">
              <div
                data-kind={data.kind || "video"}
                className={
                  ready && mediaErrorUrl !== data.downloadUrl
                    ? "task-viewer task-player"
                    : "task-viewer task-viewer-message"
                }
              >
                {ready ? (
                  isImage ? <ImageTaskPreview url={data.results?.[0]?.url || data.downloadUrl} title={data.title} /> : mediaErrorUrl === data.downloadUrl ? (
                    <EmptyState
                      variant="plain"
                      icon={Clapperboard}
                      title="浏览器暂时无法播放"
                      description="可下载成片，或刷新重试。"
                    />
                  ) : (
                    <video
                      key={data.downloadUrl}
                      src={data.downloadUrl}
                      controls
                      playsInline
                      preload="metadata"
                      className="size-full object-contain"
                      onError={() => setMediaErrorUrl(data.downloadUrl)}
                    />
                  )
                ) : (
                  <EmptyState
                    variant="plain"
                    icon={Clapperboard}
                    title={
                      data.deliveryStatus === "pending_storage"
                        ? "生成完成，正在交付"
                        : data.status === "失败"
                          ? (isImage ? "此任务没有可用图片" : "此任务没有可用成片")
                          : data.executionWaiting
                            ? "正在等待生成条件就绪"
                            : (isImage ? "图片正在准备中" : "镜头正在准备中")
                    }
                    description={
                      data.deliveryStatus === "pending_storage"
                        ? (isImage ? "图片正在保存，完成后可预览和下载。" : "成片正在保存，完成后可预览和下载。")
                        : data.status === "失败"
                          ? "请查看状态说明与退款记录。"
                          : undefined
                    }
                  />
                )}
              </div>
              {["排队中", "生成中"].includes(data.status) && (
                <div className="space-y-2">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>{data.status}</span>
                    <span>{Math.max(0, Math.min(100, data.progress))}%</span>
                  </div>
                  <TaskProgress value={data.progress} />
                </div>
              )}
              <div className="task-detail-actions">
                <Button
                  disabled={!ready || downloading}
                  onClick={() => void download()}
                >
                  {downloading ? (
                    <Loader2 className="animate-spin" />
                  ) : (
                    <ArrowDownToLine />
                  )}
                  {isImage ? "下载图片" : "下载成片"}
                </Button>
                <Button
                  variant="outline"
                  disabled={!ready}
                  onClick={() => {
                    save.reset();
                    setSaveOpen(true);
                  }}
                >
                  <FolderInput />
                  保存到资产
                </Button>
                {savedHref && (
                  <Button variant="ghost" asChild>
                    <Link to="/app/assets" search={savedSearch}>
                      <Folder />
                      在资产中查看
                    </Link>
                  </Button>
                )}
                {data.canCancel === true && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      cancel.reset();
                      setCancelOpen(true);
                    }}
                  >
                    取消任务
                  </Button>
                )}
                <Button variant="ghost" asChild>
                  <Link
                    to={isImage ? "/app/create/image" : "/app/create"}
                    search={{ fromTask: id, ...(data.projectId ? { project: data.projectId } : {}) }}
                  >
                    <SlidersHorizontal />
                    重新配置
                  </Link>
                </Button>
                {data.projectId && <Button variant="ghost" asChild><Link to="/app/create/image" search={{ project: data.projectId, focusTask: id }}>在画布中查看</Link></Button>}
              </div>
              {downloadError && (
                <p className="text-sm text-destructive" role="alert">
                  {downloadError}
                </p>
              )}
            </section>
            <aside className="task-detail-aside space-y-5">
              <h2>创作参数</h2>
              <dl className="task-specs">
                {(isImage ? [
                  ["创作模式", data.mode],
                  ["图片模型", data.imageParams?.modelCode],
                  ["尺寸", data.imageParams?.size],
                  ["质量", data.imageParams?.quality],
                  ["数量", `${data.imageParams?.count ?? 1} 张`],
                  ["预扣费用", `¥${data.cost.toFixed(2)}`],
                  ["任务编号", id],
                  ["创建时间", data.createdAt ? new Date(data.createdAt).toLocaleString("zh-CN") : "—"],
                ] : [
                  ["创作模式", data.mode],
                  ["时长", data.duration],
                  ["分辨率", data.resolution],
                  ["画幅", data.aspectRatio],
                  ["自动音频", data.generateAudio ? "开启" : "关闭"],
                  ["预扣费用", `¥${data.cost.toFixed(2)}`],
                  ["任务编号", id],
                  [
                    "创建时间",
                    data.createdAt
                      ? new Date(data.createdAt).toLocaleString("zh-CN")
                      : "—",
                  ],
                ]).map(([label, value]) => (
                  <div className="flex justify-between gap-4" key={label}>
                    <dt className="shrink-0 text-muted-foreground">{label}</dt>
                    <dd className="text-right">{value || "—"}</dd>
                  </div>
                ))}
              </dl>
              {data.prompt && (
                <div className="space-y-2 border-t pt-4">
                  <h2 className="text-sm font-medium">画面描述</h2>
                  <p className="whitespace-pre-wrap break-words text-sm leading-6 text-muted-foreground">
                    {data.prompt}
                  </p>
                </div>
              )}
            </aside>
          </div>
        </>
      ) : null}

      <Dialog
        open={saveOpen}
        onOpenChange={(open) => {
          if (!save.isPending) setSaveOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>保存到资产</DialogTitle>
            <DialogDescription>
              {isImage ? "图片会保存到所选项目的图片资产目录。" : "成片会保存到所选项目的“视频 / 正片镜头”目录。"}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-3">
            <Label htmlFor="save-project">目标项目</Label>
            {projects.isError ? (
              <PageError
                error={errorMessage(projects.error, "项目暂时无法读取")}
                retry={() => void projects.refetch()}
              />
            ) : (
              <Select
                value={selectedProjectId}
                onValueChange={setProjectId}
                disabled={projects.isPending || save.isPending}
              >
                <SelectTrigger id="save-project">
                  <SelectValue
                    placeholder={
                      projects.isPending ? "正在读取项目…" : "选择项目"
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {projects.data?.items.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {!projects.isPending &&
              !projects.isError &&
              !projects.data?.items.length && (
                <p className="text-sm text-muted-foreground">
                  还没有项目，请先在
                  <Link
                    to="/app/assets"
                    className="underline underline-offset-4"
                  >
                    资产页面创建项目
                  </Link>
                  。
                </p>
              )}
            {save.isError && (
              <p className="text-sm text-destructive" role="alert">
                {errorMessage(save.error, "保存失败，请重试")}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={save.isPending}
              onClick={() => setSaveOpen(false)}
            >
              取消
            </Button>
            <Button
              disabled={
                !selectedProjectId || save.isPending || projects.isError
              }
              onClick={() => save.mutate()}
            >
              {save.isPending && <Loader2 className="animate-spin" />}{isImage ? "保存图片" : "保存成片"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={cancelOpen}
        onOpenChange={(open) => {
          if (!cancel.isPending) setCancelOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>取消这个任务？</DialogTitle>
            <DialogDescription>
              执行前可取消，取消成功后退回预扣费用。
            </DialogDescription>
          </DialogHeader>
          {cancel.isError && (
            <p className="text-sm text-destructive" role="alert">
              {errorMessage(cancel.error, "当前任务无法取消")}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={cancel.isPending}
              onClick={() => setCancelOpen(false)}
            >
              继续等待
            </Button>
            <Button
              variant="destructive"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate()}
            >
              {cancel.isPending && <Loader2 className="animate-spin" />}
              确认取消任务
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default TaskDetailPage;
