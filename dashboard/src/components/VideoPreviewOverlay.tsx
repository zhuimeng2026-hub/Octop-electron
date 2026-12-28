import { Modal } from "antd";
import type { ReactNode } from "react";

/**
 * A full-screen preview of one piece of media.
 *
 * The preview is where the user judges the result before paying for the next
 * step, so it takes the whole screen: the media in the middle, what it is
 * (file name, version) under it, and the actions that continue the loop —
 * render again, open the file — in the footer.
 *
 * The media is the point of the screen, so nothing else competes with it: the
 * frame is black, the image or clip fills it, and the chrome is the dialog's.
 */
export default function VideoPreviewOverlay({
  open,
  title,
  kind,
  url,
  meta,
  actions,
  onClose,
}: {
  /** Whether the preview is open. */
  open: boolean;
  /** What is being previewed. */
  title: string;
  /** The media kind: a clip or a still. */
  kind: "video" | "image";
  /** The media itself. */
  url: string;
  /** What this preview is: file name, version, size. */
  meta?: ReactNode;
  /** The actions that continue the loop. */
  actions?: ReactNode;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={title}
      footer={actions}
      width="100%"
      style={{ top: 0, paddingBottom: 0 }}
      styles={{
        body: {
          height: "calc(100vh - 120px)",
          padding: 0,
          background: "#000",
        },
      }}
      destroyOnHidden
    >
      <div
        style={{
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {kind === "video" ? (
          <video
            controls
            autoPlay
            src={url}
            style={{ maxWidth: "100%", maxHeight: "100%" }}
          />
        ) : (
          <img
            src={url}
            alt={title}
            style={{
              maxWidth: "100%",
              maxHeight: "100%",
              objectFit: "contain",
            }}
          />
        )}
      </div>
      {meta ? (
        <div style={{ color: "var(--fn-text-tertiary)", fontSize: 12 }}>
          {meta}
        </div>
      ) : null}
    </Modal>
  );
}
