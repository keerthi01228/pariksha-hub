import { CreateBucketCommand, HeadBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { sleep } from "./config";

export interface S3Config { endpoint: string; accessKey: string; secretKey: string; region?: string }
export const createS3 = (c: S3Config) =>
  new S3Client({ endpoint: c.endpoint, region: c.region ?? "us-east-1", forcePathStyle: true, credentials: { accessKeyId: c.accessKey, secretAccessKey: c.secretKey } });

/**
 * Create the bucket this service owns if it does not exist (idempotent). Retries because an S3 gateway can answer
 * before its storage backend has registered (observed with SeaweedFS), so a single attempt is not a readiness check.
 */
export async function ensureBucket(s3: S3Client, bucket: string, attempts = 60) {
  for (let i = 1; ; i++) {
    try {
      try { await s3.send(new HeadBucketCommand({ Bucket: bucket })); return; }
      catch { await s3.send(new CreateBucketCommand({ Bucket: bucket })); return; }
    } catch (e) {
      if (i >= attempts) throw e;
      await sleep(1000);
    }
  }
}
