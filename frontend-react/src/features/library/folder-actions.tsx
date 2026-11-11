import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Ellipsis,
  FolderInput,
  FolderPlus,
  Loader2,
  Pencil,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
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
import { PageError } from "@/components/page-shell";
import type { FolderNode } from "./types";

type TreeFolder = { isSystem: boolean; folders: Record<string, TreeFolder> };
type ProjectTree = { folders: Record<string, TreeFolder> };
type FolderResult = { path: string[]; folder?: FolderNode };
type Operation = {
  kind: "rename" | "move" | "delete";
  path: string[];
  name: string;
  destination: string[];
};

function flatten(
  folders: Record<string, TreeFolder>,
  prefix: string[] = [],
): string[][] {
  return Object.entries(folders).flatMap(([name, folder]) => {
    const path = [...prefix, name];
    return [path, ...flatten(folder.folders ?? {}, path)];
  });
}
function invalidateLibrary(
  client: ReturnType<typeof useQueryClient>,
  projectId: string,
) {
  return Promise.all([
    client.invalidateQueries({ queryKey: ["project-nodes", projectId] }),
    client.invalidateQueries({ queryKey: ["project-search", projectId] }),
    client.invalidateQueries({ queryKey: ["project-tree", projectId] }),
    client.invalidateQueries({ queryKey: ["projects"] }),
  ]);
}

