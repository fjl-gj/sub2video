import { useState } from "react";
import { Clapperboard, ImageIcon, Loader2, Play } from "lucide-react";
import { useAssetBlob } from "@/features/library/asset-media";
import "./tasks.css";

export function TaskMedia({
  url,
  title,
  active = false,
  kind,
}: {
  url?: string;
  title: string;
  active?: boolean;
  kind?: "video" | "image";
}) {
  const internal = !!url && url.startsWith("/api/v1/");
  const blob = useAssetBlob(internal ? url : undefined);
  const source = internal ? blob.url : url;
  const [failed, setFailed] = useState("");
  const [imageFallback, setImageFallback] = useState("");
  const image =
    !!source &&
    (kind === "image" || /\.(png|jpe?g|webp|gif|avif)(?:[?#]|$)/i.test(url || "") ||
      imageFallback === source);
  if (!source || failed === source)
    return (
      <span className="task-media-empty" aria-hidden="true">
        {active ? (
          <Loader2 className="size-6 animate-spin" />
        ) : (
          kind === "image" ? <ImageIcon className="size-7" /> : <Clapperboard className="size-7" />
        )}
      </span>
    );
  if (image)
    return (
      <img
        src={source}
        alt={title}
        loading="lazy"
        onError={() => setFailed(source)}
      />
    );
  return (
    <>
      <video
        src={source}
        muted
        playsInline
        preload="metadata"
        aria-label={title + " 预览"}
        onError={() => setImageFallback(source)}
        onPointerEnter={(event) => {
          void event.currentTarget.play().catch(() => undefined);
        }}
        onPointerLeave={(event) => {
          event.currentTarget.pause();
        }}
      />
      <span className="task-play-mark" aria-hidden="true">
        <Play className="size-4 fill-current" />
      </span>
    </>
  );
}
