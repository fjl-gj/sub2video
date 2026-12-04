import { useEffect, useRef, useState, type ChangeEvent } from "react";
import axios from "axios";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { getAuthSession, onAuthSessionChange } from "@/lib/auth-session";
import type { AssetFile } from "./types";

type UploadIssue = { file: File; message: string; retryable: boolean };
type UploadBatch = {
  files: File[];
  issues: UploadIssue[];
  target: string;
  destination: string[];
  sessionId: string;
  completed: number;
  total: number;
  viewVersion: number;
  toastId?: string | number;
};

type BatchUploadOptions = {
  projectId: string;
  path: string[];
  invalidate: (target: string) => Promise<void>;
  navigate: (nextPath: string[], nextProject?: string) => void;
};

export function useBatchUpload({
  projectId,
  path,
  invalidate,
  navigate,
}: BatchUploadOptions) {
  const [uploading, setUploading] = useState(false);
  const uploadInput = useRef<HTMLInputElement>(null);
  const uploadLock = useRef(false);
  const uploadViewVersion = useRef(0);
  const uploadActive = useRef(true);
  const uploadToasts = useRef(new Set<string | number>());

  useEffect(() => {
    uploadActive.current = true;
    const dismiss = () => {
      for (const id of uploadToasts.current) toast.dismiss(id);
      uploadToasts.current.clear();
    };
    const unsubscribe = onAuthSessionChange((next, previous) => {
      if (next.id !== previous.id) dismiss();
    });
    return () => {
      uploadActive.current = false;
      unsubscribe();
      dismiss();
    };
  }, []);

  async function uploadBatch(batch: UploadBatch) {
    const current = () => uploadActive.current && getAuthSession().id === batch.sessionId;
    if (!current()) { if (batch.toastId !== undefined) toast.dismiss(batch.toastId); return; }
    if (uploadLock.current || !batch.files.length) return;
    uploadLock.current = true;
    setUploading(true);
    const failures = batch.issues.filter((issue) => !issue.retryable);
    const files = batch.files;
    try {
      for (const [index, file] of files.entries()) {
        if (!current()) return;
        batch.toastId = toast.loading(`正在上传 ${index + 1}/${files.length}`, { id: batch.toastId, description: file.name, action: undefined });
        uploadToasts.current.add(batch.toastId);
        try {
          if (!file.size || file.size > 12 * 1024 * 1024) throw new Error("请选择非空且不超过 12MB 的文件");
          const form = new FormData();
          form.append("file", file);
          const result = await api.upload<{ item: AssetFile; path: string[] }>(
            `/client/projects/${encodeURIComponent(batch.target)}/uploads?` + new URLSearchParams({ path: batch.destination.join("/") }), form,
          );
          if (!current()) return;
          const item = result?.item;
          if (!item || typeof item.id !== "string" || !item.id.trim() || !Array.isArray(result.path)
            || result.path.length !== batch.destination.length || result.path.some((part, at) => part !== batch.destination[at])
            || item.url !== `/api/v1/client/projects/${encodeURIComponent(batch.target)}/files/${encodeURIComponent(item.id)}`) {
            throw new Error("上传结果未确认，请先核对原项目目录");
          }
          batch.completed++;
        } catch (cause) {
          if (!current()) return;
          const retryable = axios.isAxiosError(cause) && !!cause.response;
          const message = axios.isAxiosError(cause) && !cause.response ? "上传结果未确认，请先核对原项目目录" : errorMessage(cause, "上传失败，请重试");
          failures.push({ file, message, retryable });
        }
      }
      batch.issues = failures;
      batch.files = failures.filter((issue) => issue.retryable).map((issue) => issue.file);
      if (!current()) return;
      await invalidate(batch.target);
      if (!current()) return;
      if (batch.completed && uploadViewVersion.current === batch.viewVersion) navigate(batch.destination, batch.target);
      const message = `已上传 ${batch.completed}/${batch.total} 个素材`;
      if (!failures.length) toast.success(message, { id: batch.toastId, description: undefined, action: undefined, duration: 5000 });
      else toast.error(`${message}，${failures.length} 个失败`, {
        id: batch.toastId,
        duration: Infinity,
        description: failures.map((issue) => `${issue.file.name}：${issue.message}`).join("；"),
        action: batch.files.length ? { label: "仅重试失败", onClick: (event) => { event.preventDefault(); void uploadBatch(batch); } } : undefined,
      });
    } finally {
      if (!current() && batch.toastId !== undefined) toast.dismiss(batch.toastId);
      uploadLock.current = false;
      if (uploadActive.current) setUploading(false);
    }
  }

  function selectUpload(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length || uploadLock.current) return;
    if (!projectId) { toast.error("请先选择项目"); return; }
    void uploadBatch({
      files,
      issues: [],
      completed: 0,
      total: files.length,
      sessionId: getAuthSession().id,
      viewVersion: uploadViewVersion.current,
      destination: [...(path.length ? path : ["资产", "素材"])],
      target: projectId,
    });
  }

  function markViewChanged() {
    uploadViewVersion.current++;
  }

  return {
    uploading,
    uploadInput,
    selectUpload,
    markViewChanged,
  };
}
