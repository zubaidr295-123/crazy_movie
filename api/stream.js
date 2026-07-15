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

// Probe source file for duration + audio stream info
function probeUrl(url, id) {
  return new Promise((resolve) => {
    if (metadataCache.has(id)) {
      return resolve(metadataCache.get(id));
    }
    ffmpeg.ffprobe(url, (err, metadata) => {
      if (!err && metadata) {
        metadataCache.set(id, metadata);
      }
      resolve(err ? null : metadata);
    });
  });
}

export default async function handler(req, res) {
  const { id, lang, quality } = req.query;
  const bucketName = process.env.WASABI_BUCKET_NAME;

  if (!id) return res.status(400).send('File Key is required');
  if (!process.env.WASABI_ACCESS_KEY_ID || !process.env.WASABI_SECRET_ACCESS_KEY || !bucketName) {
    return res.status(500).send('Wasabi configuration is incomplete in .env');
  }

  try {
    const command = new GetObjectCommand({ Bucket: bucketName, Key: id });
    const sourceUrl = await getSignedUrl(s3Client, command, { expiresIn: 21600 });

    const metadata = await probeUrl(sourceUrl, id);
    const duration = metadata?.format?.duration ?? null;
    const fileSize = metadata?.format?.size || 1000000000;
    const allStreams = metadata?.streams ?? [];
    const audioStreams = allStreams.filter(s => s.codec_type === 'audio');

    console.log(`[STREAM] "${id}" | lang=${lang || 'default'} | duration=${duration ? Math.round(duration) + 's' : 'unknown'} | audioTracks=${audioStreams.length}`);

    let audioStreamIndex = 0;

    if (audioStreams.length > 1) {
      if (lang === 'hi') {
        const hi = audioStreams.findIndex(s =>
          (s.tags?.language || '').toLowerCase().startsWith('hin')
        );
        audioStreamIndex = hi !== -1 ? hi : 0;
      } else if (lang === 'en') {
        const en = audioStreams.findIndex(s =>
          (s.tags?.language || '').toLowerCase().startsWith('eng')
        );
        audioStreamIndex = en !== -1 ? en : 1;
      }
    }

    console.log(`[STREAM] Using audio track index ${audioStreamIndex} for lang="${lang}"`);

    // Parse Range and calculate start time
    const range = req.headers.range;
    let startByte = 0;
    let endByte = fileSize - 1;
    let startTime = 0;

    if (req.query.start) {
      startTime = parseFloat(req.query.start);
    } else if (range) {
      const parts = range.replace(/bytes=/, "").split("-");
      startByte = parseInt(parts[0], 10);
      if (parts[1]) endByte = parseInt(parts[1], 10);

      if (startByte > 0 && duration) {
        startTime = (startByte / fileSize) * duration;
      }
    }

    // Set response headers
    res.setHeader('Content-Type', 'video/webm');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Accept-Ranges', 'bytes');
    if (duration) res.setHeader('X-Content-Duration', String(Math.ceil(duration)));

    res.status(200);

    const inputOptions = [
      '-seekable', '1'
    ];
    if (startTime > 0) {
      inputOptions.push('-ss', String(startTime));
    }

    const outputOptions = [
      '-map', '0:v:0',
      '-map', `0:a:${audioStreamIndex}`,
    ];

    if (quality === '720p') {
      outputOptions.push('-vf', 'scale=-2:720', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '28');
    } else if (quality === '480p') {
      outputOptions.push('-vf', 'scale=-2:480', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '32');
    } else if (quality === '360p') {
      outputOptions.push('-vf', 'scale=-2:360', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '38');
    } else if (quality === '240p') {
      outputOptions.push('-vf', 'scale=-2:240', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '45');
    } else {
      // 1080p or default (original quality)
      outputOptions.push('-c:v', 'copy');
    }

    outputOptions.push(
      '-c:a', 'aac',
      '-b:a', '192k',
      '-ac', '2',
    );

    if (duration && startTime === 0) {
      outputOptions.push('-t', String(duration));
    }

    outputOptions.push(
      '-f', 'matroska'
    );

    const proc = ffmpeg(sourceUrl)
      .inputOptions(inputOptions)
      .outputOptions(outputOptions)
      .on('start', (cmd) => {
        console.log('[STREAM] FFmpeg cmd:', cmd.substring(0, 120) + '...');
      })
      .on('error', (err) => {
        if (!err.message.includes('Output stream closed') && !err.message.includes('SIGKILL')) {
          console.error('[STREAM] FFmpeg error:', err.message);
        }
      });

    req.on('close', () => proc.kill('SIGKILL'));
    proc.pipe(res, { end: true });

  } catch (error) {
    console.error('[STREAM] Handler Error:', error.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Streaming failed', details: error.message });
    }
  }
}
