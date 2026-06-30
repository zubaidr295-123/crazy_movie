import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const s3Client = new S3Client({
  endpoint: process.env.WASABI_ENDPOINT || 'https://s3.wasabisys.com',
  region: process.env.WASABI_REGION || 'us-east-1',
  credentials: {
    accessKeyId: process.env.WASABI_ACCESS_KEY_ID,
    secretAccessKey: process.env.WASABI_SECRET_ACCESS_KEY,
  },
  forcePathStyle: true,
});

export default async function handler(req, res) {
  const { id } = req.query; // Key of the image in Wasabi bucket
  const bucketName = process.env.WASABI_BUCKET_NAME;

  if (!id) return res.status(400).send('Image Key is required');

  if (!process.env.WASABI_ACCESS_KEY_ID || !process.env.WASABI_SECRET_ACCESS_KEY || !bucketName) {
    return res.status(500).send('Wasabi configuration is incomplete in .env');
  }

  try {
    const command = new GetObjectCommand({
      Bucket: bucketName,
      Key: id,
    });

    // Generate a secure pre-signed image URL that lasts for 24 hours (86400 seconds)
    const imageUrl = await getSignedUrl(s3Client, command, { expiresIn: 86400 });

    res.writeHead(302, {
      'Location': imageUrl,
      'Cache-Control': 'public, max-age=86400', // Cache for 1 day
    });
    res.end();
  } catch (error) {
    console.error('Image Proxy Error:', error);
    res.status(500).send('Error loading image');
  }
}