export function CreateFolder({
  projectId,
  parentPath,
  onCreated,
}: {
  projectId: string;
  parentPath: string[];
  onCreated: (path: string[]) => void;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const destination = parentPath.length ? parentPath : ["资产", "素材"];
  const create = useMutation({
    mutationFn: ({
      parent,
      name: folderName,
    }: {
      parent: string[];
      name: string;
    }) =>
      api.post<FolderResult>(
        "/client/projects/" + encodeURIComponent(projectId) + "/folders",
        { parentPath: parent, name: folderName },
      ),
    onSuccess: async (result) => {
      setOpen(false);
      setName("");
      toast.success("文件夹已创建");
      await invalidateLibrary(client, projectId);
      onCreated(result.path);
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (name.trim() && !create.isPending)
      create.mutate({ parent: destination, name: name.trim() });
  }
  return (
    <>
      <Button
        variant="ghost"
        disabled={!projectId}
        onClick={() => {
          create.reset();
          setName("");
          setOpen(true);
        }}
      >
        <FolderPlus />
        新建文件夹
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!create.isPending) setOpen(value);
        }}
      >
        <DialogContent>
          <form onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>新建文件夹</DialogTitle>
              <DialogDescription>
                创建位置：{destination.join(" / ")}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2 py-6">
              <Label htmlFor="new-folder-name">文件夹名称</Label>
              <Input
                id="new-folder-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={80}
                required
                autoFocus
                placeholder="输入文件夹名称"
                disabled={create.isPending}
              />
              {create.isError && (
                <p role="alert" className="text-sm text-destructive">
                  {errorMessage(create.error, "创建失败，请重试")}
                </p>
              )}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={create.isPending}
                onClick={() => setOpen(false)}
              >
                取消
              </Button>
              <Button type="submit" disabled={!name.trim() || create.isPending}>
                {create.isPending && <Loader2 className="animate-spin" />}
                创建文件夹
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function FolderActions({
  projectId,
  folderPath,
  folder,
}: {
  projectId: string;
  folderPath: string[];
  folder: FolderNode;
}) {
  const client = useQueryClient();
  const [kind, setKind] = useState<Operation["kind"] | null>(null);
  const [name, setName] = useState(folder.name);
  const [destination, setDestination] = useState("");
  const openingDialog = useRef(false);
  const tree = useQuery({
    queryKey: ["project-tree", projectId],
    queryFn: () =>
      api.get<ProjectTree>(
        "/client/projects/" + encodeURIComponent(projectId) + "/tree",
      ),
    enabled: kind === "move",
  });
  const targets = tree.data
    ? flatten(tree.data.folders).filter(
        (path) =>
          !folderPath.every((segment, i) => path[i] === segment) &&
          path.join("/") !== folderPath.slice(0, -1).join("/"),
      )
    : [];
  const mutation = useMutation({
    mutationFn: (operation: Operation) => {
      const base =
        "/client/projects/" + encodeURIComponent(projectId) + "/folders";
      if (operation.kind === "rename")
        return api.patch<FolderResult>(base, {
          path: operation.path,
          name: operation.name,
        });
      if (operation.kind === "move")
        return api.post<FolderResult>(base + "/move", {
          path: operation.path,
          destinationPath: operation.destination,
        });
      return api.post<FolderResult>(base + "/delete", { path: operation.path });
    },
    onSuccess: async (_result, operation) => {
      setKind(null);
      toast.success(
        operation.kind === "rename"
          ? "文件夹已重命名"
          : operation.kind === "move"
            ? "文件夹已移动"
            : "空文件夹已删除",
      );
      await invalidateLibrary(client, projectId);
    },
  });
  function open(action: Operation["kind"]) {
    openingDialog.current = true;
    mutation.reset();
    setName(folder.name);
    setDestination("");
    setKind(action);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !kind ||
      mutation.isPending ||
      (kind === "rename" && !name.trim()) ||
      (kind === "move" && !destination)
    )
      return;
    mutation.mutate({
      kind,
      path: folderPath,
      name: name.trim(),
      destination: destination.split("/").filter(Boolean),
    });
  }
  if (folder.isSystem || folderPath.join("/") === "视频/正片镜头")
    return <span className="text-xs text-muted-foreground">系统</span>;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={folder.name + " 文件夹操作"}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (openingDialog.current) {
              event.preventDefault();
              openingDialog.current = false;
            }
          }}
        >
          <DropdownMenuItem onSelect={() => open("rename")}>
            <Pencil />
            重命名文件夹
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => open("move")}>
            <FolderInput />
            移动文件夹
          </DropdownMenuItem>
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            onSelect={() => open("delete")}
          >
            <Trash2 />
            删除文件夹
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={!!kind}
        onOpenChange={(value) => {
          if (!value && !mutation.isPending) setKind(null);
        }}
      >
        <DialogContent>
          <form onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>
                {kind === "rename"
                  ? "重命名文件夹"
                  : kind === "move"
                    ? "移动文件夹"
                    : "删除空文件夹"}
              </DialogTitle>
              <DialogDescription>
                {kind === "delete"
                  ? "仅可删除空文件夹。文件和子目录不会被连带删除。"
                  : "当前目录：" + folderPath.join(" / ")}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 py-6">
              {kind === "rename" && (
                <>
                  <Label htmlFor="rename-folder">文件夹名称</Label>
                  <Input
                    id="rename-folder"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    maxLength={80}
                    required
                    disabled={mutation.isPending}
                  />
                </>
              )}
              {kind === "move" && (
                <>
                  <Label htmlFor="folder-destination">目标目录</Label>
                  {tree.isError ? (
                    <PageError
                      error={tree.error}
                      retry={() => void tree.refetch()}
                    />
                  ) : (
                    <Select
                      value={destination}
                      onValueChange={setDestination}
                      disabled={tree.isPending || mutation.isPending}
                    >
                      <SelectTrigger id="folder-destination">
                        <SelectValue
                          placeholder={
                            tree.isPending ? "读取目录中…" : "选择目标目录"
                          }
                        />
                      </SelectTrigger>
                      <SelectContent>
                        {targets.map((path) => (
                          <SelectItem
                            key={path.join("/")}
                            value={path.join("/")}
                          >
                            {path.join(" / ")}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </>
              )}
              {kind === "delete" && (
                <p className="break-all text-sm">{folder.name}</p>
              )}
              {mutation.isError && (
                <p role="alert" className="text-sm text-destructive">
                  {errorMessage(mutation.error, "操作失败，请重试")}
                </p>
              )}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={mutation.isPending}
                onClick={() => setKind(null)}
              >
                取消
              </Button>
              <Button
                type="submit"
                variant={kind === "delete" ? "destructive" : "default"}
                disabled={
                  mutation.isPending ||
                  (kind === "rename" && !name.trim()) ||
                  (kind === "move" && !destination)
                }
              >
                {mutation.isPending && <Loader2 className="animate-spin" />}
                {kind === "delete" ? "确认删除文件夹" : "确认"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
