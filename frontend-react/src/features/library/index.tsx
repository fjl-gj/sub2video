import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ArrowDownToLine,
  ArrowLeft,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderPlus,
  Images,
  ImagePlus,
  Loader2,
  Music2,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { refreshAssetQueries } from "@/lib/asset-invalidation";
import { EmptyState, PageError, PageHeader } from "@/components/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { TaskMedia } from "@/features/tasks/task-media";
import { AssetImage, downloadAsset, useAssetBlob } from "./asset-media";
import { CreateFolder, FolderActions } from "./folder-actions";
import { ProjectListPanel } from "./project-list";
import type {
  AssetFile,
  DirectoryNodes,
  ProjectList,
  ProjectSummary,
  StorageUsage,
} from "./types";
import "./library.css";

function initialLocation() {
  const params = new URLSearchParams(window.location.search);
  return {
    project: params.get("project") ?? "",
    path: (params.get("folder") ?? "").split("/").filter(Boolean),
    keyword: params.get("keyword")?.trim() ?? "",
  };
}
function updateLocation(projectId: string, path: string[], keyword = "") {
  const next = new URL(window.location.href);
  if (projectId) next.searchParams.set("project", projectId);
  else next.searchParams.delete("project");
  if (path.length) next.searchParams.set("folder", path.join("/"));
  else next.searchParams.delete("folder");
  if (keyword) next.searchParams.set("keyword", keyword);
  else next.searchParams.delete("keyword");
  window.history.replaceState(window.history.state, "", next);
}
function FilePreview({
  file,
  close,
  projectId,
}: {
  file: AssetFile | null;
  close: () => void;
  projectId: string;
}) {
  const media = useAssetBlob(file?.url);
  return (
    <Dialog
      open={!!file}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="break-all pr-6">{file?.name}</DialogTitle>
          <DialogDescription>
            {file?.size} · {file?.time}
          </DialogDescription>
        </DialogHeader>
        <div className="library-preview-stage">
          {media.error ? (
            <p className="p-6 text-sm text-muted-foreground">
              文件暂时无法预览，请稍后重试。
            </p>
          ) : !media.url ? (
            <Loader2
              className="size-6 animate-spin text-muted-foreground"
              aria-label="正在读取文件"
            />
          ) : file?.type === "image" ? (
            <img
              src={media.url}
              alt={file.name}
              className="max-h-96 max-w-full object-contain"
            />
          ) : file?.type === "video" ? (
            <video
              src={media.url}
              controls
              playsInline
              className="max-h-96 w-full"
            />
          ) : (
            <audio src={media.url} controls className="w-full min-w-0 max-w-full" />
          )}
        </div>
        {file && (file.type === "image" || file.sourceTask) && <DialogFooter>
          {file.sourceTask && <Button variant="ghost" asChild><Link to={"/app/tasks/" + encodeURIComponent(file.sourceTask)}>来源任务</Link></Button>}
          {file.type === "image" && <>
            <Button variant="outline" asChild><Link to="/app/create/image" search={{ project: projectId, fromAsset: file.id, assetAction: "canvas" }}><ImagePlus />添加到画布</Link></Button>
            {referenceImage(file.name) && <Button asChild><Link to="/app/create/image" search={{ project: projectId, fromAsset: file.id, assetAction: "reference" }}><Images />用作参考</Link></Button>}
          </>}
        </DialogFooter>}
      </DialogContent>
    </Dialog>
  );
}

function referenceImage(name: string) {
  return /\.(jpe?g|png|webp)$/i.test(name.trim()) || !/\.[a-z0-9]{1,8}$/i.test(name.trim());
}

