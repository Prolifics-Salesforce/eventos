"use client";

import { useRef, useState } from "react";

/** Shrinks a picture in the browser so the upload stays small, whatever the camera or designer produced. */
async function shrink(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1920 / bitmap.width, 1080 / bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#1c2366"; // behind any transparent parts, the Prolifics navy
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.86);
}

/**
 * Choose a banner for an event. The picture is sent with the form it sits in, as a hidden "banner" field.
 * With `current`, also offers to go back to the standard Prolifics picture ("bannerRemove").
 */
export function BannerPicker({ current, fallback }: { current?: string | null; fallback: string }) {
  const [preview, setPreview] = useState<string | null>(null);
  const [remove, setRemove] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const pick = async (f: File | undefined) => {
    setProblem(null);
    if (!f) return;
    if (!f.type.startsWith("image/")) return setProblem("Choose a picture: JPEG, PNG or WebP.");
    if (f.size > 25_000_000) return setProblem("That file is over 25 MB. Choose a smaller picture.");
    setBusy(true);
    try {
      setPreview(await shrink(f));
      setRemove(false);
    } catch {
      setProblem("This browser could not read that picture. Try a JPEG or PNG.");
    } finally {
      setBusy(false);
    }
  };

  const shown = preview ?? (remove ? fallback : current || fallback);
  return (
    <div className="banner-pick">
      <span className="lbl">Event banner</span>
      <div className="frame">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={shown} alt="" />
        {!preview && (remove || !current) && <span className="tag">Standard Prolifics picture</span>}
      </div>
      <div className="actions">
        <button type="button" className="ghost" onClick={() => file.current?.click()} disabled={busy}>{busy ? "Preparing…" : preview || current ? "Choose another picture" : "Upload a banner"}</button>
        {preview && <button type="button" className="link" onClick={() => { setPreview(null); if (file.current) file.current.value = ""; }}>Undo</button>}
        {current && !preview && !remove && <button type="button" className="link" onClick={() => setRemove(true)}>Use the standard picture</button>}
        {remove && <button type="button" className="link" onClick={() => setRemove(false)}>Keep my banner</button>}
        <span className="small faint">Landscape, about 1200 × 630 or larger.</span>
      </div>
      {problem && <div className="notice">{problem}</div>}
      <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => pick(e.target.files?.[0])} />
      <input type="hidden" name="banner" value={preview ?? ""} />
      <input type="hidden" name="bannerRemove" value={remove ? "1" : ""} />
    </div>
  );
}
