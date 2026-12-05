import { withMediaAdmin } from "@/lib/media/admin";
import { completeUpload, receiveUpload } from "@/lib/media/storage";

export async function PUT(request: Request, { params }: RouteContext<"/api/media/[id]">) {
  return withMediaAdmin(request, async (owner) => {
    await receiveUpload((await params).id, owner, request);
    return new Response(null, { status: 204 });
  });
}

export async function POST(request: Request, { params }: RouteContext<"/api/media/[id]">) {
  return withMediaAdmin(request, async (owner) => Response.json(await completeUpload((await params).id, owner)));
}
