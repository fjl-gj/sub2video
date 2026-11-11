import { Check, CircleAlert, Clock3, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";

export function TaskStatus({
  status,
  reviewRequired,
}: {
  status: string;
  reviewRequired?: boolean;
}) {
  if (reviewRequired)
    return (
      <Badge variant="outline">
        <CircleAlert className="size-3" />
        待核对
      </Badge>
    );
  if (status === "已完成")
    return (
      <Badge variant="secondary">
        <Check className="size-3" />
        已完成
      </Badge>
    );
  if (status === "失败")
    return (
      <Badge variant="destructive">
        <CircleAlert className="size-3" />
        失败
      </Badge>
    );
  if (status === "生成中")
    return (
      <Badge variant="outline">
        <Loader2 className="size-3 animate-spin" />
        生成中
      </Badge>
    );
  return (
    <Badge variant="outline">
      <Clock3 className="size-3" />
      {status || "排队中"}
    </Badge>
  );
}

export function TaskProgress({
  value,
  compact = false,
}: {
  value: number;
  compact?: boolean;
}) {
  const progress = Math.max(0, Math.min(100, value));
  return (
    <div
      role="progressbar"
      aria-label="生成进度"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={progress}
      className={
        compact
          ? "h-1 w-16 overflow-hidden rounded-full bg-primary/15"
          : "h-2 w-full overflow-hidden rounded-full bg-primary/15"
      }
    >
      <div
        className="h-full w-full rounded-full bg-primary"
        style={{ transform: `translateX(-${100 - progress}%)` }}
      />
    </div>
  );
}
