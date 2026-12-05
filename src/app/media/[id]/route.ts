import { deliverEditorialMedia } from "@/lib/media/storage";

async function respond(request: Request, { params }: RouteContext<"/media/[id]">) {
  try {
    return await deliverEditorialMedia((await params).id, request);
  } catch (error) {
    if (!request.signal.aborted) console.error("Editorial media delivery failed.", error);
    return new Response(null, { status: 503 });
  }
}

export const GET = respond;
export const HEAD = respond;
