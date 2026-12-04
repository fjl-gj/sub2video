import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import {
  ArrowDownToLine,
  ArrowLeft,
  Clapperboard,
  ChevronRight,
  Folder,
  FolderInput,
  ImageIcon,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { displayTaskTitle } from "@/lib/task-title";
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
import type { DirectoryNodes, ProjectList } from "@/features/library/types";
import { downloadAsset, useAssetBlob } from "@/features/library/asset-media";
import { TaskProgress, TaskStatus } from "./task-status";
import { TaskKindBadge } from "./task-kind";
import { TaskPromptPreview } from "./task-prompt-preview";
import { useStableMediaSource } from "./task-media-source";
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
  const [saveDirectory, setSaveDirectory] = useState<{ projectId: string; path: string[] } | null>(null);
  const saveDirectoryRegion = useRef<HTMLDivElement>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [savedLocation, setSavedLocation] = useState("");
  const task = useQuery({
    queryKey: ["task", id],
    queryFn: ({ signal }) =>
      api.get<TaskDetail>(`/client/tasks/${encodeURIComponent(id)}`, undefined, { signal }),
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
  const savePath = saveDirectory?.projectId === selectedProjectId
    ? saveDirectory.path
    : isImage ? ["资产", "素材"] : ["视频", "正片镜头"];
  const directory = useQuery({
    queryKey: ["save-task-directory", selectedProjectId, savePath.join("/")],
    queryFn: () => api.get<DirectoryNodes>(
      `/client/projects/${encodeURIComponent(selectedProjectId)}/nodes`,
      { path: savePath.join("/") },
    ),
    enabled: saveOpen && !!selectedProjectId && projects.isSuccess,
    retry: false,
    staleTime: 0,
  });
  const directoryReady = directory.isSuccess && !directory.isFetching &&
    JSON.stringify(directory.data.path) === JSON.stringify(savePath);
  function browseSaveDirectory(path: string[]) {
    saveDirectoryRegion.current?.focus();
    setSaveDirectory({ projectId: selectedProjectId, path });
  }

  const save = useMutation({
    mutationFn: (destination: { projectId: string; folderPath: string[] }) =>
      api.post<{ path: string[] }>(
        `/client/tasks/${encodeURIComponent(id)}/save-to-project`,
        destination,
      ),
    onSuccess: async (result, destination) => {
      setSavedLocation(assetLocation(destination.projectId, result.path));
      setSaveOpen(false);
      toast.success("已保存到资产");
      await refreshAssetQueries(queryClient, destination.projectId, id);
    },
  });

  const canSave = !!selectedProjectId && projects.isSuccess && !projects.isFetching &&
    directoryReady && savePath.length > 0 && !save.isPending;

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
  const displayTitle = data ? displayTaskTitle(data) : "任务详情";
  const media = useStableMediaSource(data?.downloadUrl, id);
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
        title={displayTitle}
        actions={
          <Button
            variant="outline"
            onClick={() => void task.refetch({ cancelRefetch: false })}
            disabled={task.isFetching}
          >
            <RefreshCw className={task.isFetching ? "animate-spin" : ""} />
            刷新状态
          </Button>
        }
      />
      {task.isError && data && <Alert variant="destructive"><AlertTitle>任务状态更新失败</AlertTitle><AlertDescription>{errorMessage(task.error, "任务状态暂时无法更新")} 仍显示上次获取的状态，可点击刷新重试。</AlertDescription></Alert>}
      {task.isPending ? (
        <Skeleton className="h-96 w-full" />
      ) : task.isError && !data ? (
        <PageError
          error={errorMessage(task.error, "任务详情暂时无法读取")}
          retry={() => void task.refetch({ cancelRefetch: false })}
        />
      ) : data ? (
        <>
          {data.reviewRequired && (
            <Alert>
              <AlertTitle>任务正在核对</AlertTitle>
              <AlertDescription>
                任务需要进一步核对，请保留此任务编号，等待管理员核对后继续查询、交付或退款。不要重复提交相同任务。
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
            <section className="task-detail-main" aria-label="生成结果">
              <div className="task-detail-result-heading">
                <h2>生成结果</h2>
                <div className="flex flex-wrap items-center gap-2">
                  <TaskKindBadge kind={data.kind} />
                  <TaskStatus status={data.status} reviewRequired={data.reviewRequired} />
                  {data.refundAmount > 0 && (
                    <span className="text-sm text-muted-foreground">
                      已退款 ¥{data.refundAmount.toFixed(2)}
                      {data.refundedAt ? ` · ${new Date(data.refundedAt).toLocaleString("zh-CN")}` : ""}
                    </span>
                  )}
                </div>
              </div>
              <div
                data-kind={data.kind || "video"}
                className={
                  ready && !media.failed
                    ? "task-viewer task-player"
                    : "task-viewer task-viewer-message"
                }
              >
                {ready ? (
                  isImage ? <ImageTaskPreview url={data.results?.[0]?.url || data.downloadUrl} title={displayTitle} /> : media.failed ? (
                    <EmptyState
                      variant="plain"
                      icon={Clapperboard}
                      title="浏览器暂时无法播放"
                      description="可下载成片，或刷新重试。"
                    />
                  ) : (
                    <video
                      src={media.source}
                      controls
                      playsInline
                      preload="metadata"
                      className="size-full object-contain"
                      onError={media.onError}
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
                    setSaveDirectory(null);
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
              <TaskPromptPreview key={id} prompt={data.prompt} />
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
              选择项目和已有文件夹。保存后可在资产中查看。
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
                onValueChange={(value) => { setProjectId(value); setSaveDirectory(null); }}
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
            {selectedProjectId && projects.isSuccess && (
              <div className="space-y-3">
                <Label>目标目录</Label>
                <nav aria-label="保存目录路径" className="flex flex-wrap items-center gap-1">
                  <Button type="button" variant="ghost" size="sm" disabled={save.isPending} aria-current={!savePath.length ? "page" : undefined} onClick={() => browseSaveDirectory([])}>
                    项目根目录
                  </Button>
                  {savePath.map((name, index) => (
                    <span key={JSON.stringify(savePath.slice(0, index + 1))} className="flex min-w-0 items-center gap-1">
                      <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
                      <Button type="button" variant="ghost" size="sm" className="max-w-full truncate" disabled={save.isPending} aria-current={index === savePath.length - 1 ? "page" : undefined} title={name} onClick={() => browseSaveDirectory(savePath.slice(0, index + 1))}>
                        {name}
                      </Button>
                    </span>
                  ))}
                </nav>
                <div ref={saveDirectoryRegion} role="region" aria-label="保存目录内容" aria-busy={directory.isFetching} tabIndex={0} className="scroll-surface grid max-h-48 gap-2 overflow-y-auto">
                  {directory.isError ? (
                    <PageError error={errorMessage(directory.error, "目录暂时无法读取")} retry={() => void directory.refetch()} />
                  ) : directory.isFetching ? (
                    <p role="status" className="text-sm text-muted-foreground">正在读取目录…</p>
                  ) : directoryReady && directory.data.folders.length ? (
                    [...directory.data.folders].sort((first, second) => first.name.localeCompare(second.name, "zh-CN")).map(folder => (
                      <Button type="button" key={folder.name} variant="outline" className="justify-start" disabled={save.isPending} aria-label={`进入文件夹 ${folder.name}`} title={folder.name} onClick={() => browseSaveDirectory([...savePath, folder.name])}>
                        <Folder aria-hidden="true" /><span className="truncate">{folder.name}</span>
                      </Button>
                    ))
                  ) : directoryReady && savePath.length > 0 ? (
                    <p className="text-sm text-muted-foreground">当前文件夹没有子目录，可直接保存到这里。</p>
                  ) : null}
                </div>
                {!savePath.length && <p className="text-sm text-muted-foreground">请选择一个文件夹。</p>}
              </div>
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
                !canSave
              }
              onClick={() => { if (canSave) save.mutate({ projectId: selectedProjectId, folderPath: [...savePath] }); }}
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
