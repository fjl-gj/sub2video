import { useRef } from "react";
import { Link } from "@tanstack/react-router";
import {
  ArrowDownToLine,
  Ellipsis,
  Images,
  ImagePlus,
  Music2,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TaskMedia } from "@/features/tasks/task-media";
import { AssetImage } from "./asset-media";
import { isReferenceImage } from "./file-preview-dialog";
import type { AssetFile } from "./types";

type FileGridProps = {
  files: AssetFile[];
  projectId: string;
  keyword: string;
  downloadingId: string;
  onPreview: (file: AssetFile) => void;
  onOpenFolder: (path: string[]) => void;
  onDownload: (file: AssetFile) => void;
  onRequestDelete: (file: AssetFile) => void;
};

export function FileGrid({
  files,
  projectId,
  keyword,
  downloadingId,
  onPreview,
  onOpenFolder,
  onDownload,
  onRequestDelete,
}: FileGridProps) {
  const openingDeleteDialog = useRef(false);

  return (
    <div className="library-grid">
      {files.map((file) => (
        <article className="library-file" key={file.id}>
          <button
            className="library-file-preview"
            aria-label={"预览 " + file.name}
            onClick={() => onPreview(file)}
          >
            {file.type === "image" ? (
              <AssetImage path={file.url} name={file.name} />
            ) : file.type === "video" ? (
              <TaskMedia url={file.url} title={file.name} />
            ) : (
              <span className="task-media-empty">
                <Music2 className="size-7" />
                <span>音频素材</span>
              </span>
            )}
            <Badge className="library-file-type" variant="secondary">
              {file.type === "image" ? "图片" : file.type === "video" ? "视频" : "音频"}
            </Badge>
          </button>
          <div className="library-file-info">
            <div>
              <p className="library-file-name" title={file.name}>{file.name}</p>
              <p className="mt-1 text-xs text-muted-foreground">{file.size} · {file.time}</p>
              {keyword && file.folderPath && (
                <button
                  className="library-file-path"
                  title="打开所在目录"
                  onClick={() => onOpenFolder(file.folderPath!)}
                >
                  {file.folderPath.join(" / ")}
                </button>
              )}
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label={file.name + " 的操作"}>
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                onCloseAutoFocus={(event) => {
                  if (openingDeleteDialog.current) {
                    event.preventDefault();
                    openingDeleteDialog.current = false;
                  }
                }}
              >
                {file.type === "image" && (
                  <DropdownMenuItem asChild>
                    <Link to="/app/create/image" search={{ project: projectId, fromAsset: file.id, assetAction: "canvas" }}>
                      <ImagePlus />添加到画布
                    </Link>
                  </DropdownMenuItem>
                )}
                {file.type === "image" && isReferenceImage(file.name) && (
                  <DropdownMenuItem asChild>
                    <Link to="/app/create/image" search={{ project: projectId, fromAsset: file.id, assetAction: "reference" }}>
                      <Images />用作参考
                    </Link>
                  </DropdownMenuItem>
                )}
                {file.sourceTask && (
                  <DropdownMenuItem asChild>
                    <Link to={"/app/tasks/" + encodeURIComponent(file.sourceTask)}>来源任务</Link>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem disabled={!file.url || !!downloadingId} onSelect={() => onDownload(file)}>
                  <ArrowDownToLine />下载文件
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="text-destructive focus:text-destructive"
                  onSelect={() => {
                    openingDeleteDialog.current = true;
                    onRequestDelete(file);
                  }}
                >
                  <Trash2 />删除文件
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </article>
      ))}
    </div>
  );
}
