export type ProjectSummary = {
  id: string;
  name: string;
  desc: string;
  createdAt: string;
  trashed: boolean;
  trashedAt?: string;
  isDefault?: boolean;
  fileCount: number;
  sizeBytes?: number;
};

export type ProjectList = { items: ProjectSummary[]; currentProjectId: string };

export type AssetFile = {
  id: string;
  name: string;
  type: "image" | "video" | "audio";
  size: string;
  time: string;
  meta?: string;
  sourceTask?: string;
  url?: string;
  folderPath?: string[];
};

export type FolderNode = {
  name: string;
  isSystem: boolean;
  desc: string;
  itemCount: number;
};
export type DirectoryNodes = {
  path: string[];
  folders: FolderNode[];
  items: AssetFile[];
};
export type StorageUsage = {
  usedGb: number;
  quotaGb: number;
  fileCount: number;
  projectCount: number;
};
