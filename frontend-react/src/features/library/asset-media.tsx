import { useEffect, useState } from "react";
import { FileImage, Loader2 } from "lucide-react";
import { api } from "@/lib/api";

export function useAssetBlob(path?: string) {
  const [state, setState] = useState<{
    path?: string;
    url: string;
    error: boolean;
  }>({ url: "", error: false });
  useEffect(() => {
    if (!path) return;
    let active = true;
    let objectUrl = "";
    void api
      .blob(path)
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ path, url: objectUrl, error: false });
      })
      .catch(() => {
        if (active) setState({ path, url: "", error: true });
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path]);
  return state.path === path ? state : { url: "", error: false };
}

export function AssetImage({ path, name }: { path?: string; name: string }) {
  const media = useAssetBlob(path);
  if (media.url)
    return (
      <img
        src={media.url}
        alt={name}
        loading="lazy"
        className="size-full object-cover"
      />
    );
  return (
    <div className="flex size-full items-center justify-center bg-muted text-muted-foreground">
      {path && !media.error ? (
        <Loader2 className="size-5 animate-spin" aria-label="图片读取中" />
      ) : (
        <FileImage className="size-8" aria-label="图片暂不可用" />
      )}
    </div>
  );
}

export async function downloadAsset(path: string, name: string) {
  const blob = await api.blob(path);
  const extension = ({ "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif" } as Record<string, string>)[blob.type.split(";")[0]];
  const fileName = extension ? name.replace(/\.(png|jpe?g|webp|gif)$/i, "") + extension : name;
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
