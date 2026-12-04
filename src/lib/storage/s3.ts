import "server-only";
import {
  CreateBucketCommand,
  HeadBucketCommand,
  S3Client,
  S3ServiceException,
  type BucketLocationConstraint,
} from "@aws-sdk/client-s3";

function required(name: "S3_ENDPOINT" | "S3_BUCKET" | "S3_ACCESS_KEY_ID" | "S3_SECRET_ACCESS_KEY"): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

export function createObjectStorage() {
  const endpoint = required("S3_ENDPOINT");
  const url = URL.canParse(endpoint) ? new URL(endpoint) : undefined;
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("S3_ENDPOINT must be an HTTP(S) URL without credentials, query or fragment.");
  }
  const pathStyle = process.env.S3_FORCE_PATH_STYLE ?? "true";
  if (pathStyle !== "true" && pathStyle !== "false") {
    throw new Error("S3_FORCE_PATH_STYLE must be true or false.");
  }

  const bucket = required("S3_BUCKET");
  const region = process.env.S3_REGION || "us-east-1";
  const client = new S3Client({
    endpoint,
    region,
    forcePathStyle: pathStyle === "true",
    credentials: {
      accessKeyId: required("S3_ACCESS_KEY_ID"),
      secretAccessKey: required("S3_SECRET_ACCESS_KEY"),
    },
  });
  return { bucket, client, region };
}

export async function ensureMediaBucket({ bucket, client, region }: ReturnType<typeof createObjectStorage>): Promise<void> {
  const head = () => client.send(new HeadBucketCommand({ Bucket: bucket }), { abortSignal: AbortSignal.timeout(15_000) });
  try {
    await head();
    return;
  } catch (error) {
    if (!(error instanceof S3ServiceException) || error.$metadata.httpStatusCode !== 404) throw error;
  }

  try {
    await client.send(new CreateBucketCommand({
      Bucket: bucket,
      CreateBucketConfiguration: region === "us-east-1" ? undefined : {
        LocationConstraint: region as BucketLocationConstraint,
      },
    }), { abortSignal: AbortSignal.timeout(15_000) });
  } catch (error) {
    if (!(error instanceof S3ServiceException)
      || !["BucketAlreadyOwnedByYou", "BucketAlreadyExists"].includes(error.name)) throw error;
    // Another deployment may have created the bucket after HeadBucket.
    // Verify this deployment can actually access it.
    await head();
  }
}
