import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import {
  ArrowUpRight,
  Clapperboard,
  Ellipsis,
  ImageIcon,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { refreshAssetQueries } from "@/lib/asset-invalidation";
import type { ProjectList } from "@/features/library/types";
import { EmptyState, PageError, PageHeader } from "@/components/page-shell";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { TaskMedia } from "./task-media";
import { TaskProgress, TaskStatus } from "./task-status";
import { TaskKindBadge, TaskKindFilters, useTaskKindFilter } from "./task-kind";
import type { TaskItem, TaskList } from "./types";
import "./tasks.css";

const PAGE_SIZE = 10;
const STATUSES = ["全部", "排队中", "生成中", "已完成", "失败"];
function canTrash(task: TaskItem) {
  return !task.reviewRequired && ["已完成", "失败", "已取消"].includes(task.status) && (task.status !== "已完成" || task.progress >= 100);
}

export function TasksPage() {
  const client = useQueryClient();
  const [trashTarget, setTrashTarget] = useState<TaskItem | null>(null);
  const openingTrash = useRef(false);
  const { kind, page, setKind, setPage } = useTaskKindFilter();
  const routeSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const projectId = typeof routeSearch.project === "string" ? routeSearch.project.trim() : "";
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.get<ProjectList>("/client/projects", { trashed: false }), enabled: !!projectId });
  useEffect(() => { setPage(1); }, [projectId, setPage]);
  const [status, setStatus] = useState("全部");
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");
  useEffect(() => {
    if (search.trim() === keyword) return;
    const timer = window.setTimeout(() => {
      setKeyword(search.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search, keyword, setPage]);
  const tasks = useQuery({
    queryKey: ["tasks", status, page, keyword, kind, projectId],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      api.get<TaskList>("/client/tasks", {
        status: status === "全部" ? undefined : status,
        kind: kind === "all" ? undefined : kind,
        page,
        pageSize: PAGE_SIZE,
        keyword: keyword || undefined,
        projectId: projectId || undefined,
      }, { signal }),
    refetchInterval: (query) =>
      query.state.data?.items.some((task) =>
        ["排队中", "生成中"].includes(task.status),
      )
        ? 5000
        : false,
  });
  const items = tasks.data?.items ?? [];
  const moveToTrash = useMutation({
    mutationFn: async (task: TaskItem) => {
      if (!canTrash(task)) throw new Error("任务结束并核对完成后才能移入回收站");
      const result = await api.post<{ ok: boolean }>(`/client/tasks/${encodeURIComponent(task.id)}/trash`);
      if (result.ok !== true) throw new Error("未能确认任务已移入回收站，请刷新列表核对");
    },
    onSuccess: async (_result, task) => {
      setTrashTarget(null);
      toast.success("任务已移入回收站");
      await Promise.all([refreshAssetQueries(client, task.projectId, task.id), client.invalidateQueries({ queryKey: ["trash"] })]);
    },
  });
  const pages = Math.max(1, Math.ceil((tasks.data?.total ?? 0) / PAGE_SIZE));
  const results = useRef<HTMLElement>(null);
  const selectionKey = JSON.stringify([kind, status, page, keyword, projectId]);
  const detailSearch = kind === "all" && !projectId ? undefined : { kind: kind === "all" ? undefined : kind, project: projectId || undefined };
  const displayedSelection = useRef(selectionKey);
  useEffect(() => {
    if (!tasks.isSuccess || tasks.isPlaceholderData) return;
    if (displayedSelection.current !== selectionKey) results.current?.scrollTo({ top: 0 });
    displayedSelection.current = selectionKey;
  }, [selectionKey, tasks.isSuccess, tasks.isPlaceholderData, tasks.dataUpdatedAt]);
  function filterStatus(value: string) {
    setStatus(value);
    setPage(1);
  }

  return (
    <div className="task-page">
      <div className="task-page-controls">
      <PageHeader
        title="任务"
        actions={
          <Button asChild>
            <Link to={kind === "image" ? "/app/create/image" : "/app/create"} search={projectId ? { project: projectId } : undefined}>
              <Plus />
              新建创作
            </Link>
          </Button>
        }
      />
      {projectId && <div className="task-project-context"><p>当前项目：{projects.data?.items.find((item) => item.id === projectId)?.name || "项目任务"}</p><div className="flex gap-2"><Button variant="ghost" size="sm" asChild><Link to="/app/assets" search={{ project: projectId }}>返回项目资产</Link></Button><Button variant="ghost" size="sm" asChild><Link to="/app/tasks" search={{ kind: kind === "all" ? undefined : kind }}>查看全部项目</Link></Button></div></div>}
      <TaskKindFilters value={kind} onChange={setKind} />
      <div className="task-toolbar">
        <div className="task-filters scroll-surface" aria-label="按任务状态筛选">
          {STATUSES.map((item) => (
            <Button
              key={item}
              variant="filter"
              aria-pressed={status === item}
              onClick={() => filterStatus(item)}
            >
              {item}
              <span className="task-filter-count ml-1 hidden text-xs tabular-nums text-muted-foreground sm:inline-block">
                {tasks.data?.counts[item] ?? "—"}
              </span>
            </Button>
          ))}
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <div className="task-search">
            <Search aria-hidden="true" />
            <Input
              className="pl-9"
              aria-label="搜索全部任务"
              placeholder="搜索任务名称或编号"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="刷新任务"
            disabled={tasks.isFetching}
            onClick={() => void tasks.refetch({ cancelRefetch: false })}
          >
            <RefreshCw className={tasks.isFetching ? "animate-spin" : ""} />
          </Button>
        </div>
      </div>
      </div>
      <section ref={results} className="task-results scroll-surface" tabIndex={0} aria-label="任务列表" aria-busy={tasks.isFetching || tasks.isPlaceholderData}>
        {tasks.isFetching && !tasks.isPending && <span role="status" className="sr-only">正在更新任务</span>}
        <div className="task-results-content" inert={tasks.isPlaceholderData}>
      {tasks.isPending ? (
        <div className="task-gallery">
          {[1, 2, 3, 4, 5, 6].map((item) => (
            <Skeleton key={item} className="aspect-video w-full" />
          ))}
        </div>
      ) : tasks.isError && !tasks.data ? (
        <PageError
          error={errorMessage(tasks.error, "任务列表暂时无法读取")}
          retry={() => void tasks.refetch({ cancelRefetch: false })}
        />
      ) : !items.length ? (
        <EmptyState
          variant="plain"
          icon={kind === "image" ? ImageIcon : Clapperboard}
          title={
            tasks.isPlaceholderData
              ? "正在更新任务"
              : keyword
              ? "没有找到匹配的任务"
              : status === "全部"
                ? "暂无任务"
                : "暂无" + status + "的任务"
          }
          action={
            !keyword ? (
              <Button asChild variant="outline">
                <Link to={kind === "image" ? "/app/create/image" : "/app/create"} search={projectId ? { project: projectId } : undefined}>
                  <Plus />
                  开始创作
                </Link>
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="task-gallery">
            {items.map((task) => (
              <article className="task-tile" key={task.id}>
                <Link
                  className="task-cover"
                  to={"/app/tasks/" + encodeURIComponent(task.id)}
                  search={detailSearch}
                  aria-label={"查看 " + (task.title || task.id)}
                >
                  <TaskMedia
                    url={task.thumbUrl}
                    title={task.title}
                    active={["排队中", "生成中"].includes(task.status)}
                    kind={task.kind}
                  />
                  <span className="task-tile-status">
                    <TaskStatus
                      status={task.status}
                      reviewRequired={task.reviewRequired}
                    />
                  </span>
                  <span className="task-tile-kind"><TaskKindBadge kind={task.kind} /></span>
                  {task.status === "生成中" && (
                    <span className="task-tile-progress">
                      <span className="mb-2 flex justify-between text-xs">
                        <span>生成中</span>
                        <span>{task.progress}%</span>
                      </span>
                      <TaskProgress value={task.progress} />
                    </span>
                  )}
                </Link>
                <div className="task-tile-caption">
                  <div>
                    <Link
                      className="task-tile-title"
                      to={"/app/tasks/" + encodeURIComponent(task.id)}
                      search={detailSearch}
                      title={task.title}
                    >
                      {task.title || (task.kind === "image" ? "未命名图片" : "未命名镜头")}
                    </Link>
                    <p className="task-tile-mode">{task.mode}</p>
                    <div className="task-tile-meta">
                      <span className="task-tile-specification">{task.kind === "image" ? `${task.imageParams?.count ?? 1} 张 · ${task.imageParams?.size || task.resolution || "—"}` : `${task.duration} · ${task.resolution}`}</span>
                      <span className="task-tile-price">
                        ¥{task.cost.toFixed(2)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {task.time}
                    </p>
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={(task.title || task.id) + " 的操作"}
                      >
                        <Ellipsis />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" onCloseAutoFocus={(event) => { if (openingTrash.current) { event.preventDefault(); openingTrash.current = false; } }}>
                      <DropdownMenuItem asChild>
                        <Link to={"/app/tasks/" + encodeURIComponent(task.id)} search={detailSearch}>
                          <ArrowUpRight />
                          查看详情
                        </Link>
                      </DropdownMenuItem>
                      <DropdownMenuItem disabled={!canTrash(task)} onSelect={() => { openingTrash.current = true; moveToTrash.reset(); setTrashTarget(task); }}>
                        <Trash2 />{task.reviewRequired ? "核对完成后可移入回收站" : canTrash(task) ? "移入回收站" : "任务结束后可移入回收站"}
                      </DropdownMenuItem>
                      <DropdownMenuItem asChild>
                        <Link
                          to={task.kind === "image" ? "/app/create/image" : "/app/create"}
                          search={{ fromTask: task.id }}
                        >
                          <SlidersHorizontal />
                          重新配置
                        </Link>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </article>
            ))}
          </div>
          <div className="task-pagination">
            <p className="text-xs text-muted-foreground">
              共 {tasks.data.total} 个任务 · 第 {tasks.isPlaceholderData ? tasks.data.page : page} / {pages} 页
              {keyword && !tasks.isPlaceholderData ? " · 搜索“" + keyword + "”" : ""}
            </p>
            <div className="flex gap-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={page <= 1 || tasks.isPlaceholderData}
                onClick={() => setPage((value) => value - 1)}
              >
                上一页
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={page >= pages || tasks.isPlaceholderData}
                onClick={() => setPage((value) => value + 1)}
              >
                下一页
              </Button>
            </div>
          </div>
        </>
      )}
        </div>
      </section>
      {tasks.isError && tasks.data && (
        <Alert variant="destructive" className="shrink-0">
          <AlertTitle>任务更新失败</AlertTitle>
          <AlertDescription>{errorMessage(tasks.error, "任务列表暂时无法更新")} 仍显示上次获取的结果，可点击刷新重试。</AlertDescription>
        </Alert>
      )}
      <Dialog open={!!trashTarget} onOpenChange={(open) => { if (!open && !moveToTrash.isPending) setTrashTarget(null); }}>
        <DialogContent><DialogHeader><DialogTitle>将任务移入回收站？</DialogTitle><DialogDescription>“{trashTarget?.title || trashTarget?.id}”将从任务列表隐藏，可在到期前从资产页的回收站恢复。</DialogDescription></DialogHeader>
          <p className="task-trash-note">已保存到项目的资产不受影响。此操作不退款，财务流水保留。</p>
          {moveToTrash.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(moveToTrash.error, "任务移入失败")}</p>}
          <DialogFooter><Button variant="ghost" disabled={moveToTrash.isPending} onClick={() => setTrashTarget(null)}>取消</Button><Button disabled={moveToTrash.isPending} onClick={() => { if (trashTarget && !moveToTrash.isPending) moveToTrash.mutate(trashTarget); }}>{moveToTrash.isPending ? <Loader2 className="animate-spin" /> : <Trash2 />}移入回收站</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default TasksPage;
