/**
 * The one-render-at-a-time slot.
 *
 * The Go shell had a single renderer, so a server-side render and a local
 * material-library render could never overlap. The Electron port grew two
 * independent reservations — `VideoJobManager.active` and the library's
 * `activeLocalJob` — and both could be held at once, putting two Remotion
 * workers (each with its own browser) on the machine at the same time.
 *
 * This module is the single reservation both bridges take, so the invariant
 * holds again: one render at a time, no queue.
 */

/** Which bridge holds the slot. */
export type RenderSlotSource = "video" | "library" | "micro-drama";

export interface RenderReservation {
  /** The bridge that took the slot. */
  source: RenderSlotSource;
  /** The job that holds it. */
  jobId: string;
}

/** The current holder, or null when the slot is free. */
let holder: RenderReservation | null = null;

/** Who holds the render slot right now. */
export function renderSlot(): RenderReservation | null {
  return holder;
}

/**
 * Take the slot.
 *
 * False when another job already holds it — the caller must refuse the
 * render rather than queue it.
 */
export function acquireRenderSlot(reservation: RenderReservation): boolean {
  if (holder) return false;
  holder = reservation;
  return true;
}

/**
 * Give the slot back.
 *
 * Only the holder may release it: a job that was cancelled while another one
 * took over must not free the new holder's slot.
 */
export function releaseRenderSlot(reservation: RenderReservation): void {
  if (holder?.source !== reservation.source) return;
  if (holder.jobId !== reservation.jobId) return;
  holder = null;
}
