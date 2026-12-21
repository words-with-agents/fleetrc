export class ManifestError extends Error {}

export class ExpectedTimerError extends Error {
  /** The machine has no systemd user manager, so it can't have a timer at all. */
  readonly noSystemd: boolean;
  constructor(message: string, noSystemd: boolean) {
    super(message);
    this.noSystemd = noSystemd;
  }
}
