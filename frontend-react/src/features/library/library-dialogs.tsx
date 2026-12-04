import type { FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { errorMessage } from "@/lib/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { AssetFile } from "./types";

export function NewProjectDialog({
  open,
  onOpenChange,
  projectName,
  onProjectNameChange,
  onSubmit,
  isPending,
  isError,
  error,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectName: string;
  onProjectNameChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  isPending: boolean;
  isError: boolean;
  error: unknown;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!isPending) onOpenChange(next); }}>
      <DialogContent aria-describedby={undefined}>
        <form onSubmit={onSubmit}>
          <DialogHeader>
            <DialogTitle>新建项目</DialogTitle>
          </DialogHeader>
          <div className="my-6 space-y-2">
            <Label htmlFor="project-name">项目名称</Label>
            <Input
              id="project-name"
              placeholder="例如：城市短片"
              value={projectName}
              onChange={(event) => onProjectNameChange(event.target.value)}
              maxLength={80}
              required
              autoFocus
              disabled={isPending}
            />
            {isError && (
              <p className="text-sm text-destructive" role="alert">
                {errorMessage(error, "项目创建失败")}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={isPending} onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={!projectName.trim() || isPending}>
              {isPending && <Loader2 className="animate-spin" />}
              创建项目
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteFileDialog({
  target,
  onClose,
  onConfirm,
  isPending,
  isError,
  error,
}: {
  target: AssetFile | null;
  onClose: () => void;
  onConfirm: (file: AssetFile) => void;
  isPending: boolean;
  isError: boolean;
  error: unknown;
}) {
  return (
    <Dialog open={!!target} onOpenChange={(next) => { if (!next && !isPending) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>删除这个文件？</DialogTitle>
          <DialogDescription className="break-all">
            “{target?.name}”将从当前项目移除，此操作无法撤销。
          </DialogDescription>
        </DialogHeader>
        {isError && (
          <p className="text-sm text-destructive" role="alert">
            {errorMessage(error, "文件删除失败")}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={isPending} onClick={onClose}>
            保留文件
          </Button>
          <Button variant="destructive" disabled={isPending} onClick={() => { if (target) onConfirm(target); }}>
            {isPending && <Loader2 className="animate-spin" />}
            确认删除
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
