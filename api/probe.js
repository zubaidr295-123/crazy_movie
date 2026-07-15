import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import ffprobeStatic from 'ffprobe-static';

ffmpeg.setFfmpegPath(ffmpegInstaller.path);
ffmpeg.setFfprobePath(ffprobeStatic.path);

const s3Client = new S3Client({
  endpoint: process.env.WASABI_ENDPOINT || 'https://s3.wasabisys.com',
  region: process.env.WASABI_REGION || 'us-east-1',
  credentials: {
    accessKeyId: process.env.WASABI_ACCESS_KEY_ID,
    secretAccessKey: process.env.WASABI_SECRET_ACCESS_KEY,
  },
  forcePathStyle: true,
});

import { metadataCache } from './cache.js';

export default async function handler(req, res) {
  const { id } = req.query;
  if (!id) return res.status(400).json({ error: 'Missing id' });

  if (metadataCache.has('probe_' + id)) {
    return res.json(metadataCache.get('probe_' + id));
  }

  try {
    const command = new GetObjectCommand({
      Bucket: process.env.WASABI_BUCKET_NAME,
      Key: id,
    });
    const url = await getSignedUrl(s3Client, command, { expiresIn: 3600 });

    ffmpeg.ffprobe(url, (err, metadata) => {
      if (err) {
        console.error('[PROBE] Error:', err.message);
        // On error, default to single audio so UI degrades gracefully
        return res.json({ audioTracks: [], isDualAudio: false });
      }

      // Also cache the raw metadata so stream.js can use it instantly
      metadataCache.set(id, metadata);

      const audioStreams = (metadata.streams || []).filter(s => s.codec_type === 'audio');
      const duration = Number(metadata.format?.duration) || null;
      const tracks = audioStreams.map((s, i) => ({
        index: i,
        codec: s.codec_name,
        language: s.tags?.language || null,
        title: s.tags?.title || null,
      }));

      // A movie is "dual audio" if it has 2+ audio tracks,
      // OR if it has one track tagged English (meaning Hindi track is likely also there)
      const hasHindi = tracks.some(t => t.language && t.language.startsWith('hin'));
      const hasEnglish = tracks.some(t => t.language && t.language.startsWith('eng'));
      const isDualAudio = tracks.length >= 2 || (hasHindi && hasEnglish);

      console.log(`[PROBE] ${id}: ${tracks.length} audio track(s), isDualAudio=${isDualAudio}`);

      const result = { audioTracks: tracks, isDualAudio, hasHindi, hasEnglish, duration };
      metadataCache.set('probe_' + id, result);
      return res.json(result);
    });

  } catch (error) {
    console.error('[PROBE] Handler error:', error.message);
    res.json({ audioTracks: [], isDualAudio: false });
  }
}
