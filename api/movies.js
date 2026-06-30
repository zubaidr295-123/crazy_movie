import { S3Client, ListObjectsV2Command } from '@aws-sdk/client-s3';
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
  const bucketName = process.env.WASABI_BUCKET_NAME;

  if (!process.env.WASABI_ACCESS_KEY_ID || !process.env.WASABI_SECRET_ACCESS_KEY) {
    return res.status(500).json({ error: 'Wasabi credentials are not configured in .env' });
  }

  if (!bucketName || bucketName === 'your_bucket_name_here') {
    return res.status(500).json({ error: 'Wasabi Bucket Name is not configured in .env' });
  }

  try {
    const command = new ListObjectsV2Command({
      Bucket: bucketName,
    });
    const response = await s3Client.send(command);
    const files = response.Contents || [];

    const videoExtensions = ['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv'];
    const imageExtensions = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];

    // 1. Separate images and videos
    const imageFiles = files.filter(file => 
      imageExtensions.some(ext => file.Key.toLowerCase().endsWith(ext))
    );

    const videoFiles = files.filter(file => 
      videoExtensions.some(ext => file.Key.toLowerCase().endsWith(ext))
    );

    console.log(`[WASABI SCAN] Found ${videoFiles.length} videos and ${imageFiles.length} images.`);

    // 2. Map videos to posters
    const movies = videoFiles.map(file => {
      // Find the file name without folder prefix and extension
      const keyParts = file.Key.split('/');
      const fileName = keyParts[keyParts.length - 1];
      const baseName = fileName.replace(/\.[^/.]+$/, ""); // Name without extension

      // Look for an image with the exact same base name in the bucket
      const matchingImgFile = imageFiles.find(img => {
        const imgParts = img.Key.split('/');
        const imgFileName = imgParts[imgParts.length - 1];
        const imgBaseName = imgFileName.replace(/\.[^/.]+$/, "");
        return imgBaseName.toLowerCase().trim() === baseName.toLowerCase().trim();
      });

      // If we find a matching image in Wasabi, we route it through our secure image API
      let movieImage = 'https://images.unsplash.com/photo-1485846234645-a62644f84728?auto=format&fit=crop&w=800&q=80';
      if (matchingImgFile) {
        movieImage = `/api/image?id=${encodeURIComponent(matchingImgFile.Key)}`;
      }

      return {
        id: file.Key, // Key acts as the unique identifier
        title: baseName,
        image: movieImage,
        size: file.Size ? (file.Size / (1024 * 1024)).toFixed(2) + ' MB' : 'Size N/A',
        category: 'Action', 
        year: '2026', 
        downloadUrl: `/api/download?id=${encodeURIComponent(file.Key)}`,
        streamUrl: `/api/stream?id=${encodeURIComponent(file.Key)}`
      };
    });

    return res.status(200).json(movies);
  } catch (error) {
    console.error('Wasabi API Error:', error);
    return res.status(500).json({ error: error.message });
  }
}
