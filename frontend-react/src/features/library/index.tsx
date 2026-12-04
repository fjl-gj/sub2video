import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ChevronRight,
  Folder,
  FolderPlus,
  Images,
  Loader2,
  Search,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { refreshAssetQueries } from "@/lib/asset-invalidation";
import { EmptyState, PageError, PageHeader } from "@/components/page-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { downloadAsset } from "./asset-media";
import { FileGrid } from "./file-grid";
import { FilePreviewDialog } from "./file-preview-dialog";
import { CreateFolder, FolderActions } from "./folder-actions";
import { DeleteFileDialog, NewProjectDialog } from "./library-dialogs";
import { ProjectListPanel } from "./project-list";
import { useBatchUpload } from "./use-batch-upload";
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

  async function invalidate(target: string) {
    await refreshAssetQueries(client, target);
  }

  const { uploading, uploadInput, selectUpload, markViewChanged } =
    useBatchUpload({
      projectId,
      path,
      invalidate,
      navigate: (nextPath, nextProject = projectId) =>
        navigate(nextPath, nextProject),
    });

  function navigate(nextPath: string[], nextProject = projectId) {
    markViewChanged();
    setLocation({ project: nextProject, path: nextPath, keyword: "" });
    updateLocation(nextProject, nextPath);
    setSearch("");
    setKeyword("");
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
              disabled={!projectId || uploading}
              onClick={() => uploadInput.current?.click()}
            >
              {uploading ? (
                <Loader2 className="animate-spin" />
              ) : (
                <Upload />
              )}
              上传素材
            </Button>
          </>
        }
      />
      {!!projects.data?.items.length && !projects.isError && (
        <ProjectListPanel
          items={projects.data.items}
          selectedId={projectId}
          select={(id) => navigate([], id)}
          onTrashed={(id) => {
            if (id === projectId)
              navigate(
                [],
                projects.data?.items.find((item) => item.isDefault)?.id || "",
              );
          }}
        />
      )}
      <input
        ref={uploadInput}
        type="file"
        multiple
        disabled={uploading || !projectId}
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
            onChange={(event) => {
              markViewChanged();
              setSearch(event.target.value);
            }}
          />
        </div>
        <Select
          value={type}
          onValueChange={(value) => {
            markViewChanged();
            setType(value);
          }}
        >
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
                      disabled={uploading}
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
                <FileGrid
                  files={files}
                  projectId={projectId}
                  keyword={keyword}
                  downloadingId={downloadingId}
                  onPreview={setPreview}
                  onOpenFolder={(folderPath) => navigate(folderPath)}
                  onDownload={(file) => void download(file)}
                  onRequestDelete={(file) => {
                    deleteFile.reset();
                    setDeleteTarget(file);
                  }}
                />
              )}
            </>
          )}
        </>
      )}
      <NewProjectDialog
        open={newProjectOpen}
        onOpenChange={setNewProjectOpen}
        projectName={projectName}
        onProjectNameChange={setProjectName}
        onSubmit={submitProject}
        isPending={createProject.isPending}
        isError={createProject.isError}
        error={createProject.error}
      />
      <DeleteFileDialog
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={(file) =>
          deleteFile.mutate({ fileId: file.id, target: projectId })
        }
        isPending={deleteFile.isPending}
        isError={deleteFile.isError}
        error={deleteFile.error}
      />
      <FilePreviewDialog
        file={preview}
        projectId={projectId}
        close={() => setPreview(null)}
      />
    </div>
  );
}

export default AssetsPage;
