import 'dotenv/config';
import { S3Client, ListObjectsV2Command } from '@aws-sdk/client-s3';

const s3Client = new S3Client({
  endpoint: process.env.WASABI_ENDPOINT || 'https://s3.wasabisys.com',
  region: process.env.WASABI_REGION || 'us-east-1',
  credentials: {
    accessKeyId: process.env.WASABI_ACCESS_KEY_ID,
    secretAccessKey: process.env.WASABI_SECRET_ACCESS_KEY,
  },
  forcePathStyle: true,
});

async function run() {
  try {
    const command = new ListObjectsV2Command({
      Bucket: process.env.WASABI_BUCKET_NAME,
    });
    const response = await s3Client.send(command);
    const files = response.Contents || [];
    console.log("Bucket files:");
    files.forEach(f => console.log(f.Key));
  } catch (err) {
    console.error(err);
  }
}
run();
