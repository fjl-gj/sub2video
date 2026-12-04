import { Link } from "@tanstack/react-router";
import { Images, ImagePlus, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAssetBlob } from "./asset-media";
import type { AssetFile } from "./types";

export function isReferenceImage(name: string) {
  return /\.(jpe?g|png|webp)$/i.test(name.trim()) || !/\.[a-z0-9]{1,8}$/i.test(name.trim());
}

export function FilePreviewDialog({
  file,
  close,
  projectId,
}: {
  file: AssetFile | null;
  close: () => void;
  projectId: string;
}) {
  const media = useAssetBlob(file?.url);
  return (
    <Dialog
      open={!!file}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="break-all pr-6">{file?.name}</DialogTitle>
          <DialogDescription>
            {file?.size} · {file?.time}
          </DialogDescription>
        </DialogHeader>
        <div className="library-preview-stage">
          {media.error ? (
            <p className="p-6 text-sm text-muted-foreground">
              文件暂时无法预览，请稍后重试。
            </p>
          ) : !media.url ? (
            <Loader2
              className="size-6 animate-spin text-muted-foreground"
              aria-label="正在读取文件"
            />
          ) : file?.type === "image" ? (
            <img
              src={media.url}
              alt={file.name}
              className="max-h-96 max-w-full object-contain"
            />
          ) : file?.type === "video" ? (
            <video
              src={media.url}
              controls
              playsInline
              className="max-h-96 w-full"
            />
          ) : (
            <audio src={media.url} controls className="w-full min-w-0 max-w-full" />
          )}
        </div>
        {file && (file.type === "image" || file.sourceTask) && (
          <DialogFooter>
            {file.sourceTask && (
              <Button variant="ghost" asChild>
                <Link to={"/app/tasks/" + encodeURIComponent(file.sourceTask)}>
                  来源任务
                </Link>
              </Button>
            )}
            {file.type === "image" && (
              <>
                <Button variant="outline" asChild>
                  <Link
                    to="/app/create/image"
                    search={{ project: projectId, fromAsset: file.id, assetAction: "canvas" }}
                  >
                    <ImagePlus />
                    添加到画布
                  </Link>
                </Button>
                {isReferenceImage(file.name) && (
                  <Button asChild>
                    <Link
                      to="/app/create/image"
                      search={{ project: projectId, fromAsset: file.id, assetAction: "reference" }}
                    >
                      <Images />
                      用作参考
                    </Link>
                  </Button>
                )}
              </>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
