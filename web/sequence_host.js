// Host glue for the Sequence workspace. Both helpers stay pure so the
// main.js wiring is testable without mounting the full Writer application.

// A running Sequence operation holds studio.requestBusy; a busy Writer queue
// must also finish before the Sequence workspace can switch from Single.
export const sequenceHostBusy = studio => Boolean(studio.requestBusy || studio.book?.queue?.busy);

// Sequence generation settles outside the single Writer queue: a completed
// run joins the shared Recent shelf once, every outcome reports to the user.
export function settleSequenceRun(studio, status) {
  if (status === "complete") studio.book?.recordSequenceRun?.(status);
  studio.desktopNotifications.notify(status === "complete"
    ? "Sequence generation finished."
    : "Sequence needs attention. Open Writer for details.");
}