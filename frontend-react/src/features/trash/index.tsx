import { useEffect, useState, type FormEvent } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Folder, ImageIcon, Loader2, RotateCcw, Settings2, Trash2, Video } from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { refreshAssetQueries } from "@/lib/asset-invalidation";
import { EmptyState, PageError, PageHeader } from "@/components/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import type { TrashEntry, TrashKind, TrashList, TrashSettings } from "./types";
import "./trash.css";

const PAGE_SIZE = 20;
function dateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "待核对" : date.toLocaleString("zh-CN", { hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}
function entryPath(item: TrashEntry) {
  return `/client/${item.kind === "project" ? "projects" : "tasks"}/${encodeURIComponent(item.id)}`;
}

export function TrashPage() {
  const client = useQueryClient();
  const [kind, setKind] = useState<TrashKind>("all");
  const [page, setPage] = useState(1);
  const [target, setTarget] = useState<TrashEntry | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [retention, setRetention] = useState("30");
  const list = useQuery({ queryKey: ["trash", kind, page], placeholderData: keepPreviousData, queryFn: () => api.get<TrashList>("/client/trash", { kind, page, pageSize: PAGE_SIZE }) });
  const settings = useQuery({ queryKey: ["trash-settings"], queryFn: () => api.get<TrashSettings>("/client/trash/settings") });
  async function invalidate() {
    if (page > 1 && list.data?.items.length === 1) setPage(page - 1);
    await Promise.all([refreshAssetQueries(client), client.invalidateQueries({ queryKey: ["trash"] })]);
  }
  const restore = useMutation({
    mutationFn: async (item: TrashEntry) => {
      if (item.kind === "project") {
        const result = await api.post<{ project: { id: string; trashed: boolean } }>(entryPath(item) + "/restore");
        if (result.project?.id !== item.id || result.project.trashed !== false) throw new Error("未能确认已恢复，请刷新回收站核对");
      } else {
        const result = await api.post<{ ok: boolean }>(entryPath(item) + "/restore");
        if (result.ok !== true) throw new Error("未能确认已恢复，请刷新回收站核对");
      }
    },
    onSuccess: async () => { toast.success("已恢复"); await invalidate(); },
    onError: (error) => toast.error(errorMessage(error, "恢复失败")),
  });
  const remove = useMutation({
    mutationFn: async (item: TrashEntry) => {
      const result = await api.delete<{ ok: boolean }>(entryPath(item) + "?permanent=true");
      if (result.ok !== true) throw new Error("未能确认已永久删除，请刷新回收站核对");
    },
    onSuccess: async () => { setTarget(null); setConfirmed(false); toast.success("已永久删除"); await invalidate(); },
  });
  const saveSettings = useMutation({
    mutationFn: async (days: number) => {
      if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error("请输入 1–365 之间的整数天数");
      const result = await api.patch<TrashSettings>("/client/trash/settings", { retentionDays: days });
      if (result.retentionDays !== days) throw new Error("未能确认保留时间已保存，请刷新核对");
      return result;
    },
    onSuccess: (result) => { client.setQueryData(["trash-settings"], result); setSettingsOpen(false); toast.success("保留时间已保存"); },
  });
  function submitSettings(event: FormEvent) {
    event.preventDefault();
    if (!saveSettings.isPending && retention.trim()) saveSettings.mutate(Number(retention));
  }
  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / PAGE_SIZE));
  useEffect(() => { if (list.isSuccess && !list.isPlaceholderData && page > pages) setPage(pages); }, [list.isSuccess, list.isPlaceholderData, page, pages]);
  const busy = restore.isPending || remove.isPending;
  return <div className="trash-page">
    <PageHeader title="回收站" description="项目和任务可在到期前恢复，到期后自动永久删除。删除不退款，财务流水保留。" actions={<>
      <Button variant="ghost" asChild><Link to="/app/assets"><ArrowLeft />返回资产</Link></Button>
      <Button variant="outline" disabled={!settings.data || settings.isError} onClick={() => { saveSettings.reset(); setRetention(String(settings.data?.retentionDays ?? 30)); setSettingsOpen(true); }}><Settings2 />保留时间</Button>
    </>} />
    <div className="trash-toolbar">
      <div className="trash-filters" aria-label="回收站内容类型">{([["all", "全部"], ["project", "项目"], ["task", "任务"]] as const).map(([value, label]) => <Button key={value} variant="filter" aria-pressed={kind === value} onClick={() => { setKind(value); setPage(1); }}>{label}</Button>)}</div>
      {settings.data && !settings.isError && <p>新移入内容保留 {settings.data.retentionDays} 天</p>}
    </div>
    {settings.isError && <PageError error={settings.error} retry={() => void settings.refetch()} />}
    <section className="trash-content" aria-label="回收站列表" aria-busy={list.isFetching}>
      {list.isPending ? <div className="space-y-3">{[1, 2, 3].map((id) => <Skeleton className="h-20 w-full" key={id} />)}</div> : list.isError ? <PageError error={list.error} retry={() => void list.refetch()} /> : !list.data.items.length ? <EmptyState variant="plain" icon={Trash2} title="回收站为空" description="移入回收站的项目和任务会显示在这里。" /> : <div inert={list.isPlaceholderData}>
        {list.isPlaceholderData && <span role="status" className="sr-only">正在读取回收站</span>}
        <div className="trash-entries">{list.data.items.map((item) => {
          const Icon = item.kind === "project" ? Folder : item.taskKind === "image" ? ImageIcon : Video;
          return <article className="trash-entry" key={item.kind + item.id}>
            <div className="trash-entry-icon"><Icon aria-hidden="true" /></div>
            <div className="trash-entry-info"><div className="trash-entry-name"><h2>{item.name || item.id}</h2><Badge variant="secondary">{item.kind === "project" ? "项目" : "任务"}</Badge></div>
              <p>移入时间：{dateTime(item.trashedAt)}</p><p className="trash-expiry">永久删除时间：{dateTime(item.expiresAt)}</p>
            </div>
            <div className="trash-entry-actions"><Button variant="outline" size="sm" disabled={busy || list.isPlaceholderData} aria-label={`恢复 ${item.name || item.id}`} onClick={() => { if (!busy) restore.mutate(item); }}>{restore.isPending && restore.variables.id === item.id && restore.variables.kind === item.kind ? <Loader2 className="animate-spin" /> : <RotateCcw />}恢复</Button>
              <Button variant="ghost" size="sm" disabled={busy || list.isPlaceholderData} aria-label={`永久删除 ${item.name || item.id}`} onClick={() => { remove.reset(); setConfirmed(false); setTarget(item); }}><Trash2 />永久删除</Button>
            </div>
          </article>;
        })}</div>
        <div className="trash-pagination"><p>共 {list.data.total} 项 · 第 {list.isPlaceholderData ? list.data.page : page} / {pages} 页</p><div className="flex gap-2"><Button variant="ghost" size="sm" disabled={page <= 1 || list.isFetching} onClick={() => setPage((value) => value - 1)}>上一页</Button><Button variant="ghost" size="sm" disabled={page >= pages || list.isFetching} onClick={() => setPage((value) => value + 1)}>下一页</Button></div></div>
      </div>}
    </section>
    <Dialog open={!!target} onOpenChange={(open) => { if (!open && !remove.isPending) { setTarget(null); setConfirmed(false); } }}>
      <DialogContent><DialogHeader><DialogTitle>永久删除{target?.kind === "project" ? "项目" : "任务"}？</DialogTitle><DialogDescription>“{target?.name}”将无法恢复。{target?.kind === "project" ? "项目内资产、画布和所属任务的创作内容会一并删除；另存到其他项目的资产不受影响。" : "任务的创作内容将被删除，已保存到项目的资产不受影响。"}删除不退款，财务流水保留。</DialogDescription></DialogHeader>
        <label className="trash-confirm"><Checkbox checked={confirmed} onCheckedChange={(value) => setConfirmed(value === true)} disabled={remove.isPending} /><span>我已了解此操作无法撤销</span></label>
        {remove.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(remove.error, "永久删除失败")}</p>}
        <DialogFooter><Button variant="ghost" disabled={remove.isPending} onClick={() => setTarget(null)}>取消</Button><Button variant="destructive" disabled={!confirmed || remove.isPending} onClick={() => { if (target && confirmed && !remove.isPending) remove.mutate(target); }}>{remove.isPending && <Loader2 className="animate-spin" />}永久删除</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={settingsOpen} onOpenChange={(open) => { if (!saveSettings.isPending) setSettingsOpen(open); }}>
      <DialogContent><form onSubmit={submitSettings}><DialogHeader><DialogTitle>回收站保留时间</DialogTitle><DialogDescription>仅影响以后移入回收站的内容。已有内容仍按列表中的固定截止时间删除。</DialogDescription></DialogHeader>
        <div className="trash-settings-field"><Label htmlFor="trash-retention">保留天数</Label><Input id="trash-retention" type="number" min={1} max={365} step={1} value={retention} onChange={(event) => setRetention(event.target.value)} required disabled={saveSettings.isPending} /><p>1–365 天；到期后自动永久删除。</p></div>
        {saveSettings.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(saveSettings.error, "保留时间保存失败")}</p>}
        <DialogFooter><Button variant="ghost" type="button" disabled={saveSettings.isPending} onClick={() => setSettingsOpen(false)}>取消</Button><Button type="submit" disabled={saveSettings.isPending || !retention.trim() || !Number.isInteger(Number(retention)) || Number(retention) < 1 || Number(retention) > 365}>{saveSettings.isPending && <Loader2 className="animate-spin" />}保存设置</Button></DialogFooter>
      </form></DialogContent>
    </Dialog>
  </div>;
}
export default TrashPage;
