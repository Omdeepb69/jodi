import { useEffect, useRef, useState } from "react";
import { SERVER_HEADERS, shareLinks } from "./api";
import { errorText } from "./ui";

type Links = { page: string; image: string; replay: string };

async function fileFrom(url: string, name: string): Promise<File> {
  const response = await fetch(url, { headers: SERVER_HEADERS });
  if (!response.ok) throw new Error(`The server answered ${response.status}.`);
  const blob = await response.blob();
  return new File([blob], name, { type: blob.type });
}

function save(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** The share sheet: a preview of what people will see, and every way to send it. */
export function ShareSheet({
  drawing,
  title,
  open,
  onClose,
}: {
  drawing: string;
  title: string;
  open: boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [links, setLinks] = useState<Links | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [imageReady, setImageReady] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) {
      setStatus("");
      setImageReady(false);
      shareLinks(drawing).then(setLinks, (e: unknown) => setStatus(errorText(e)));
      d.showModal();
    }
    if (!open && d.open) d.close();
  }, [open, drawing]);

  useEffect(() => {
    if (!links) return;
    let url: string | null = null;
    let gone = false;
    fileFrom(links.image, "jodi-twins.png").then(
      (file) => {
        if (gone) return;
        url = URL.createObjectURL(file);
        setPreview(url);
      },
      (e: unknown) => !gone && setStatus(errorText(e)),
    );
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
      setPreview(null);
    };
  }, [links]);

  async function run(name: string, task: () => Promise<void>) {
    setBusy(name);
    setStatus("");
    try {
      await task();
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setStatus(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const canShareFiles = typeof navigator.canShare === "function";

  return (
    <dialog ref={dialog} className="dialog share-sheet" onClose={onClose} aria-labelledby="share-title">
      <h2 id="share-title">Share these two</h2>
      <div className="share-preview">
        {preview ? (
          <img
            src={preview}
            width={1200}
            height={630}
            alt="The image people will see: both drawings and how alike they are"
            onLoad={() => setImageReady(true)}
            data-ready={imageReady}
          />
        ) : null}
      </div>
      <div className="share-actions">
        {canShareFiles && (
          <button
            type="button"
            className="button primary"
            disabled={!links || busy !== null}
            onClick={() =>
              run("share", async () => {
                if (!links) return;
                const file = await fileFrom(links.image, "jodi-twins.png");
                const data: ShareData = { title: "Jodi", text: title, url: links.page };
                if (navigator.canShare({ ...data, files: [file] })) await navigator.share({ ...data, files: [file] });
                else await navigator.share(data);
              })
            }
          >
            {busy === "share" ? "Opening…" : "Share"}
          </button>
        )}
        <button
          type="button"
          className={`button ${canShareFiles ? "quiet" : "primary"}`}
          disabled={!links || busy !== null}
          onClick={() =>
            run("copy", async () => {
              if (!links) return;
              await navigator.clipboard.writeText(links.page);
              setStatus("Link copied. It shows the picture when you paste it into a chat.");
            })
          }
        >
          Copy link
        </button>
        <button
          type="button"
          className="button quiet"
          disabled={!links || busy !== null}
          onClick={() =>
            run("image", async () => {
              if (links) save(await fileFrom(links.image, "jodi-twins.png"));
            })
          }
        >
          {busy === "image" ? "Saving…" : "Save image"}
        </button>
        <button
          type="button"
          className="button quiet"
          disabled={!links || busy !== null}
          onClick={() =>
            run("replay", async () => {
              if (links) save(await fileFrom(links.replay, "jodi-replay.gif"));
            })
          }
        >
          {busy === "replay" ? "Drawing it…" : "Save the replay (GIF)"}
        </button>
      </div>
      <p className="notice" role="status">
        {status}
      </p>
      <div className="dialog-actions">
        <button type="button" className="button quiet" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