export function AssetsPage() {
  const client = useQueryClient();
  const [location, setLocation] = useState(initialLocation);
  const [search, setSearch] = useState(() => initialLocation().keyword);
  const [keyword, setKeyword] = useState(() => initialLocation().keyword);
  const [type, setType] = useState("all");
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [preview, setPreview] = useState<AssetFile | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AssetFile | null>(null);
  const [downloadingId, setDownloadingId] = useState("");
  const uploadInput = useRef<HTMLInputElement>(null);
  const openingDeleteDialog = useRef(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setKeyword(search.trim());
      const next = new URL(window.location.href);
      if (search.trim()) next.searchParams.set("keyword", search.trim());
      else next.searchParams.delete("keyword");
      window.history.replaceState(window.history.state, "", next);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const projects = useQuery({
    queryKey: ["projects"],
    queryFn: () => api.get<ProjectList>("/client/projects", { trashed: false }),
  });
  const storage = useQuery({
    queryKey: ["storage"],
    queryFn: () => api.get<StorageUsage>("/client/storage/usage"),
  });
  const projectId = projects.data?.items.some(
    (project) => project.id === location.project,
  )
    ? location.project
    : projects.data?.currentProjectId || projects.data?.items[0]?.id || "";
  const project = projects.data?.items.find((item) => item.id === projectId);
  const path = location.path;
  const nodes = useQuery({
    queryKey: ["project-nodes", projectId, path.join("/")],
    queryFn: () =>
      api.get<DirectoryNodes>(
        "/client/projects/" + encodeURIComponent(projectId) + "/nodes",
        { path: path.join("/") },
      ),
    enabled: !!projectId && !keyword,
  });
  const found = useQuery({
    queryKey: ["project-search", projectId, keyword, type],
    queryFn: () =>
      api.get<{ items: AssetFile[]; projectId: string }>(
        "/client/projects/" + encodeURIComponent(projectId) + "/assets",
        { keyword, type: type === "all" ? undefined : type },
      ),
    enabled: !!projectId && !!keyword,
  });
  function navigate(nextPath: string[], nextProject = projectId) {
    setLocation({ project: nextProject, path: nextPath, keyword: "" });
    updateLocation(nextProject, nextPath);
    setSearch("");
    setKeyword("");
  }
  async function invalidate(target: string) {
    await refreshAssetQueries(client, target);
  }
  const createProject = useMutation({
    mutationFn: () =>
      api.post<{ project: ProjectSummary }>("/client/projects", {
        name: projectName.trim(),
      }),
    onSuccess: async (result) => {
      client.setQueryData<ProjectList>(["projects"], (old) => ({
        items: [
          ...(old?.items ?? []).filter((item) => item.id !== result.project.id),
          result.project,
        ],
        currentProjectId: result.project.id,
      }));
      navigate([], result.project.id);
      setNewProjectOpen(false);
      setProjectName("");
      toast.success("项目已创建");
      await invalidate(result.project.id);
    },
  });
  const upload = useMutation({
    mutationFn: async ({
      file,
      destination,
      target,
    }: {
      file: File;
      destination: string[];
      target: string;
    }) => {
      if (!target) throw new Error("请先选择项目");
      if (!file.size || file.size > 12 * 1024 * 1024)
        throw new Error("请选择 12MB 以内的文件");
      const form = new FormData();
      form.append("file", file);
      return api.upload<{ item: AssetFile; path: string[] }>(
        "/client/projects/" +
          encodeURIComponent(target) +
          "/uploads?" +
          new URLSearchParams({ path: destination.join("/") }),
        form,
      );
    },
    onSuccess: async (result, variables) => {
      navigate(result.path, variables.target);
      toast.success("素材已上传");
      await invalidate(variables.target);
    },
    onError: (error) => toast.error(errorMessage(error, "上传失败，请重试")),
  });
  const deleteFile = useMutation({
    mutationFn: ({ fileId, target }: { fileId: string; target: string }) =>
      api.delete(
        "/client/projects/" +
          encodeURIComponent(target) +
          "/files/" +
          encodeURIComponent(fileId),
      ),
    onSuccess: async (_result, variables) => {
      setDeleteTarget(null);
      toast.success("文件已删除");
      await invalidate(variables.target);
    },
  });
  function selectUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file)
      upload.mutate({
        file,
        destination: path.length ? path : ["资产", "素材"],
        target: projectId,
      });
  }
  function submitProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (projectName.trim() && !createProject.isPending) createProject.mutate();
  }
  async function download(file: AssetFile) {
    if (!file.url || downloadingId) return;
    setDownloadingId(file.id);
    try {
      await downloadAsset(file.url, file.name);
    } catch (error) {
      toast.error(errorMessage(error, "文件下载失败"));
    } finally {
      setDownloadingId("");
    }
  }
  const folders = keyword
    ? []
    : [...(nodes.data?.folders ?? [])].sort((a, b) =>
        a.name.localeCompare(b.name, "zh-CN"),
      );
  const files =
    (keyword ? found.data?.items : nodes.data?.items)?.filter(
      (file) => type === "all" || file.type === type,
    ) ?? [];
  const content = keyword ? found : nodes;

  return (
    <div className="library-page">
      <PageHeader
        title="资产"
        actions={
          <>
            <Button variant="ghost" asChild><Link to="/app/trash"><Trash2 />回收站</Link></Button>
            <Button
              variant="ghost"
              onClick={() => {
                createProject.reset();
                setNewProjectOpen(true);
              }}
            >
              <FolderPlus />
              新建项目
            </Button>
            <CreateFolder
              projectId={projectId}
              parentPath={path}
              onCreated={(next) => navigate(next)}
            />
            <Button
              disabled={!projectId || upload.isPending}
              onClick={() => uploadInput.current?.click()}
            >
              {upload.isPending ? (
                <Loader2 className="animate-spin" />
              ) : (
                <Upload />
              )}
              上传素材
            </Button>
          </>
        }
      />
      {!!projects.data?.items.length && !projects.isError && <ProjectListPanel items={projects.data.items} selectedId={projectId} select={(id) => navigate([], id)} onTrashed={(id) => { if (id === projectId) navigate([], projects.data?.items.find((item) => item.isDefault)?.id || ""); }} />}
      <input
        ref={uploadInput}
        type="file"
        className="hidden"
        aria-label="选择上传素材"
        accept=".jpg,.jpeg,.png,.webp,.gif,.mp4,.mp3,.wav"
        onChange={selectUpload}
      />
      <div className="library-toolbar">
        <Select
          value={projectId}
          onValueChange={(value) => navigate([], value)}
          disabled={projects.isPending || !projects.data?.items.length}
        >
          <SelectTrigger className="w-48 max-w-full" aria-label="选择项目">
            <SelectValue
              placeholder={projects.isPending ? "读取项目中…" : "选择项目"}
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
        <div className="library-toolbar-search">
          <Search aria-hidden="true" />
          <Input
            className="pl-9"
            aria-label="搜索当前项目全部文件"
            placeholder="搜索整个项目的文件"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <Select value={type} onValueChange={setType}>
          <SelectTrigger className="w-32" aria-label="文件类型">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部类型</SelectItem>
            <SelectItem value="image">图片</SelectItem>
            <SelectItem value="video">视频</SelectItem>
            <SelectItem value="audio">音频</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {projects.isError ? (
        <PageError
          error={projects.error}
          retry={() => void projects.refetch()}
        />
      ) : projects.isPending ? (
        <div className="library-grid">
          {[1, 2, 3, 4].map((item) => (
            <Skeleton key={item} className="aspect-square" />
          ))}
        </div>
      ) : !projectId ? (
        <div className="library-empty">
          <EmptyState
            variant="plain"
            icon={Folder}
            title="暂无项目"
            action={
              <Button onClick={() => setNewProjectOpen(true)}>
                <FolderPlus />
                新建项目
              </Button>
            }
          />
        </div>
      ) : (
        <>
          <div className="library-location">
            {keyword ? (
              <div className="flex items-center gap-2">
                <span>
                  “{keyword}”的搜索结果 · {files.length} 个文件
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="退出项目搜索"
                  onClick={() => {
                    setSearch("");
                    setKeyword("");
                  }}
                >
                  <X />
                </Button>
              </div>
            ) : (
              <nav aria-label="资产目录" className="library-breadcrumbs">
                {path.length > 0 && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="返回上一级目录"
                    onClick={() => navigate(path.slice(0, -1))}
                  >
                    <ArrowLeft />
                  </Button>
                )}
                <button className="font-medium" onClick={() => navigate([])}>
                  {project?.name || "项目"}
                </button>
                {path.map((segment, index) => (
                  <span className="flex items-center gap-1" key={index}>
                    <ChevronRight
                      className="size-3 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <button
                      className="text-muted-foreground"
                      onClick={() => navigate(path.slice(0, index + 1))}
                    >
                      {segment}
                    </button>
                  </span>
                ))}
              </nav>
            )}
            <p className="text-xs text-muted-foreground">
              {storage.data
                ? storage.data.fileCount +
                  " 个文件 · " +
                  storage.data.usedGb.toFixed(2) +
                  " / " +
                  storage.data.quotaGb +
                  " GB"
                : "单次上传不超过 12MB"}
            </p>
          </div>
          {content.isError ? (
            <PageError
              error={content.error}
              retry={() => void content.refetch()}
            />
          ) : content.isPending ? (
            <div className="library-grid">
              {[1, 2, 3, 4].map((item) => (
                <Skeleton key={item} className="aspect-square" />
              ))}
            </div>
          ) : !folders.length && !files.length ? (
            <div className="library-empty">
              <EmptyState
                variant="plain"
                icon={Images}
                title={
                  keyword || type !== "all"
                    ? "没有找到匹配的素材"
                    : "这个文件夹还空着"
                }
                action={
                  !keyword && type === "all" ? (
                    <Button
                      variant="outline"
                      onClick={() => uploadInput.current?.click()}
                      disabled={upload.isPending}
                    >
                      <Upload />
                      上传素材
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <>
              {!!folders.length && (
                <div className="library-folders">
                  {folders.map((folder) => (
                    <div className="library-folder" key={folder.name}>
                      <button
                        className="library-folder-main"
                        onClick={() => navigate([...path, folder.name])}
                        aria-label={"打开文件夹 " + folder.name}
                      >
                        <Folder aria-hidden="true" />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">
                            {folder.name}
                          </span>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            {folder.itemCount} 个文件
                          </span>
                        </span>
                      </button>
                      <FolderActions
                        projectId={projectId}
                        folderPath={[...path, folder.name]}
                        folder={folder}
                      />
                    </div>
                  ))}
                </div>
              )}
              {!!files.length && (
                <div className="library-grid">
                  {files.map((file) => (
                    <article className="library-file" key={file.id}>
                      <button
                        className="library-file-preview"
                        aria-label={"预览 " + file.name}
                        onClick={() => setPreview(file)}
                      >
                        {file.type === "image" ? (
                          <AssetImage path={file.url} name={file.name} />
                        ) : file.type === "video" ? (
                          <TaskMedia url={file.url} title={file.name} />
                        ) : (
                          <span className="task-media-empty">
                            <Music2 className="size-7" />
                            <span>音频素材</span>
                          </span>
                        )}
                        <Badge
                          className="library-file-type"
                          variant="secondary"
                        >
                          {file.type === "image"
                            ? "图片"
                            : file.type === "video"
                              ? "视频"
                              : "音频"}
                        </Badge>
                      </button>
                      <div className="library-file-info">
                        <div>
                          <p className="library-file-name" title={file.name}>
                            {file.name}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {file.size} · {file.time}
                          </p>
                          {keyword && file.folderPath && (
                            <button
                              className="library-file-path"
                              title="打开所在目录"
                              onClick={() => navigate(file.folderPath!)}
                            >
                              {file.folderPath.join(" / ")}
                            </button>
                          )}
                        </div>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={file.name + " 的操作"}
                            >
                              <Ellipsis />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent
                            align="end"
                            onCloseAutoFocus={(event) => {
                              if (openingDeleteDialog.current) {
                                event.preventDefault();
                                openingDeleteDialog.current = false;
                              }
                            }}
                          >
                            {file.type === "image" && <DropdownMenuItem asChild>
                              <Link to="/app/create/image" search={{ project: projectId, fromAsset: file.id, assetAction: "canvas" }}><ImagePlus />添加到画布</Link>
                            </DropdownMenuItem>}
                            {file.type === "image" && referenceImage(file.name) && <DropdownMenuItem asChild><Link to="/app/create/image" search={{ project: projectId, fromAsset: file.id, assetAction: "reference" }}><Images />用作参考</Link></DropdownMenuItem>}
                            {file.sourceTask && <DropdownMenuItem asChild><Link to={"/app/tasks/" + encodeURIComponent(file.sourceTask)}>来源任务</Link></DropdownMenuItem>}
                            <DropdownMenuItem
                              disabled={!file.url || !!downloadingId}
                              onSelect={() => void download(file)}
                            >
                              <ArrowDownToLine />
                              下载文件
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="text-destructive focus:text-destructive"
                              onSelect={() => {
                                openingDeleteDialog.current = true;
                                deleteFile.reset();
                                setDeleteTarget(file);
                              }}
                            >
                              <Trash2 />
                              删除文件
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
      <Dialog
        open={newProjectOpen}
        onOpenChange={(open) => {
          if (!createProject.isPending) setNewProjectOpen(open);
        }}
      >
        <DialogContent aria-describedby={undefined}>
          <form onSubmit={submitProject}>
            <DialogHeader>
              <DialogTitle>新建项目</DialogTitle>
            </DialogHeader>
            <div className="my-6 space-y-2">
              <Label htmlFor="project-name">项目名称</Label>
              <Input
                id="project-name"
                placeholder="例如：城市短片"
                value={projectName}
                onChange={(event) => setProjectName(event.target.value)}
                maxLength={80}
                required
                autoFocus
                disabled={createProject.isPending}
              />
              {createProject.isError && (
                <p className="text-sm text-destructive" role="alert">
                  {errorMessage(createProject.error, "项目创建失败")}
                </p>
              )}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={createProject.isPending}
                onClick={() => setNewProjectOpen(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={!projectName.trim() || createProject.isPending}
              >
                {createProject.isPending && (
                  <Loader2 className="animate-spin" />
                )}
                创建项目
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!deleteTarget}
        onOpenChange={(open) => {
          if (!open && !deleteFile.isPending) setDeleteTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除这个文件？</DialogTitle>
            <DialogDescription className="break-all">
              “{deleteTarget?.name}”将从当前项目移除，此操作无法撤销。
            </DialogDescription>
          </DialogHeader>
          {deleteFile.isError && (
            <p className="text-sm text-destructive" role="alert">
              {errorMessage(deleteFile.error, "文件删除失败")}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={deleteFile.isPending}
              onClick={() => setDeleteTarget(null)}
            >
              保留文件
            </Button>
            <Button
              variant="destructive"
              disabled={deleteFile.isPending}
              onClick={() => {
                if (deleteTarget)
                  deleteFile.mutate({
                    fileId: deleteTarget.id,
                    target: projectId,
                  });
              }}
            >
              {deleteFile.isPending && <Loader2 className="animate-spin" />}
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <FilePreview file={preview} projectId={projectId} close={() => setPreview(null)} />
    </div>
  );
}

export default AssetsPage;
