import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Folder, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { refreshAssetQueries } from "@/lib/asset-invalidation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { ProjectSummary } from "./types";

export function ProjectListPanel({ items, selectedId, select, onTrashed }: {
  items: ProjectSummary[];
  selectedId: string;
  select: (id: string) => void;
  onTrashed: (id: string) => void;
}) {
  const client = useQueryClient();
  const [target, setTarget] = useState<ProjectSummary | null>(null);
  const opening = useRef(false);
  const move = useMutation({
    mutationFn: async (project: ProjectSummary) => {
      if (project.isDefault) throw new Error("默认项目不能移入回收站");
      const result = await api.post<{ project: ProjectSummary }>(`/client/projects/${encodeURIComponent(project.id)}/trash`);
      if (result.project?.id !== project.id || result.project.trashed !== true) throw new Error("未能确认项目已移入回收站，请刷新列表核对");
      return result;
    },
    onSuccess: async (_result, project) => {
      setTarget(null);
      onTrashed(project.id);
      toast.success("项目已移入回收站");
      await Promise.all([refreshAssetQueries(client, project.id), client.invalidateQueries({ queryKey: ["trash"] })]);
    },
  });
  return <section className="library-projects" aria-label="项目列表">
    <div className="library-projects-heading"><h2>项目</h2><span>{items.length} 个项目</span></div>
    <div className="library-project-list">{items.map((project) => <article key={project.id} className="library-project" data-selected={project.id === selectedId}>
      <button className="library-project-select" onClick={() => select(project.id)} aria-pressed={project.id === selectedId} aria-label={`打开项目 ${project.name}`}>
        <Folder aria-hidden="true" />
        <span><span className="library-project-name">{project.name}</span><span className="library-project-meta">{project.fileCount} 个文件 · {project.createdAt}</span></span>
      </button>
      {project.isDefault ? <Badge variant="secondary">默认项目</Badge> : <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`${project.name} 的项目操作`}><Ellipsis /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" onCloseAutoFocus={(event) => { if (opening.current) { event.preventDefault(); opening.current = false; } }}>
          <DropdownMenuItem onSelect={() => { opening.current = true; move.reset(); setTarget(project); }}><Trash2 />移入回收站</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>}
    </article>)}</div>
    <Dialog open={!!target} onOpenChange={(open) => { if (!open && !move.isPending) setTarget(null); }}>
      <DialogContent><DialogHeader><DialogTitle>将项目移入回收站？</DialogTitle><DialogDescription>“{target?.name}”及其资产、画布和所属任务将从正常列表隐藏，可在到期前恢复。有进行中或待核对任务时暂不能移入。</DialogDescription></DialogHeader>
        <p className="library-lifecycle-note">已另存到其他项目的资产不受影响。此操作不退款，财务流水保留。</p>
        {move.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(move.error, "项目移入失败")}</p>}
        <DialogFooter><Button variant="ghost" disabled={move.isPending} onClick={() => setTarget(null)}>取消</Button><Button disabled={move.isPending} onClick={() => { if (target && !move.isPending) move.mutate(target); }}>{move.isPending ? <Loader2 className="animate-spin" /> : <Trash2 />}移入回收站</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </section>;
}
