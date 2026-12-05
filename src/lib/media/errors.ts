export class MediaError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
