import { useState } from "react";
import { Clapperboard, ImageIcon, Loader2, Play } from "lucide-react";
import { useAssetBlob } from "@/features/library/asset-media";
import { mediaResourceIdentity, useStableMediaSource } from "./task-media-source";
import "./tasks.css";

export function TaskMedia({
  url,
  title,
  active = false,
  kind,
  scope,
}: {
  url?: string;
  title: string;
  active?: boolean;
  kind?: "video" | "image";
  scope?: string;
}) {
  const media = useStableMediaSource(url, scope);
  const internal = !!media.source && media.source.startsWith("/api/v1/");
  const blob = useAssetBlob(internal ? media.source : undefined);
  const source = internal ? blob.url : media.source;
  const sourceKey = JSON.stringify([scope, source]);
  const identity = JSON.stringify([scope, mediaResourceIdentity(media.source)]);
  const [failed, setFailed] = useState("");
  const [imageFallback, setImageFallback] = useState("");
  const [confirmedImage, setConfirmedImage] = useState("");
  const image =
    !!source &&
    (kind === "image" || /\.(png|jpe?g|webp|gif|avif)(?:[?#]|$)/i.test(url || "") ||
      imageFallback === sourceKey || confirmedImage === identity);
  if (!source || failed === sourceKey)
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
        onLoad={() => setConfirmedImage(identity)}
        onError={() => {
          if (media.source === url) setFailed(sourceKey);
          media.onError();
        }}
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
        onError={() => {
          if (media.source === url) setImageFallback(sourceKey);
          else media.onError();
        }}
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
