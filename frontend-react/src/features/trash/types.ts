export type TrashKind = "all" | "project" | "task";
export type TrashEntry = {
  id: string;
  kind: "project" | "task";
  name: string;
  taskKind?: "video" | "image";
  projectId?: string;
  trashedAt: string;
  expiresAt: string;
};
export type TrashList = { items: TrashEntry[]; total: number; page: number; pageSize: number };
export type TrashSettings = { retentionDays: number; minRetentionDays: number; maxRetentionDays: number };
