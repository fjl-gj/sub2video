export type TaskItem = {
  kind?: "video" | "image";
  projectId?: string;
  canvasContext?: { projectId: string; nodeId: string; sourceNodeId?: string; groupId?: string };
  imageParams?: { modelId: string; modelCode: string; size: string; quality: string; count: number };
  results?: { id: string; url: string; downloadUrl?: string; mimeType: string; width?: number; height?: number }[];
  id: string;
  title: string;
  mode: string;
  status: string;
  progress: number;
  duration: string;
  resolution: string;
  cost: number;
  time: string;
  thumbUrl?: string;
  savedToProject?: boolean;
  canCancel?: boolean;
  reviewRequired?: boolean;
  trashedAt?: string;
};

export type TaskList = {
  items: TaskItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<string, number>;
};

export type TaskDetail = TaskItem & {
  prompt?: string;
  aspectRatio: string;
  generateAudio: boolean;
  refundAmount: number;
  refundedAt?: string | null;
  failureReason: string;
  executionWaiting: boolean;
  deliveryStatus: "ready" | "pending_storage" | "not_ready";
  downloadUrl: string;
  createdAt: string;
  updatedAt: string;
  savedDestination?: { projectId: string; folderPath: string[] };
};
