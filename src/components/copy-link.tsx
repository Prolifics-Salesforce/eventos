"use client";

import { useState } from "react";

/** Shows a web address with a button that copies it, for pasting into a post, an email or a message. */
export function CopyLink({ url, label = "Copy link" }: { url: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="copy-link">
      <a href={url} target="_blank" rel="noopener noreferrer">{url.replace(/^https?:\/\//, "")}</a>
      <button type="button" className={copied ? "done" : ""} onClick={async () => {
        try {
          await navigator.clipboard.writeText(url);
        } catch {
          // Older browsers, or a page not served securely: fall back to selecting the text.
          const area = document.createElement("textarea");
          area.value = url;
          document.body.appendChild(area);
          area.select();
          document.execCommand("copy");
          area.remove();
        }
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      }}>{copied ? "Copied" : label}</button>
    </span>
  );
}
