import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ArrowUpRight,
  Clapperboard,
  Ellipsis,
  ImageIcon,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { EmptyState, PageError, PageHeader } from "@/components/page-shell";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { TaskMedia } from "./task-media";
import { TaskProgress, TaskStatus } from "./task-status";
import { TaskKindBadge, TaskKindFilters, useTaskKindFilter } from "./task-kind";
import type { TaskList } from "./types";
import "./tasks.css";

const PAGE_SIZE = 10;
const STATUSES = ["全部", "排队中", "生成中", "已完成", "失败"];

export function TasksPage() {
  const { kind, page, setKind, setPage } = useTaskKindFilter();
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
    queryKey: ["tasks", status, page, keyword, kind],
    placeholderData: keepPreviousData,
    queryFn: () =>
      api.get<TaskList>("/client/tasks", {
        status: status === "全部" ? undefined : status,
        kind: kind === "all" ? undefined : kind,
        page,
        pageSize: PAGE_SIZE,
        keyword: keyword || undefined,
      }),
    refetchInterval: (query) =>
      query.state.data?.items.some((task) =>
        ["排队中", "生成中"].includes(task.status),
      )
        ? 5000
        : false,
  });
  const items = tasks.data?.items ?? [];
  const pages = Math.max(1, Math.ceil((tasks.data?.total ?? 0) / PAGE_SIZE));
  const results = useRef<HTMLElement>(null);
  const selectionKey = JSON.stringify([kind, status, page, keyword]);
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
            <Link to={kind === "image" ? "/app/create/image" : "/app/create"}>
              <Plus />
              新建创作
            </Link>
          </Button>
        }
      />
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
            onClick={() => void tasks.refetch()}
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
      ) : tasks.isError ? (
        <PageError
          error={errorMessage(tasks.error, "任务列表暂时无法读取")}
          retry={() => void tasks.refetch()}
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
                <Link to={kind === "image" ? "/app/create/image" : "/app/create"}>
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
                  search={kind === "all" ? undefined : { kind }}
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
                      search={kind === "all" ? undefined : { kind }}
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
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem asChild>
                        <Link to={"/app/tasks/" + encodeURIComponent(task.id)} search={kind === "all" ? undefined : { kind }}>
                          <ArrowUpRight />
                          查看详情
                        </Link>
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
                disabled={page <= 1 || tasks.isFetching || tasks.isPlaceholderData}
                onClick={() => setPage((value) => value - 1)}
              >
                上一页
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={page >= pages || tasks.isFetching || tasks.isPlaceholderData}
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
    </div>
  );
}

export default TasksPage;
